"""Push notification config storage and webhook delivery.

`TaskPushNotificationConfig` (spec §4.3.1) lets a client ask to be told
about a task's status changes via a webhook instead of polling or holding
an SSE connection open. Delivery happens off the task's
critical path: a client's dead webhook can't slow down or break the task.
"""

from __future__ import annotations

import asyncio
import ipaddress
import logging
import socket
import threading
from abc import ABC, abstractmethod
from urllib.parse import urlsplit

import httpx

from .models import Task, TaskPushNotificationConfig, TaskStatusUpdateEvent

log = logging.getLogger("conclave.a2a")


class PushNotificationStore(ABC):
    @abstractmethod
    def put(self, task_id: str, config: TaskPushNotificationConfig) -> None: ...

    @abstractmethod
    def get(self, task_id: str, config_id: str) -> TaskPushNotificationConfig | None: ...

    @abstractmethod
    def for_task(self, task_id: str) -> list[TaskPushNotificationConfig]: ...

    @abstractmethod
    def delete(self, task_id: str, config_id: str) -> bool: ...


class InMemoryPushNotificationStore(PushNotificationStore):
    def __init__(self) -> None:
        self._lock = threading.Lock()
        self._configs: dict[str, dict[str, TaskPushNotificationConfig]] = {}

    def put(self, task_id: str, config: TaskPushNotificationConfig) -> None:
        with self._lock:
            self._configs.setdefault(task_id, {})[config.id] = config

    def get(self, task_id: str, config_id: str) -> TaskPushNotificationConfig | None:
        with self._lock:
            return self._configs.get(task_id, {}).get(config_id)

    def for_task(self, task_id: str) -> list[TaskPushNotificationConfig]:
        with self._lock:
            return list(self._configs.get(task_id, {}).values())

    def delete(self, task_id: str, config_id: str) -> bool:
        with self._lock:
            return self._configs.get(task_id, {}).pop(config_id, None) is not None


class PushNotifier(ABC):
    @abstractmethod
    async def notify(self, config: TaskPushNotificationConfig, task: Task) -> None: ...

    def validate(self, config: TaskPushNotificationConfig) -> None:
        """Raise `UnsafeWebhookURL` to refuse a config at registration time."""
        return None

    async def drain(self) -> None:
        """Wait until every queued notification has been attempted."""
        return None


class UnsafeWebhookURL(ValueError):
    pass


def check_webhook_url(url: str) -> None:
    """Reject webhook URLs that point into the agent's own network.

    Without this, anyone allowed to send the agent a message can make it
    POST to 169.254.169.254 (cloud metadata), localhost admin ports, or
    anything else on its private network. The host is resolved and every
    address it maps to must be public. This doesn't stop DNS rebinding
    between the check and the request; run agents behind an egress proxy if
    that matters to you.
    """
    parsed = urlsplit(url)
    if parsed.scheme not in ("http", "https") or not parsed.hostname:
        raise UnsafeWebhookURL(f"webhook URL must be http(s) with a host: {url!r}")
    try:
        infos = socket.getaddrinfo(parsed.hostname, parsed.port or 443, type=socket.SOCK_STREAM)
    except socket.gaierror as exc:
        raise UnsafeWebhookURL(f"can't resolve webhook host {parsed.hostname!r}") from exc
    for info in infos:
        address = ipaddress.ip_address(info[4][0])
        if not address.is_global:
            raise UnsafeWebhookURL(f"webhook host {parsed.hostname!r} resolves to {address}")


class HttpPushNotifier(PushNotifier):
    """POSTs a `TaskStatusUpdateEvent` to the configured webhook URL.

    Delivery runs on one background queue per notifier, so a slow or dead
    webhook never holds up the task itself, and events for a task arrive in
    the order they happened. Each delivery is tried `attempts` times with
    exponential backoff; 4xx responses other than 408/429 aren't retried.

    `authentication` (spec 4.3.2) is sent as an `Authorization` header and
    `token` as `X-A2A-Notification-Token`. Webhooks on private addresses are
    refused unless `allow_private=True` (for local development and tests).
    """

    def __init__(
        self,
        client: httpx.AsyncClient | None = None,
        timeout: float = 5.0,
        *,
        attempts: int = 3,
        allow_private: bool = False,
    ):
        self._client = client or httpx.AsyncClient(timeout=timeout, follow_redirects=False)
        self._attempts = attempts
        self._allow_private = allow_private
        self._queue: asyncio.Queue[tuple[TaskPushNotificationConfig, dict]] | None = None
        self._sender: asyncio.Task | None = None
        self.delivered = 0
        self.failed = 0

    def validate(self, config: TaskPushNotificationConfig) -> None:
        if not self._allow_private:
            check_webhook_url(config.url)

    async def notify(self, config: TaskPushNotificationConfig, task: Task) -> None:
        event = TaskStatusUpdateEvent(
            task_id=task.id, context_id=task.context_id or "", status=task.status
        )
        if self._queue is None:
            self._queue = asyncio.Queue(maxsize=10_000)
            self._sender = asyncio.create_task(self._send_forever())
        body = event.model_dump(mode="json", by_alias=True, exclude_none=True)
        try:
            self._queue.put_nowait((config, body))
        except asyncio.QueueFull:
            self.failed += 1
            log.warning("push queue full; dropping notification for task %s", task.id)

    async def drain(self) -> None:
        if self._queue is not None:
            await self._queue.join()

    async def _send_forever(self) -> None:
        assert self._queue is not None
        while True:
            config, body = await self._queue.get()
            try:
                await self._deliver(config, body)
            finally:
                self._queue.task_done()

    async def _deliver(self, config: TaskPushNotificationConfig, body: dict) -> None:
        headers = {}
        if config.authentication is not None:
            auth = config.authentication
            headers["Authorization"] = f"{auth.scheme} {auth.credentials}"
        if config.token:
            headers["X-A2A-Notification-Token"] = config.token
        for attempt in range(self._attempts):
            try:
                if not self._allow_private:
                    await asyncio.to_thread(check_webhook_url, config.url)
                response = await self._client.post(config.url, json=body, headers=headers)
                if response.status_code < 400:
                    self.delivered += 1
                    return
                if response.status_code < 500 and response.status_code not in (408, 429):
                    break
            except UnsafeWebhookURL:
                break
            except httpx.HTTPError:
                pass
            await asyncio.sleep(0.5 * 2**attempt)
        self.failed += 1
        log.warning("push notification to %s failed after retries", config.url)

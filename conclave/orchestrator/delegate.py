"""Durable delegation to A2A agents.

One `delegate()` call is one durable step: send the message, follow the task
until it finishes, return it. If the worker dies halfway, the step runs
again, and that's safe: the message id is derived from the step's identity,
so an agent that deduplicates on `message_id` (Conclave's own agents do)
hands back the task it already has instead of starting over.
"""

from __future__ import annotations

import asyncio
import time
from typing import Any

from conclave.a2a.client import AgentClient
from conclave.a2a.models import Message, Part, Role, SendMessageConfiguration, Task, TaskState
from conclave.core import NonRetryable, RetryPolicy, current_context, idempotency_key, step

from .registry import AgentRegistry


class AgentTaskFailed(NonRetryable):
    """The agent ran the task and reported failure (or refused it). Not
    retried: the agent made a decision, the network didn't fail."""

    def __init__(self, task: Task):
        message = task.status.message
        detail = "".join(p.text or "" for p in message.parts) if message else ""
        super().__init__(f"agent task {task.id} {task.status.state.value}: {detail}")
        self.task = task


async def delegate(
    agent: str | None = None,
    message: Message | str = "",
    *,
    skill: str | None = None,
    name: str | None = None,
    headers: dict[str, str] | None = None,
    timeout: float | None = None,
    retry: RetryPolicy | None = None,
    poll: float = 0.5,
    raise_on_failure: bool = True,
) -> Task:
    """Send `message` to an agent and wait for the task to finish.

    Give the agent's base URL, or `skill=` to pick a healthy registered agent
    with that skill tag. Returns the finished `Task`. Raises `AgentTaskFailed`
    if the agent fails, rejects or cancels it (unless `raise_on_failure` is
    off), and stops at INPUT_REQUIRED / AUTH_REQUIRED, returning the task so
    the workflow can ask a human and delegate again.
    """
    if (agent is None) == (skill is None):
        raise ValueError("pass exactly one of agent= or skill=")
    if isinstance(message, str):
        message = Message(role=Role.USER, parts=[Part.of_text(message)])
    ctx = current_context()
    store, namespace, workflow_id = ctx.store, ctx.namespace, ctx.workflow_id
    target = agent.rstrip("/") if agent else f"skill:{skill}"

    async def call() -> dict[str, Any]:
        cid = idempotency_key().rsplit(":", 1)[1]
        url = agent.rstrip("/") if agent else await asyncio.to_thread(
            AgentRegistry(store, namespace).pick, skill
        )
        msg = message.model_copy(update={"message_id": idempotency_key()})
        request = msg.model_dump(mode="json", by_alias=True, exclude_none=True)

        def record(state: str, task: Task | None = None, response: Any = None) -> None:
            store.record_call(namespace, workflow_id, cid, url, msg.message_id, state,
                              request=request, task_id=task.id if task else None,
                              response=response)

        await asyncio.to_thread(record, "SENDING")
        client = AgentClient(url, auth_headers=headers)
        task: Task | None = None
        try:
            task = await client.send_message(
                msg, SendMessageConfiguration(return_immediately=True)
            )
            delay, last = poll, None
            started = time.monotonic()
            while not (task.status.state.is_terminal or task.status.state.is_interrupted):
                if task.status.state != last:
                    last = task.status.state
                    await asyncio.to_thread(record, last.value, task)
                if timeout is not None and time.monotonic() - started > timeout:
                    raise TimeoutError(f"agent task {task.id} still {last.value} after {timeout}s")
                await asyncio.sleep(delay)
                delay = min(delay * 1.5, 5.0)
                task = await client.get_task(task.id)
        except BaseException as exc:
            if task is not None and isinstance(exc, (asyncio.CancelledError, TimeoutError)):
                # The workflow was canceled or gave up: tell the agent to stop.
                await asyncio.shield(_cancel_quietly(client, task.id))
            await asyncio.to_thread(record, f"ERROR: {type(exc).__name__}", task)
            raise
        finally:
            await client.aclose()

        dumped = task.model_dump(mode="json", by_alias=True, exclude_none=True)
        await asyncio.to_thread(record, task.status.state.value, task, dumped)
        if raise_on_failure and task.status.state in (
            TaskState.FAILED, TaskState.REJECTED, TaskState.CANCELED
        ):
            raise AgentTaskFailed(task)
        return dumped

    raw = await step(call, name=name or f"delegate:{target}", retry=retry)
    return Task.model_validate(raw)


async def _cancel_quietly(client: AgentClient, task_id: str) -> None:
    try:
        await client.cancel_task(task_id)
    except Exception:  # noqa: BLE001 - best effort; the agent may already be gone
        pass


def text_of(task: Task) -> str:
    """All text parts of a task's artifacts, joined. Handy for LLM agents."""
    return "".join(p.text or "" for a in task.artifacts for p in a.parts)

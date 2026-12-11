"""Starting workflows, talking to them, and running them.

`Engine` is the client side: start a run, signal it, cancel it, read its
state. It never runs workflow code. `Worker` does that: it claims runnable
workflows from the store, drives each one until it finishes or suspends,
and keeps its leases alive while it does. Run as many workers as you like
against one Postgres database; the lease and fence protocol in `store.py`
keeps each run on exactly one of them at a time.
"""

from __future__ import annotations

import asyncio
import json
import logging
import os
import socket
import time
import uuid
from collections.abc import Awaitable, Callable
from typing import Any

from .execution import (
    NonDeterminismError,
    WorkflowCanceled,
    WorkflowContext,
    WorkflowSuspended,
    _Branch,
    _branch,
    _ctx,
)
from .store import TERMINAL, Claim, LeaseLost, Store, WorkflowExists, WorkflowRow

log = logging.getLogger("conclave")

WorkflowFn = Callable[[Any], Awaitable[Any]]


class WorkflowNotFound(LookupError):
    pass


class WorkflowFailed(Exception):
    def __init__(self, row: WorkflowRow):
        super().__init__(f"workflow {row.id} {row.status}: {row.error}")
        self.row = row


class Engine:
    def __init__(self, store: Store | str, *, namespace: str = "default"):
        self.store = store if isinstance(store, Store) else Store.open(store)
        self.namespace = namespace
        self.workflows: dict[str, WorkflowFn] = {}

    def workflow(self, name: str | None = None) -> Callable[[WorkflowFn], WorkflowFn]:
        def register(fn: WorkflowFn) -> WorkflowFn:
            self.register(name or fn.__name__, fn)
            return fn

        return register

    def register(self, name: str, fn: WorkflowFn) -> None:
        self.workflows[name] = fn

    def _ns(self, namespace: str | None) -> str:
        return namespace or self.namespace

    async def start(
        self,
        name: str,
        input_: Any = None,
        *,
        id: str | None = None,
        namespace: str | None = None,
        delay: float | None = None,
        reuse: bool = False,
    ) -> str:
        """Queue a run and return its id. Starting an id that exists raises
        `WorkflowExists`, unless `reuse=True`, which returns the existing id
        (handy for idempotent HTTP handlers)."""
        workflow_id = id or str(uuid.uuid4())
        run_after = time.time() + delay if delay else None
        created = await asyncio.to_thread(
            self.store.create, self._ns(namespace), workflow_id, name, input_,
            run_after=run_after,
        )
        if not created and not reuse:
            raise WorkflowExists(workflow_id)
        return workflow_id

    async def signal(self, workflow_id: str, name: str, payload: Any = None, *,
                     dedup_key: str | None = None, namespace: str | None = None) -> None:
        ok = await asyncio.to_thread(self.store.signal, self._ns(namespace), workflow_id, name,
                                     payload, dedup_key)
        if not ok:
            raise WorkflowNotFound(f"{workflow_id} doesn't exist or has finished")

    async def decide(self, workflow_id: str, name: str, *, approved: bool, by: str | None = None,
                     comment: str | None = None, namespace: str | None = None) -> None:
        """Resolve an `approval()`. The dedup key makes a double-click (or a
        retried HTTP request) count once."""
        payload = {"approved": approved, "by": by, "comment": comment}
        await self.signal(workflow_id, name, payload, dedup_key=f"decision:{name}",
                          namespace=namespace)

    async def cancel(self, workflow_id: str, *, namespace: str | None = None) -> bool:
        return await asyncio.to_thread(self.store.request_cancel, self._ns(namespace), workflow_id)

    async def retry(self, workflow_id: str, *, namespace: str | None = None) -> bool:
        return await asyncio.to_thread(self.store.retry, self._ns(namespace), workflow_id)

    async def get(self, workflow_id: str, *, namespace: str | None = None) -> WorkflowRow:
        row = await asyncio.to_thread(self.store.get, self._ns(namespace), workflow_id)
        if row is None:
            raise WorkflowNotFound(workflow_id)
        return row

    async def history(self, workflow_id: str, *, namespace: str | None = None):
        return await asyncio.to_thread(self.store.read, self._ns(namespace), workflow_id)

    async def result(self, workflow_id: str, *, timeout: float | None = None,
                     poll: float = 0.1, namespace: str | None = None) -> Any:
        """Wait for a run to finish and return its result, or raise
        `WorkflowFailed`. Polls; fine for scripts and tests."""
        deadline = None if timeout is None else time.monotonic() + timeout
        while True:
            row = await self.get(workflow_id, namespace=namespace)
            if row.status == "completed":
                return row.result
            if row.status in TERMINAL or row.status == "blocked":
                raise WorkflowFailed(row)
            if deadline is not None and time.monotonic() > deadline:
                raise TimeoutError(f"{workflow_id} still {row.status}")
            await asyncio.sleep(poll)


class Worker:
    """Claims and drives runs for the workflows registered on `engine`.

    `concurrency` caps runs in flight on this worker; it is the backpressure:
    a full worker stops claiming and the backlog stays in the database where
    every other worker can see it. `lease` is how long a run stays owned
    without a heartbeat; a crashed worker's runs are picked up by others
    after that.
    """

    def __init__(
        self,
        engine: Engine,
        *,
        concurrency: int = 32,
        lease: float = 30.0,
        poll: float = 0.2,
        id: str | None = None,
    ):
        self.engine = engine
        self.store = engine.store
        self.concurrency = concurrency
        self.lease = lease
        self.poll = poll
        self.id = id or f"{socket.gethostname()}:{os.getpid()}:{uuid.uuid4().hex[:6]}"
        self.started_at = time.time()
        self._active: dict[tuple[str, str], tuple[Claim, asyncio.Task, WorkflowContext | None]] = {}
        self._stopping = asyncio.Event()
        self._wake = asyncio.Event()
        self.drives = 0

    @property
    def names(self) -> list[str]:
        return list(self.engine.workflows)

    async def run(self) -> None:
        """Run until `stop()`. Finishes in-flight drives before returning."""
        beat = asyncio.create_task(self._heartbeat_loop())
        try:
            while not self._stopping.is_set():
                claimed = await self.tick()
                if not claimed:
                    self._wake.clear()
                    try:
                        await asyncio.wait_for(self._wake.wait(), self.poll)
                    except TimeoutError:
                        pass
        finally:
            await self._shutdown()
            beat.cancel()
            await asyncio.to_thread(self.store.worker_gone, self.id)

    def stop(self) -> None:
        self._stopping.set()
        self._wake.set()

    async def tick(self) -> int:
        """Claim as many runs as there's room for and start driving them."""
        room = self.concurrency - len(self._active)
        if room <= 0:
            return 0
        claims = await asyncio.to_thread(self.store.claim, self.id, self.names, room, self.lease)
        for claim in claims:
            key = (claim.namespace, claim.workflow_id)
            task = asyncio.create_task(self._drive(claim))
            self._active[key] = (claim, task, None)
            task.add_done_callback(lambda _t, key=key: self._done(key))
        return len(claims)

    def _done(self, key: tuple[str, str]) -> None:
        self._active.pop(key, None)
        self._wake.set()

    async def drain(self, timeout: float = 30.0) -> None:
        """Drive until nothing is runnable right now. For tests and scripts;
        a long-lived process should use `run()`."""
        deadline = time.monotonic() + timeout
        while True:
            claimed = await self.tick()
            if self._active:
                await asyncio.wait([t for _, t, _ in self._active.values()],
                                   return_when=asyncio.FIRST_COMPLETED)
            elif not claimed:
                return
            if time.monotonic() > deadline:
                raise TimeoutError("drain did not settle")

    async def _heartbeat_loop(self) -> None:
        while True:
            try:
                await self.heartbeat()
            except Exception:  # noqa: BLE001 - a DB blip must not kill the worker
                log.exception("heartbeat failed")
            await asyncio.sleep(self.lease / 3)

    async def heartbeat(self) -> None:
        claims = [claim for claim, _, _ in self._active.values()]
        verdicts = await asyncio.to_thread(self.store.heartbeat, self.id, claims, self.lease)
        await asyncio.to_thread(
            self.store.worker_beat, self.id, socket.gethostname(), os.getpid(), self.names,
            self.concurrency, len(self._active), self.started_at,
        )
        for (namespace, workflow_id), (_, task, ctx) in list(self._active.items()):
            verdict = verdicts.get(workflow_id)
            if verdict == "lost":
                log.warning("lost lease on %s/%s; abandoning drive", namespace, workflow_id)
                task.cancel()
            elif verdict == "cancel" and ctx is not None and not ctx.cancel_requested:
                ctx.cancel_requested = True
                task.cancel()

    async def _shutdown(self, grace: float = 10.0) -> None:
        tasks = [t for _, t, _ in self._active.values()]
        if tasks:
            await asyncio.wait(tasks, timeout=grace)
        for claim, task, _ in list(self._active.values()):
            task.cancel()
            try:
                await task
            except BaseException:  # noqa: BLE001
                pass
            try:
                await asyncio.to_thread(self.store.release, claim, self.id)
            except LeaseLost:
                pass

    async def _drive(self, claim: Claim) -> None:
        self.drives += 1
        store = self.store
        key = (claim.namespace, claim.workflow_id)
        fn = self.engine.workflows[claim.name]
        if claim.cancel_requested:
            await self._finish(claim, "canceled", error="canceled")
            return

        history = await asyncio.to_thread(store.read, claim.namespace, claim.workflow_id)
        ctx = WorkflowContext(self.engine, claim, self.id, history)
        self._active[key] = (claim, self._active[key][1], ctx)
        _ctx.set(ctx)
        _branch.set(_Branch(prefix="", owner=asyncio.current_task()))
        try:
            try:
                value = await fn(history[0].data["input"])
            except NonDeterminismError:
                raise
            except Exception:
                if ctx.broken is not None:
                    raise ctx.broken from None
                raise
            if ctx.broken is not None:
                raise ctx.broken
            if stray := ctx.unvisited():
                raise NonDeterminismError(
                    f"run finished but history has commands the code never reached: {stray[:5]}"
                )
        except WorkflowSuspended:
            if ctx.broken is not None:
                await self._block(claim, ctx.broken)
                return
            wakes = [w for w in ctx.wakeups if w is not None]
            await asyncio.to_thread(store.suspend, claim, self.id, min(wakes) if wakes else None,
                                    sorted(ctx.waiting))
        except (WorkflowCanceled, asyncio.CancelledError):
            if ctx.cancel_requested:
                await self._finish(claim, "canceled", error="canceled")
            else:
                raise  # worker shutdown or lost lease; _shutdown releases the claim
        except LeaseLost:
            log.warning("fenced out of %s/%s", claim.namespace, claim.workflow_id)
        except NonDeterminismError as exc:
            await self._block(claim, exc)
        except Exception as exc:  # noqa: BLE001 - the run failed; record why
            await self._finish(claim, "failed", error=_err(exc))
        else:
            try:
                json.dumps(value)
            except (TypeError, ValueError) as exc:
                error = f"workflow returned a non-JSON value: {exc}"
                await self._finish(claim, "failed", error=error)
            else:
                await self._finish(claim, "completed", result=value)

    async def _finish(self, claim: Claim, status: str, *, result: Any = None,
                      error: str | None = None) -> None:
        try:
            parent = await asyncio.to_thread(self.store.finish, claim, self.id, status,
                                             result=result, error=error)
        except LeaseLost:
            return
        if parent is not None:
            self._wake.set()

    async def _block(self, claim: Claim, exc: BaseException) -> None:
        log.error("blocking %s/%s: %s", claim.namespace, claim.workflow_id, exc)
        try:
            await asyncio.to_thread(self.store.block, claim, self.id, f"NonDeterminismError: {exc}")
        except LeaseLost:
            pass


def _err(exc: BaseException) -> str:
    return f"{type(exc).__name__}: {exc}"

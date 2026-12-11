"""The replay engine: what runs inside a workflow function.

A workflow is a plain async function. Conclave makes it durable the way DBOS,
Restate's SDKs and Temporal's do: every drive runs the function from the top,
and every durable call (`step`, `wait_for_signal`, `sleep`, `child`, ...)
first looks in the recorded history. If the call already happened, it returns
the recorded outcome without doing anything. If not, this is the live edge:
the call really runs, and its outcome is written to the log before the
function is allowed to continue.

Each durable call is identified by a command id assigned when it is called:
a counter within its branch. The main body is one branch. `gather()` gives
each of its arguments a branch of its own, so two branches finishing in a
different order on the next drive still map to the same ids.

Workflow code must make the same durable calls in the same order on every
drive. Read the clock with `now()`, make ids with `uuid()`, and put anything
random or I/O-bound inside a `step`. If code changes under a run that's
already in flight, the run is blocked rather than failed: deploy a fix (or
gate the change with `get_version`) and retry it.
"""

from __future__ import annotations

import asyncio
import contextvars
import json
import random
import time
import uuid as _uuid
from collections.abc import Awaitable, Callable
from dataclasses import dataclass, field
from datetime import UTC, datetime, timedelta
from typing import TYPE_CHECKING, Any, TypeVar

from .events import Event, EventType
from .store import Claim, LeaseLost, Store

if TYPE_CHECKING:
    from .engine import Engine

T = TypeVar("T")

# Retries shorter than this sleep in-process; longer ones give the worker
# slot back and come back through the queue.
INLINE_RETRY_LIMIT = 5.0


class WorkflowSuspended(BaseException):
    """Unwinds the workflow when it can't make progress until a signal or a
    timer. A `BaseException` so `except Exception` in workflow code can't
    swallow it."""


class WorkflowCanceled(BaseException):
    pass


class StepError(Exception):
    """A step failed for good (retries exhausted or non-retryable)."""

    def __init__(self, message: str, type_: str = "Exception", attempts: int = 1):
        super().__init__(message)
        self.type = type_
        self.attempts = attempts


class NonRetryable(Exception):
    """Raise from a step to fail it immediately, skipping the retry policy."""


class WaitTimeout(Exception):
    """`wait_for_signal(..., timeout=...)` ran out of time."""


class ChildFailed(Exception):
    def __init__(self, workflow_id: str, status: str, error: str | None):
        super().__init__(f"child {workflow_id} {status}: {error}")
        self.workflow_id = workflow_id
        self.status = status
        self.error = error


class NonDeterminismError(RuntimeError):
    """The code asked for something different from what the history says
    happened at this point."""


@dataclass(frozen=True, slots=True)
class RetryPolicy:
    max_attempts: int = 3
    initial_interval: float = 1.0
    backoff: float = 2.0
    max_interval: float = 60.0
    non_retryable: tuple[type[BaseException], ...] = ()

    def delay(self, attempt: int) -> float:
        """Delay before attempt `attempt + 1`, with +-20% jitter so a burst of
        failures doesn't retry in lockstep."""
        base = min(self.initial_interval * self.backoff ** (attempt - 1), self.max_interval)
        return base * random.uniform(0.8, 1.2)


DEFAULT_RETRY = RetryPolicy()
NO_RETRY = RetryPolicy(max_attempts=1)


@dataclass(frozen=True, slots=True)
class Decision:
    approved: bool
    by: str | None = None
    comment: str | None = None
    timed_out: bool = False


@dataclass
class _Branch:
    prefix: str
    owner: asyncio.Task | None
    counter: int = 0

    def next(self) -> str:
        cid = f"{self.prefix}{self.counter}"
        self.counter += 1
        return cid


_ctx: contextvars.ContextVar[WorkflowContext] = contextvars.ContextVar("conclave_ctx")
_branch: contextvars.ContextVar[_Branch] = contextvars.ContextVar("conclave_branch")
_step_cid: contextvars.ContextVar[str] = contextvars.ContextVar("conclave_step")


@dataclass
class WorkflowContext:
    engine: Engine
    claim: Claim
    worker_id: str
    history: list[Event]
    cancel_requested: bool = False
    # Set when replay diverges, so the run is blocked even if workflow code
    # catches the NonDeterminismError and carries on.
    broken: NonDeterminismError | None = None
    wakeups: list[float | None] = field(default_factory=list)
    waiting: set[str] = field(default_factory=set)
    _by_cid: dict[str, list[Event]] = field(default_factory=dict)
    _seen: set[str] = field(default_factory=set)

    def __post_init__(self) -> None:
        for event in self.history:
            if event.cid is not None:
                self._by_cid.setdefault(event.cid, []).append(event)

    @property
    def workflow_id(self) -> str:
        return self.claim.workflow_id

    @property
    def namespace(self) -> str:
        return self.claim.namespace

    @property
    def store(self) -> Store:
        return self.engine.store

    def next_cid(self) -> str:
        branch = _branch.get()
        if branch.owner is not asyncio.current_task():
            self.diverged(
                "a durable call ran in a task conclave didn't create (asyncio.gather or "
                "create_task?). Use conclave.gather() so each branch gets stable ids."
            )
        cid = branch.next()
        self._seen.add(cid)
        return cid

    def recorded(self, cid: str, kind: str, name: str) -> list[Event]:
        events = self._by_cid.get(cid, [])
        if events:
            first = events[0]
            first_kind = "wait" if first.type == EventType.WAIT_STARTED else "step"
            if first_kind != kind or first.data.get("name") != name:
                self.diverged(
                    f"history has {first.type.value}({first.data.get('name')!r}) at command "
                    f"{cid}, but the code now calls {kind} {name!r} there"
                )
        return events

    def diverged(self, message: str) -> None:
        self.broken = self.broken or NonDeterminismError(message)
        raise self.broken

    def unvisited(self) -> list[str]:
        return sorted(set(self._by_cid) - self._seen)

    def check_cancel(self) -> None:
        if self.cancel_requested:
            raise WorkflowCanceled()

    def suspend(self, wake_at: float | None) -> None:
        self.wakeups.append(wake_at)
        raise WorkflowSuspended()

    async def write(self, fn: Callable[..., T], *args: Any) -> T:
        return await asyncio.to_thread(fn, self.claim, self.worker_id, *args)


def current_context() -> WorkflowContext:
    try:
        return _ctx.get()
    except LookupError as exc:
        raise RuntimeError("durable calls only work inside a running workflow") from exc


def _describe(exc: BaseException) -> dict[str, str]:
    return {"error": str(exc) or type(exc).__name__, "error_type": type(exc).__name__}


async def step(
    fn: Callable[..., Awaitable[T] | T],
    *args: Any,
    name: str | None = None,
    retry: RetryPolicy | None = None,
    timeout: float | None = None,
    **kwargs: Any,
) -> T:
    """Run `fn` once, durably. Its return value must be JSON-serializable.

    Failures are retried per `retry` (3 attempts with exponential backoff by
    default). Each failed attempt is recorded, and a retry that waits longer
    than a few seconds frees the worker and comes back through the queue.
    Delivery is at-least-once: if the process dies after `fn` returns but
    before the result is written, `fn` runs again. Make it idempotent, for
    example with `idempotency_key()`.
    """
    ctx = current_context()
    cid = ctx.next_cid()
    step_name = name or getattr(fn, "__name__", "step")
    policy = retry or DEFAULT_RETRY
    events = ctx.recorded(cid, "step", step_name)

    for event in events:
        if event.type == EventType.STEP_COMPLETED:
            return event.data["result"]  # type: ignore[no-any-return]
        if event.type == EventType.STEP_FAILED:
            raise StepError(event.data["error"], event.data["error_type"], event.data["attempt"])
    attempt = len(events) + 1
    if events:
        retry_at = events[-1].data["retry_at"]
        if retry_at - time.time() > INLINE_RETRY_LIMIT:
            ctx.suspend(retry_at)

    while True:
        ctx.check_cancel()
        if events and (wait := events[-1].data["retry_at"] - time.time()) > 0:
            await asyncio.sleep(wait)
        started = time.time()
        token = _step_cid.set(cid)
        failure: BaseException | None = None
        try:
            outcome = fn(*args, **kwargs)
            if hasattr(outcome, "__await__"):
                outcome = await asyncio.wait_for(outcome, timeout) if timeout else await outcome
        except Exception as exc:  # noqa: BLE001 - becomes a recorded failure
            failure = exc
        finally:
            _step_cid.reset(token)
        if failure is None:
            try:
                result = json.loads(json.dumps(outcome))
            except (TypeError, ValueError) as exc:
                failure = NonRetryable(f"step {step_name!r} returned a non-JSON value: {exc}")
        if failure is None:
            await ctx.write(ctx.store.append, EventType.STEP_COMPLETED, cid, {
                "name": step_name,
                "result": result,
                "attempt": attempt,
                "started_at": started,
                "duration_ms": round((time.time() - started) * 1000, 3),
            })
            return result  # type: ignore[no-any-return]

        if isinstance(failure, TimeoutError):
            failure = TimeoutError(f"step {step_name!r} timed out after {timeout}s")
        final = (
            attempt >= policy.max_attempts
            or isinstance(failure, NonRetryable)
            or isinstance(failure, policy.non_retryable)
        )
        if final:
            await ctx.write(ctx.store.append, EventType.STEP_FAILED, cid, {
                "name": step_name, "attempt": attempt, **_describe(failure),
            })
            raise StepError(str(failure) or type(failure).__name__, type(failure).__name__,
                            attempt) from failure
        retry_at = time.time() + policy.delay(attempt)
        event = await ctx.write(ctx.store.append, EventType.STEP_ATTEMPT_FAILED, cid, {
            "name": step_name, "attempt": attempt, "retry_at": retry_at, **_describe(failure),
        })
        events = [*events, event]
        attempt += 1
        if retry_at - time.time() > INLINE_RETRY_LIMIT:
            ctx.suspend(retry_at)


async def _wait(name: str, kind: str, meta: Any, timeout: float | timedelta | None):
    """Shared by signals, approvals, sleeps and children. Returns
    ("signal", payload) or ("timeout", None)."""
    ctx = current_context()
    cid = ctx.next_cid()
    events = ctx.recorded(cid, "wait", name)
    for event in events:
        if event.type == EventType.SIGNAL_RECEIVED:
            return "signal", event.data["payload"]
        if event.type == EventType.WAIT_TIMED_OUT:
            return "timeout", None
    if isinstance(timeout, timedelta):
        timeout = timeout.total_seconds()

    if events:
        timeout_at = events[0].data["timeout_at"]
    else:
        ctx.check_cancel()
        timeout_at = None if timeout is None else time.time() + timeout
        await ctx.write(ctx.store.open_wait, cid, name, kind, meta, timeout_at)

    ctx.check_cancel()
    if kind != "timer":
        got = await ctx.write(ctx.store.take_signal, cid, name)
        if got is not None:
            return "signal", got.data["payload"]
    if timeout_at is not None and time.time() >= timeout_at:
        await ctx.write(ctx.store.time_out_wait, cid, name)
        return "timeout", None
    if kind != "timer":
        ctx.waiting.add(name)
    ctx.suspend(timeout_at)
    raise AssertionError("unreachable")


async def wait_for_signal(name: str, *, timeout: float | timedelta | None = None) -> Any:
    """Suspend until `engine.signal(workflow_id, name, payload)`, and return
    the payload. Signals sent before the workflow gets here are buffered, not
    lost. With `timeout`, raises `WaitTimeout` when it runs out."""
    outcome, payload = await _wait(name, "signal", None, timeout)
    if outcome == "timeout":
        raise WaitTimeout(f"no {name!r} signal within the timeout")
    return payload


async def approval(
    name: str,
    *,
    prompt: str,
    assignees: list[str] | None = None,
    timeout: float | timedelta | None = None,
    context: Any = None,
) -> Decision:
    """A human decision. Shows up in the dashboard's approvals inbox and in
    `GET /v1/approvals`. Resolve it with `engine.decide(...)`. On timeout the
    decision is `approved=False, timed_out=True`."""
    meta = {"prompt": prompt, "assignees": assignees or [], "context": context}
    outcome, payload = await _wait(name, "approval", meta, timeout)
    if outcome == "timeout":
        return Decision(approved=False, timed_out=True)
    payload = payload or {}
    return Decision(
        approved=bool(payload.get("approved")),
        by=payload.get("by"),
        comment=payload.get("comment"),
    )


async def sleep(duration: float | timedelta) -> None:
    """A durable timer. The worker slot is released while it runs down, and
    it survives restarts."""
    await _wait("__sleep__", "timer", None, duration)


async def child(
    workflow_name: str,
    input_: Any = None,
    *,
    id: str | None = None,
) -> Any:
    """Start another workflow and wait for its result. The child runs on
    whichever worker picks it up. Canceling the parent cancels the child."""
    ctx = current_context()
    start_cid = ctx.next_cid()
    wait_cid = f"{start_cid}~"  # derived, so it can't collide with a sibling's counter
    child_id = id or f"{ctx.workflow_id}/{start_cid}"

    async def _start() -> str:
        await asyncio.to_thread(
            ctx.store.create, ctx.namespace, child_id, workflow_name, input_,
            parent_id=ctx.workflow_id, parent_cid=wait_cid,
        )
        return child_id

    # Run the start as a step at start_cid without allocating another id.
    events = ctx.recorded(start_cid, "step", f"__child__:{workflow_name}")
    if not events:
        ctx.check_cancel()
        await _start()
        await ctx.write(ctx.store.append, EventType.STEP_COMPLETED, start_cid, {
            "name": f"__child__:{workflow_name}", "result": child_id, "attempt": 1,
            "started_at": time.time(), "duration_ms": 0,
        })
    ctx._seen.add(wait_cid)
    outcome = await _wait_at(ctx, wait_cid, f"__child__:{wait_cid}", {"child_id": child_id})
    if outcome["status"] != "completed":
        raise ChildFailed(child_id, outcome["status"], outcome.get("error"))
    return outcome["result"]


async def _wait_at(ctx: WorkflowContext, cid: str, name: str, meta: Any) -> Any:
    """`_wait` at a caller-chosen cid, for primitives that need two ids."""
    events = ctx.recorded(cid, "wait", name)
    for event in events:
        if event.type == EventType.SIGNAL_RECEIVED:
            return event.data["payload"]
    if not events:
        await ctx.write(ctx.store.open_wait, cid, name, "child", meta, None)
    ctx.check_cancel()
    got = await ctx.write(ctx.store.take_signal, cid, name)
    if got is not None:
        return got.data["payload"]
    ctx.waiting.add(name)
    ctx.suspend(None)


async def gather(*awaitables: Awaitable[Any]) -> list[Any]:
    """Run branches concurrently with stable command ids. Waits for every
    branch, then raises the first failure in argument order, or suspends if
    any branch is waiting."""
    ctx = current_context()
    base = ctx.next_cid()
    tasks = []
    for i, aw in enumerate(awaitables):
        run_ctx = contextvars.copy_context()
        branch = _Branch(prefix=f"{base}.{i}/", owner=None)
        run_ctx.run(_branch.set, branch)
        task = asyncio.get_running_loop().create_task(_as_coro(aw), context=run_ctx)
        branch.owner = task
        tasks.append(task)
    try:
        await asyncio.wait(tasks)
    except asyncio.CancelledError:
        for task in tasks:
            task.cancel()
        await asyncio.gather(*tasks, return_exceptions=True)
        raise

    outcomes = [t.exception() if not t.cancelled() else asyncio.CancelledError() for t in tasks]
    for exc in outcomes:
        if isinstance(exc, (LeaseLost, WorkflowCanceled, asyncio.CancelledError)):
            raise exc
    for exc in outcomes:
        if isinstance(exc, Exception):
            raise exc
    if any(isinstance(exc, WorkflowSuspended) for exc in outcomes):
        raise WorkflowSuspended()
    return [t.result() for t in tasks]


async def _as_coro(aw: Awaitable[Any]) -> Any:
    return await aw


async def now() -> datetime:
    """The current time, recorded once and replayed as a constant."""
    iso = await step(lambda: datetime.now(UTC).isoformat(), name="__now__", retry=NO_RETRY)
    return datetime.fromisoformat(iso)


async def uuid() -> str:
    return await step(lambda: str(_uuid.uuid4()), name="__uuid__", retry=NO_RETRY)


async def get_version(change_id: str, *, max_supported: int) -> int:
    """Gate a change to a workflow's sequence of durable calls. Runs started
    before the change was deployed never reach this call; runs that do record
    `max_supported` the first time and keep that value for their lifetime."""
    return await step(lambda: max_supported, name=f"__version__:{change_id}", retry=NO_RETRY)


def idempotency_key() -> str:
    """A key unique to the step that's about to run in this workflow, stable
    across retries and replays. Pass it to APIs that deduplicate, so an
    at-least-once retry doesn't charge a card twice."""
    ctx = current_context()
    try:
        cid = _step_cid.get()
    except LookupError as exc:
        raise RuntimeError("idempotency_key() only works inside a step") from exc
    return f"{ctx.namespace}:{ctx.workflow_id}:{cid}"

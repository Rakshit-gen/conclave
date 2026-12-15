import asyncio
import time

import pytest

from conclave import (
    ChildFailed,
    EventType,
    NonRetryable,
    RetryPolicy,
    StepError,
    WaitTimeout,
    Worker,
    WorkflowExists,
    WorkflowFailed,
    approval,
    child,
    gather,
    idempotency_key,
    sleep,
    step,
    wait_for_signal,
)


async def run(engine, worker, name, input_=None, **kw):
    wid = await engine.start(name, input_, **kw)
    await worker.drain()
    return wid


async def test_completes_and_returns_value(engine, worker):
    @engine.workflow()
    async def add(inp):
        total = await step(lambda: inp["a"] + inp["b"], name="add")
        return await step(lambda: total * 2, name="double")

    wid = await run(engine, worker, "add", {"a": 2, "b": 3})
    assert await engine.result(wid) == 10
    types = [e.type for e in await engine.history(wid)]
    assert types == [EventType.WORKFLOW_STARTED, EventType.STEP_COMPLETED,
                     EventType.STEP_COMPLETED, EventType.WORKFLOW_COMPLETED]


async def test_duplicate_start_is_rejected_unless_reused(engine, worker):
    @engine.workflow()
    async def noop(_):
        return 1

    await engine.start("noop", id="x")
    with pytest.raises(WorkflowExists):
        await engine.start("noop", id="x")
    assert await engine.start("noop", id="x", reuse=True) == "x"


async def test_steps_do_not_rerun_on_replay(engine, worker):
    calls = []

    @engine.workflow()
    async def wf(_):
        await step(lambda: calls.append(1) or len(calls), name="effect")
        return await wait_for_signal("go")

    wid = await run(engine, worker, "wf")
    assert (await engine.get(wid)).status == "suspended"
    await engine.signal(wid, "go", "ok")
    await worker.drain()
    assert await engine.result(wid) == "ok"
    assert calls == [1]


async def test_signal_sent_before_the_wait_is_buffered(engine, worker):
    @engine.workflow()
    async def wf(_):
        await step(lambda: None, name="slow_part")
        return await wait_for_signal("approve")

    wid = await engine.start("wf")
    await engine.signal(wid, "approve", "early")  # nothing has run yet
    await worker.drain()
    assert await engine.result(wid) == "early"


async def test_signal_dedup_key_delivers_once(engine, worker):
    @engine.workflow()
    async def wf(_):
        first = await wait_for_signal("s")
        second = await wait_for_signal("s", timeout=0.2)
        return [first, second]

    wid = await engine.start("wf")
    await engine.signal(wid, "s", 1, dedup_key="k")
    await engine.signal(wid, "s", 2, dedup_key="k")
    await worker.drain()
    await asyncio.sleep(0.3)
    await worker.drain()
    row = await engine.get(wid)
    assert row.status == "failed" and "WaitTimeout" in row.error


async def test_gather_replays_regardless_of_completion_order(engine, worker):
    async def slow(x, delay):
        await asyncio.sleep(delay)
        return x

    @engine.workflow()
    async def par(_):
        async def branch(tag, delay):
            a = await step(slow, f"{tag}1", delay, name=f"{tag}1")
            b = await step(slow, f"{tag}2", 0, name=f"{tag}2")
            return a + b

        results = await gather(branch("a", 0.05), branch("b", 0))
        await wait_for_signal("go")
        return results

    wid = await run(engine, worker, "par")
    await engine.signal(wid, "go")
    await worker.drain()
    assert await engine.result(wid) == ["a1a2", "b1b2"]


async def test_raw_asyncio_gather_blocks_instead_of_corrupting(engine, worker):
    @engine.workflow()
    async def raw(_):
        return await asyncio.gather(step(lambda: 1, name="a"), step(lambda: 2, name="b"))

    wid = await run(engine, worker, "raw")
    row = await engine.get(wid)
    assert row.status == "blocked" and "conclave.gather" in row.error


async def test_except_exception_cannot_swallow_a_suspension(engine, worker):
    @engine.workflow()
    async def wf(_):
        try:
            return await wait_for_signal("x")
        except Exception:
            return "swallowed"

    wid = await run(engine, worker, "wf")
    assert (await engine.get(wid)).status == "suspended"


async def test_code_change_blocks_the_run_and_retry_resumes_it(engine, worker):
    @engine.workflow("wf")
    async def v1(_):
        await step(lambda: 1, name="one")
        return await wait_for_signal("s")

    wid = await run(engine, worker, "wf")

    @engine.workflow("wf")
    async def broken(_):
        await step(lambda: 1, name="renamed")
        return await wait_for_signal("s")

    await engine.signal(wid, "s", "v")
    await worker.drain()
    row = await engine.get(wid)
    assert row.status == "blocked" and "renamed" in row.error

    @engine.workflow("wf")
    async def fixed_properly(_):
        await step(lambda: 1, name="one")
        return await wait_for_signal("s")

    assert await engine.retry(wid)
    await worker.drain()
    assert await engine.result(wid) == "v"


async def test_catching_nondeterminism_still_blocks(engine, worker):
    @engine.workflow("wf")
    async def v1(_):
        await step(lambda: 1, name="one")
        await wait_for_signal("s")

    wid = await run(engine, worker, "wf")

    @engine.workflow("wf")
    async def sneaky(_):
        try:
            await step(lambda: 1, name="two")
        except Exception:
            pass
        return "kept going"

    await engine.signal(wid, "s")
    await worker.drain()
    assert (await engine.get(wid)).status == "blocked"


async def test_transient_failures_are_retried(engine, worker):
    attempts = []

    def flaky():
        attempts.append(1)
        if len(attempts) < 3:
            raise ConnectionError("try again")
        return "ok"

    @engine.workflow()
    async def wf(_):
        return await step(flaky, retry=RetryPolicy(max_attempts=5, initial_interval=0.01))

    wid = await run(engine, worker, "wf")
    assert await engine.result(wid) == "ok"
    history = await engine.history(wid)
    assert [e.type for e in history].count(EventType.STEP_ATTEMPT_FAILED) == 2


async def test_long_backoff_frees_the_worker_and_survives_restart(engine, worker, monkeypatch):
    monkeypatch.setattr("conclave.core.execution.INLINE_RETRY_LIMIT", 0.05)
    attempts = []

    def flaky():
        attempts.append(1)
        if len(attempts) == 1:
            raise ConnectionError("down")
        return "ok"

    @engine.workflow()
    async def wf(_):
        return await step(flaky, retry=RetryPolicy(initial_interval=0.3, backoff=1))

    wid = await run(engine, worker, "wf")
    row = await engine.get(wid)
    assert row.status == "suspended" and row.lease_owner is None
    await asyncio.sleep(0.4)
    await Worker(engine).drain()  # a different worker finishes it
    assert await engine.result(wid) == "ok"
    assert len(attempts) == 2


async def test_exhausted_and_non_retryable_failures(engine, worker):
    @engine.workflow()
    async def exhausted(_):
        return await step(_boom, retry=RetryPolicy(max_attempts=2, initial_interval=0.01))

    @engine.workflow()
    async def caught(_):
        try:
            await step(_fatal)
        except StepError as exc:
            return [exc.type, exc.attempts, str(exc)]

    w1 = await run(engine, worker, "exhausted")
    row = await engine.get(w1)
    assert row.status == "failed" and "boom" in row.error
    w2 = await run(engine, worker, "caught")
    assert await engine.result(w2) == ["NonRetryable", 1, "nope"]


def _boom():
    raise ValueError("boom")


def _fatal():
    raise NonRetryable("nope")


async def test_step_timeout(engine, worker):
    @engine.workflow()
    async def wf(_):
        async def hang():
            await asyncio.sleep(10)

        return await step(hang, timeout=0.05, retry=RetryPolicy(max_attempts=1))

    wid = await run(engine, worker, "wf")
    row = await engine.get(wid)
    assert row.status == "failed" and "timed out" in row.error


async def test_non_json_result_fails_cleanly(engine, worker):
    @engine.workflow()
    async def wf(_):
        return await step(lambda: object(), name="bad")

    wid = await run(engine, worker, "wf")
    assert "non-JSON" in (await engine.get(wid)).error


async def test_durable_sleep(engine, worker):
    @engine.workflow()
    async def wf(_):
        await sleep(0.3)
        return "woke"

    wid = await run(engine, worker, "wf")
    row = await engine.get(wid)
    assert row.status == "suspended" and row.run_after > time.time()
    await asyncio.sleep(0.35)
    await worker.drain()
    assert await engine.result(wid) == "woke"


async def test_wait_timeout_raises(engine, worker):
    @engine.workflow()
    async def wf(_):
        try:
            await wait_for_signal("never", timeout=0.1)
        except WaitTimeout:
            return "timed out"

    wid = await run(engine, worker, "wf")
    await asyncio.sleep(0.15)
    await worker.drain()
    assert await engine.result(wid) == "timed out"


async def test_approval_shows_up_in_the_inbox_and_resolves(engine, worker, store):
    @engine.workflow()
    async def wf(_):
        decision = await approval("ship", prompt="Ship it?", assignees=["ops"])
        return [decision.approved, decision.by, decision.comment]

    wid = await run(engine, worker, "wf")
    inbox = store.open_waits("default", kind="approval")
    assert [(w["workflow_id"], w["name"], w["meta"]["prompt"]) for w in inbox] == [
        (wid, "ship", "Ship it?")
    ]
    await engine.decide(wid, "ship", approved=True, by="dana", comment="lgtm")
    await engine.decide(wid, "ship", approved=False, by="dana")  # double click: ignored
    await worker.drain()
    assert await engine.result(wid) == [True, "dana", "lgtm"]
    assert store.open_waits("default", kind="approval") == []


async def test_approval_timeout_is_a_rejection(engine, worker):
    @engine.workflow()
    async def wf(_):
        d = await approval("ship", prompt="?", timeout=0.1)
        return [d.approved, d.timed_out]

    wid = await run(engine, worker, "wf")
    await asyncio.sleep(0.15)
    await worker.drain()
    assert await engine.result(wid) == [False, True]


async def test_child_workflows(engine, worker):
    @engine.workflow()
    async def double(x):
        return await step(lambda: x * 2, name="double")

    @engine.workflow()
    async def explode(_):
        raise RuntimeError("child broke")

    @engine.workflow()
    async def parent(_):
        a, b = await gather(child("double", 2), child("double", 5))
        try:
            await child("explode")
        except ChildFailed as exc:
            return [a, b, exc.status]

    wid = await run(engine, worker, "parent")
    assert await engine.result(wid) == [4, 10, "failed"]


async def test_cancel_suspended_run_cascades_to_children(engine, worker):
    @engine.workflow()
    async def waits_forever(_):
        await wait_for_signal("never")

    @engine.workflow()
    async def parent(_):
        await child("waits_forever", id="kid")

    wid = await run(engine, worker, "parent")
    assert (await engine.get("kid")).status == "suspended"
    assert await engine.cancel(wid)
    await worker.drain()
    await worker.drain()
    assert (await engine.get(wid)).status == "canceled"
    assert (await engine.get("kid")).status == "canceled"
    assert not await engine.cancel(wid)  # already terminal


async def test_cancel_interrupts_a_running_step(engine, store):
    started = asyncio.Event()

    @engine.workflow()
    async def wf(_):
        async def long():
            started.set()
            await asyncio.sleep(30)

        await step(long)

    w = Worker(engine, lease=0.3)
    wid = await engine.start("wf")
    runner = asyncio.create_task(w.run())
    await asyncio.wait_for(started.wait(), 5)
    await engine.cancel(wid)
    for _ in range(50):
        if (await engine.get(wid)).status == "canceled":
            break
        await asyncio.sleep(0.05)
    w.stop()
    await runner
    assert (await engine.get(wid)).status == "canceled"


async def test_result_raises_for_failed_runs(engine, worker):
    @engine.workflow()
    async def wf(_):
        raise KeyError("missing")

    wid = await run(engine, worker, "wf")
    with pytest.raises(WorkflowFailed, match="missing"):
        await engine.result(wid)


async def test_idempotency_key_is_stable_across_attempts(engine, worker):
    keys = []

    def charge():
        keys.append(idempotency_key())
        if len(keys) < 2:
            raise ConnectionError("flaky")
        return keys[-1]

    @engine.workflow()
    async def wf(_):
        await step(lambda: None, name="before")
        return await step(charge, retry=RetryPolicy(initial_interval=0.01))

    wid = await run(engine, worker, "wf", id="pay-1")
    assert keys[0] == keys[1] == "default:pay-1:1"
    assert await engine.result(wid) == keys[0]


async def test_early_signal_for_a_later_wait_does_not_spin(engine, worker):
    """Found by the property test: a buffered signal for the second wait used
    to wake the run forever while it was parked on the first."""

    @engine.workflow()
    async def wf(_):
        return [await wait_for_signal("first"), await wait_for_signal("second")]

    wid = await engine.start("wf")
    await engine.signal(wid, "second", 2)
    await worker.drain()
    drives = worker.drives
    await worker.drain()
    assert worker.drives == drives  # parked, not spinning
    await engine.signal(wid, "first", 1)
    await worker.drain()
    assert await engine.result(wid) == [1, 2]


def test_list_pages_through_runs_that_share_updated_at(store):
    for i in range(7):
        assert store.create("default", f"run-{i}", "wf", None)
    with store._tx() as cur:
        cur.execute("UPDATE workflows SET updated_at = 1000.0")
    seen, before, before_id = [], None, None
    while True:
        page = store.list("default", before=before, before_id=before_id, limit=3)
        seen += [r.id for r in page]
        if len(page) < 3:
            break
        before, before_id = page[-1].updated_at, page[-1].id
    assert sorted(seen) == [f"run-{i}" for i in range(7)]
    assert len(seen) == len(set(seen))

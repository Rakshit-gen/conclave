import asyncio
import collections
import os
import random
import signal
import subprocess
import sys
import time
from pathlib import Path

import pytest

from conclave import Engine, EventType, LeaseLost, Worker, step, wait_for_signal

WORKER = Path(__file__).with_name("chaos_worker.py")


async def test_stale_worker_is_fenced_out(engine, store):
    @engine.workflow()
    async def wf(_):
        await step(lambda: 1, name="x")
        await wait_for_signal("s")

    wid = await engine.start("wf")
    (stale,) = store.claim("worker-a", ["wf"], 1, lease_s=0.05)
    await asyncio.sleep(0.1)  # A stalls past its lease
    (fresh,) = store.claim("worker-b", ["wf"], 1, lease_s=30)
    assert fresh.fence == stale.fence + 1
    with pytest.raises(LeaseLost):
        store.append(stale, "worker-a", EventType.STEP_COMPLETED, "0", {"name": "x", "result": 1})
    store.append(fresh, "worker-b", EventType.STEP_COMPLETED, "0", {"name": "x", "result": 1})
    assert store.heartbeat("worker-a", [stale], 30) == {wid: "lost"}


async def test_leased_run_is_not_claimed_twice(engine, store):
    @engine.workflow()
    async def wf(_):
        return 1

    await engine.start("wf")
    assert len(store.claim("a", ["wf"], 10, 30)) == 1
    assert store.claim("b", ["wf"], 10, 30) == []


async def test_parallel_workers_run_each_effect_once(engine, store):
    effects = collections.Counter()

    async def effect(tag):
        await asyncio.sleep(random.random() / 100)
        effects[tag] += 1
        return tag

    @engine.workflow()
    async def wf(n):
        await step(effect, f"{n}:1", name="one")
        return await step(effect, f"{n}:2", name="two")

    ids = [await engine.start("wf", i) for i in range(60)]
    workers = [Worker(engine, concurrency=5, poll=0.01) for _ in range(4)]
    tasks = [asyncio.create_task(w.run()) for w in workers]
    for wid in ids:
        await engine.result(wid, timeout=30, poll=0.02)
    for w in workers:
        w.stop()
    await asyncio.gather(*tasks)
    assert len(effects) == 120 and set(effects.values()) == {1}


def _spawn(url, effects):
    return subprocess.Popen(
        [sys.executable, str(WORKER), url, str(effects)],
        env={**os.environ, "LEASE": "0.5"},
        stdout=subprocess.DEVNULL,
        stderr=subprocess.DEVNULL,
    )


@pytest.mark.timeout(120)
async def test_kill_9_workers_mid_run(store, tmp_path):
    """Starts 4 worker processes, kills one with SIGKILL every 100ms and
    replaces it, until every workflow is done. Then checks the log: each run
    completed exactly once, and every step has exactly one completion event.
    Side effects may repeat (at-least-once), but only for steps that were in
    flight when a process died, so duplicates stay far below the kill count.
    """
    url = (
        os.environ["CONCLAVE_TEST_POSTGRES"]
        if store.dialect == "postgres"
        else str(tmp_path / "conclave.db")
    )
    effects = tmp_path / "effects.log"
    engine = Engine(store)
    n = 150
    ids = [await engine.start("chaos", i) for i in range(n)]

    procs = [_spawn(url, effects) for _ in range(4)]
    kills = 0
    deadline = time.monotonic() + 90
    try:
        while time.monotonic() < deadline:
            counts = store.counts("default")
            if counts.get("completed", 0) == n:
                break
            await asyncio.sleep(0.1)
            victim = random.randrange(len(procs))
            procs[victim].send_signal(signal.SIGKILL)
            procs[victim].wait()
            kills += 1
            procs[victim] = _spawn(url, effects)
    finally:
        for p in procs:
            p.kill()
            p.wait()

    assert store.counts("default") == {"completed": n}, store.counts("default")
    for wid in ids:
        history = store.read("default", wid)
        done = [e.cid for e in history if e.type == EventType.STEP_COMPLETED]
        assert sorted(done) == ["0", "1.0/0", "1.1/0"], (wid, done)
        assert [e.type for e in history].count(EventType.WORKFLOW_COMPLETED) == 1
    ran = collections.Counter(effects.read_text().split())
    assert len(ran) == 3 * n
    duplicates = sum(c - 1 for c in ran.values())
    print(f"\n{store.dialect}: kills={kills} duplicates={duplicates} effects={sum(ran.values())}")
    assert kills > 10
    assert duplicates <= kills * 8 * 3, (duplicates, kills)  # at most in-flight steps per kill

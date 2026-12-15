"""Throughput and latency of Conclave on a fixed workload.

    python bench/conclave_bench.py --db postgresql://localhost/bench \
        --workflows 2000 --steps 5 --workers 4 --concurrency 64

Each workflow runs `steps` sequential steps: no-ops, or with --step-ms a
fixed wait like a call to a model or an API. All workflows are enqueued
first, then the workers start, so this measures the engine, not the client.
Latency is per workflow, from enqueue to completion as recorded in the
database (created_at to the final updated_at).
"""

import argparse
import asyncio
import json
import multiprocessing as mp
import os
import statistics
import sys
import time

sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))

from conclave import Engine, Store, Worker, step  # noqa: E402


def build(db, step_ms=0):
    engine = Engine(db)

    async def wait():
        await asyncio.sleep(step_ms / 1000)

    work = wait if step_ms else (lambda: None)

    @engine.workflow()
    async def bench(n):
        for i in range(n):
            await step(work, name=f"s{i}")
        return n

    return engine


def worker_proc(db, concurrency, stop_at, total, step_ms):
    engine = build(db, step_ms)
    w = Worker(engine, concurrency=concurrency, poll=0.01)

    async def main():
        task = asyncio.create_task(w.run())
        while time.time() < stop_at:
            if engine.store.counts("default").get("completed", 0) >= total:
                break
            await asyncio.sleep(0.05)
        w.stop()
        await task

    asyncio.run(main())
    engine.store.close()


def steady(finish_times, steps):
    """Steps/s between the 10% and 90% completion marks: leaves process
    startup and the long tail out of the number."""
    n = len(finish_times)
    lo, hi = finish_times[n // 10], finish_times[(9 * n) // 10]
    return round((0.8 * n * steps) / (hi - lo), 1)


def main():
    p = argparse.ArgumentParser()
    p.add_argument("--db", required=True)
    p.add_argument("--workflows", type=int, default=1000)
    p.add_argument("--steps", type=int, default=5)
    p.add_argument("--workers", type=int, default=4)
    p.add_argument("--concurrency", type=int, default=64)
    p.add_argument("--step-ms", type=int, default=0, help="each step waits this long")
    a = p.parse_args()

    store = Store.open(a.db)
    with store._tx() as cur:
        for t in ("workflows", "events", "signals", "waits", "workers"):
            cur.execute(f"DELETE FROM {t}")
    t0 = time.time()
    for i in range(a.workflows):
        store.create("default", f"b{i}", "bench", a.steps)
    enqueue = time.time() - t0

    start = time.time()
    args = (a.db, a.concurrency, start + 600, a.workflows, a.step_ms)
    procs = [mp.Process(target=worker_proc, args=args) for _ in range(a.workers)]
    for pr in procs:
        pr.start()
    for pr in procs:
        pr.join()
    rows = store.list("default", limit=a.workflows + 10)
    done = [r for r in rows if r.status == "completed"]
    elapsed = max(r.updated_at for r in done) - start
    lat = sorted(r.updated_at - start for r in done)
    q = statistics.quantiles(lat, n=100)
    out = {
        "engine": "conclave",
        "backend": store.dialect,
        "workflows": a.workflows,
        "steps_per_workflow": a.steps,
        "workers": a.workers,
        "concurrency": a.concurrency,
        "step_ms": a.step_ms,
        "completed": len(done),
        "seconds": round(elapsed, 2),
        "workflows_per_s": round(len(done) / elapsed, 1),
        "steps_per_s": round(len(done) * a.steps / elapsed, 1),
        "enqueue_per_s": round(a.workflows / enqueue, 1),
        "completion_p50_s": round(q[49], 3),
        "completion_p99_s": round(q[98], 3),
        "steady_steps_per_s": steady(lat, a.steps),
    }
    print(json.dumps(out))
    store.close()


if __name__ == "__main__":
    main()

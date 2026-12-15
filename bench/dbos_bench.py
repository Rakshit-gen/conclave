"""The same workload as conclave_bench.py, on DBOS Transact.

    bench/.venv-dbos/bin/python bench/dbos_bench.py --db postgresql://localhost/bench_dbos \
        --workflows 5000 --steps 5 --workers 4 --concurrency 128

Workflows are enqueued on a DBOS queue with DBOSClient before any worker
starts. Each worker process launches DBOS with the queue registered at
`worker_concurrency=concurrency` and a 10ms polling interval (the default is
1s, which would make DBOS look slower than it is). Steps are async no-ops, or
wait --step-ms like a call to a model or an API.
Timing comes from DBOS's own workflow_status table.
"""

import argparse
import asyncio
import json
import multiprocessing as mp
import os
import statistics
import time

import sqlalchemy as sa


def worker_proc(db, concurrency, total, deadline, step_ms):
    from dbos import DBOS

    DBOS(config={
        "name": "bench",
        "system_database_url": db,
        "sys_db_pool_size": int(os.environ.get("DBOS_POOL", "10")),
        "log_level": "WARNING",
    })

    @DBOS.step()
    async def noop(i: int) -> None:
        if step_ms:
            await asyncio.sleep(step_ms / 1000)

    @DBOS.workflow(name="bench")
    async def bench(n: int) -> int:
        for i in range(n):
            await noop(i)
        return n

    DBOS.launch()
    poll = float(os.environ.get("DBOS_POLL", "0.01"))
    DBOS.register_queue("bench", worker_concurrency=concurrency, polling_interval_sec=poll)
    engine = sa.create_engine(db.replace("postgresql://", "postgresql+psycopg://"))
    while time.time() < deadline:
        with engine.connect() as c:
            done = c.execute(sa.text(
                "SELECT COUNT(*) FROM dbos.workflow_status WHERE status = 'SUCCESS'")).scalar()
        if done >= total:
            break
        time.sleep(0.05)
    DBOS.destroy()


def setup(db):
    from dbos import DBOS

    DBOS(config={"name": "bench", "system_database_url": db, "log_level": "WARNING"})
    DBOS.launch()  # runs migrations
    DBOS.destroy()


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

    engine = sa.create_engine(a.db.replace("postgresql://", "postgresql+psycopg://"))
    with engine.begin() as c:
        c.execute(sa.text("DROP SCHEMA IF EXISTS dbos CASCADE"))
    s = mp.get_context("spawn").Process(target=setup, args=(a.db,))
    s.start()
    s.join()

    from dbos import DBOSClient

    client = DBOSClient(system_database_url=a.db)
    t0 = time.time()
    for i in range(a.workflows):
        client.enqueue({"workflow_name": "bench", "queue_name": "bench", "workflow_id": f"b{i}"},
                       a.steps)
    enqueue = time.time() - t0
    client.destroy()

    start = time.time()
    ctx = mp.get_context("spawn")
    procs = [ctx.Process(target=worker_proc, args=(a.db, a.concurrency, a.workflows, start + 600,
                                                          a.step_ms))
             for _ in range(a.workers)]
    for pr in procs:
        pr.start()
    for pr in procs:
        pr.join()

    with engine.connect() as c:
        rows = c.execute(sa.text(
            "SELECT updated_at FROM dbos.workflow_status WHERE status = 'SUCCESS'")).all()
    done = [r[0] / 1000 for r in rows]
    elapsed = max(done) - start
    lat = sorted(t - start for t in done)
    q = statistics.quantiles(lat, n=100)
    print(json.dumps({
        "engine": "dbos",
        "backend": "postgres",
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
    }))


if __name__ == "__main__":
    main()

"""How long a run waits after its worker is killed, and what runs twice.

    python bench/recovery_bench.py --db postgresql://localhost/bench --lease 30

Worker A claims every run. Each run is a chain of 100 ms steps, long enough
to still be going when A is SIGKILLed at a random moment between two of its
lease renewals. Worker B is already running as a standby, with nothing to do
until A's leases run out.

Every step appends "run step start-time" to a file before it does its work,
so the file shows every execution, including ones whose result was never
saved. From it:

- gap: for each run, the time from the kill to its next step starting on B
- redone: executions minus distinct (run, step) pairs, steps that ran twice
"""

import argparse
import asyncio
import json
import multiprocessing as mp
import os
import random
import signal
import statistics
import sys
import tempfile
import time
from collections import Counter

sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))

from conclave import Engine, Store, Worker, step  # noqa: E402

STEP_S = 0.1


def worker_proc(db, lease, effects):
    engine = Engine(db)

    async def work(run, i):
        with open(effects, "a") as f:
            f.write(f"{run} {i} {time.time()}\n")
        await asyncio.sleep(STEP_S)

    @engine.workflow()
    async def chain(arg):
        run, n = arg
        for i in range(n):
            await step(work, run, i, name=f"s{i}")
        return n

    asyncio.run(Worker(engine, concurrency=1000, lease=lease).run())


def once(db, runs, lease):
    store = Store.open(db)
    with store._tx() as cur:
        for t in ("workflows", "events", "signals", "waits", "workers"):
            cur.execute(f"DELETE FROM {t}")
    # A renews every lease/3. Killing it somewhere in (lease/3, 2*lease/3)
    # after it claims lands at a random point between two renewals.
    kill_after = random.uniform(lease / 3, 2 * lease / 3)
    steps = int((kill_after + 3) / STEP_S)
    for r in range(runs):
        store.create("default", f"r{r}", "chain", [r, steps])
    effects = tempfile.mktemp(suffix=".log")

    ctx = mp.get_context("spawn")
    a = ctx.Process(target=worker_proc, args=(db, lease, effects))
    a.start()
    while store.counts("default").get("running", 0) < runs:
        time.sleep(0.01)
    claimed = time.time()
    b = ctx.Process(target=worker_proc, args=(db, lease, effects))
    b.start()
    time.sleep(max(0, claimed + kill_after - time.time()))
    os.kill(a.pid, signal.SIGKILL)
    killed = time.time()
    a.join()
    while store.counts("default").get("completed", 0) < runs:
        if time.time() - killed > lease * 3 + steps * STEP_S + 60:
            break
        time.sleep(0.2)
    b.kill()
    b.join()

    seen = Counter()
    first_after = {}
    with open(effects) as f:
        for line in f:
            run, i, t = line.split()
            seen[run, int(i)] += 1
            if float(t) > killed and run not in first_after:
                first_after[run] = float(t)
    os.remove(effects)
    gaps = sorted(t - killed for t in first_after.values())
    per_run = Counter(run for (run, _), n in seen.items() for _ in range(n - 1))
    out = {
        "lease_s": lease,
        "runs": runs,
        "steps_per_run": steps,
        "killed_after_s": round(kill_after, 2),
        "completed": store.counts("default").get("completed", 0),
        "gap_min_s": round(gaps[0], 2),
        "gap_p50_s": round(statistics.median(gaps), 2),
        "gap_max_s": round(gaps[-1], 2),
        "steps_redone": sum(n - 1 for n in seen.values()),
        "max_redone_per_run": max(per_run.values(), default=0),
    }
    store.close()
    return out


def main():
    p = argparse.ArgumentParser()
    p.add_argument("--db", required=True)
    p.add_argument("--runs", type=int, default=100)
    p.add_argument("--lease", type=float, default=30.0)
    a = p.parse_args()
    print(json.dumps(once(a.db, a.runs, a.lease)))


if __name__ == "__main__":
    main()

# Benchmarks

Conclave against [DBOS Transact](https://github.com/dbos-inc/dbos-transact-py),
the other durable-execution library that keeps everything in Postgres, on the
same machine and the same Postgres server, with the same workload.

These are **local, synthetic** numbers. The steps are no-ops, so the results
measure engine overhead: claiming runs, recording each step and replaying.
Real agent steps take seconds, and at that point neither engine is the
bottleneck. Use these numbers to compare overhead and to see where the
ceiling is, not as a production throughput figure.

## Results (2026-12-11)

![Conclave versus DBOS steady steps per second on three workloads](chart.svg)

Medians of 3 runs per row. Every run of both engines completed all of its
workflows (the `completed` column in `results.jsonl` equals the workflow
count in all 18 runs).

| Workload | Engine | Steady steps/s | Overall steps/s | Run latency p50 | Run latency p99 | Enqueue/s |
|---|---|---:|---:|---:|---:|---:|
| 5000 runs × 5 steps, 4 workers × 64 | Conclave | 6,515 | 6,279 | 2.2s | 4.0s | 5,529 |
| | DBOS | 1,685 | 1,611 | 8.1s | 15.5s | 3,168 |
| 5000 runs × 5 steps, 4 workers × 128 | Conclave | 6,455 | 6,439 | 2.2s | 3.9s | 5,604 |
| | DBOS | 1,758 | 1,638 | 8.6s | 15.2s | 3,184 |
| 2000 runs × 20 steps, 4 workers × 128 | Conclave | 10,019 | 8,896 | 2.4s | 4.5s | 5,130 |
| | DBOS | 1,653 | 1,576 | 14.6s | 25.3s | 3,038 |

- **Steady steps/s** counts steps completed between the 10% and 90%
  completion marks, which leaves out worker start-up and the tail.
  **Overall** is total steps divided by the time from the first worker
  starting to the last run finishing.
- **Run latency** runs from enqueue to completion. Every run is enqueued
  before the workers start, so this mostly measures how fast a backlog
  drains.
- **Enqueue/s** is how fast one client process inserted the 2,000 or 5,000
  runs.

Spread between runs, as (max − min) / median of the steady rate: up to 19%
for Conclave (8,768 to 10,682 in the last row) and up to 23% for DBOS (1,508
to 1,894 in the same row).
`results.jsonl` has every run, and `python bench/chart.py` redraws
`chart.svg` from it (`run.sh` does this at the end).

## Setup

- Apple M4 (10 cores), 16 GB RAM, macOS (Darwin 27.2, arm64)
- PostgreSQL 14.20 from Homebrew with default settings: `fsync` on,
  `synchronous_commit` on, `shared_buffers` 128MB, `max_connections` 100
- Python 3.14, Conclave at this commit, DBOS 3.7.0, each in its own virtualenv
- Each engine got its own database on the same server (`bench` and
  `bench_dbos`), emptied before every run (Conclave's tables are cleared,
  the `dbos` schema is dropped)
- Nothing else heavy was running. An earlier grid overlapped with a test
  run and was thrown away.

## Workload

Each workflow runs N sequential no-op steps. All runs are enqueued first, and
then 4 worker processes start, each allowed 64 or 128 runs in flight. Timing
comes from each engine's own tables (`workflows` for Conclave,
`dbos.workflow_status` for DBOS), not from the client.

DBOS settings: I tried system database pool sizes of 10 and 20 and queue
polling intervals of 10ms and 1ms. A pool of 20 with 10ms polling was the
fastest, so that is what these rows use. The DBOS default polling interval is
1 second, which would have made it look much slower.

## Why a custom harness

The work under test is a backlog of durable workflows drained by several
worker processes, so HTTP load tools like `wrk` or `k6` don't apply.
`conclave_bench.py` and `dbos_bench.py` are kept as close to identical as the
two APIs allow. Read them before trusting the numbers.

## Why Conclave is faster here

On Postgres, Conclave records a step with one statement. That statement
checks the lease's fence token, bumps the run's sequence number and inserts
the event. Workers claim runs in batches with `FOR UPDATE SKIP LOCKED`. I
haven't profiled DBOS closely enough to say where its time goes, so treat
the gap as measured on this workload, not explained.

## Not covered

- Temporal and Restate run as separate servers, and their single-node dev
  modes aren't comparable to a production setup. I haven't benchmarked them.
- Steps with real latency, large payloads, or very long histories (Conclave
  replays the whole history on each drive; see the README's limits section).

## Reproduce

```bash
createdb bench && createdb bench_dbos
python -m venv bench/.venv-dbos && bench/.venv-dbos/bin/pip install dbos==3.7.0 psycopg
CONCLAVE_BENCH_PG=postgresql://localhost sh bench/run.sh   # appends to bench/results.jsonl
```

One configuration on its own:

```bash
.venv/bin/python bench/conclave_bench.py --db postgresql://localhost/bench \
  --workflows 5000 --steps 5 --workers 4 --concurrency 128
DBOS_POOL=20 bench/.venv-dbos/bin/python bench/dbos_bench.py --db postgresql://localhost/bench_dbos \
  --workflows 5000 --steps 5 --workers 4 --concurrency 128
```

The whole grid takes about 20 minutes and keeps every core busy.

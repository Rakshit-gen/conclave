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

## Steps that take time (2026-12-15)

The same harness with `--step-ms`: each step awaits `asyncio.sleep` for that
long, like a call to a model or an API. 2000 runs × 5 steps, 4 workers × 128
in flight, so at most 512 steps can be running at once and the best possible
rate is 512 ÷ the wait. Medians of 3 runs, every run completed.

| Each step waits | Engine | Steady steps/s | Share of 512 ÷ wait | Run latency p50 | Run latency p99 |
|---|---|---:|---:|---:|---:|
| 20 ms | Conclave | 4,796 | 19% of 25,600 | 1.4s | 2.5s |
| | DBOS | 1,139 | 4% | 6.7s | 10.6s |
| 100 ms | Conclave | 4,029 | 79% of 5,120 | 1.6s | 2.9s |
| | DBOS | 1,108 | 22% | 6.9s | 10.9s |

Spread between runs was at most 12% for either engine. DBOS stayed between
1,000 and 1,900 steps/s across every workload here, with or without waits,
which suggests a limit in how fast it dequeues or records steps rather than
in the steps themselves. I haven't profiled it to confirm that.

## Recovery after a crash (2026-12-15)

`recovery_bench.py`, Conclave only. Worker A claims 100 runs, each a chain of
100 ms steps. Worker B is already running with nothing to do. A is SIGKILLed
at a random moment between one third and two thirds of a lease after it
claimed, which lands between two of its renewals (it renews every lease ÷ 3).
Every step appends a line to a file before doing its work, so the file
records every execution, including ones whose result was never saved.

| Lease | Killed after | Wait until each run's next step started on B | Steps run twice | Runs completed |
|---|---|---:|---:|---:|
| 30 s (default) | 14.3s, 14.7s, 12.6s | 25.4s to 27.5s | 100, 100, 100 | 300 of 300 |
| 10 s | 5.5s, 5.4s, 5.1s | 7.9s to 8.4s | 100, 100, 100 | 300 of 300 |
| 3 s | 1.3s, 1.8s, 1.0s | 2.3s to 3.1s | 100, 100, 99 | 300 of 300 |

- **Wait** is the lease minus the time since A's last renewal, plus up to
  0.2s for B's next poll. All runs on a worker share one renewal loop, so
  within one kill every run waited almost exactly as long (within 0.1s).
- **Steps run twice**: never more than one per run, the step that was in
  flight when A died. Its result wasn't saved, so B ran it again; this is the
  at-least-once gap that `idempotency_key()` exists for. No step with a saved
  result ran again. In one kill a run had just saved its step, so 99.
- A shorter lease recovers faster but costs one renewal write per run every
  lease ÷ 3. A cleanly stopped worker releases its runs at once and doesn't
  wait out the lease; this measures the crash case.
- DBOS isn't in this table. As far as I can tell from its docs, a dead
  process's workflows are recovered when an executor with the same id
  restarts, or through its hosted service, so the setup isn't the same and a
  side-by-side number would mislead.

`recovery.jsonl` has every kill.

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
- Large payloads, very long histories (Conclave replays the whole history on
  each drive; see the README's limits section), and steps longer than 100 ms.
- Postgres on a separate machine. Everything here ran on one laptop.

## Reproduce

```bash
createdb bench && createdb bench_dbos
python -m venv bench/.venv-dbos && bench/.venv-dbos/bin/pip install dbos==3.7.0 psycopg
CONCLAVE_BENCH_PG=postgresql://localhost sh bench/run.sh   # appends to bench/results.jsonl
```

One configuration on its own (add `--step-ms 100` for timed steps):

```bash
.venv/bin/python bench/conclave_bench.py --db postgresql://localhost/bench \
  --workflows 5000 --steps 5 --workers 4 --concurrency 128
DBOS_POOL=20 bench/.venv-dbos/bin/python bench/dbos_bench.py --db postgresql://localhost/bench_dbos \
  --workflows 5000 --steps 5 --workers 4 --concurrency 128
.venv/bin/python bench/recovery_bench.py --db postgresql://localhost/bench --lease 30
```

The whole grid takes about 30 minutes and keeps every core busy. A small
version of the throughput and recovery runs also runs in CI on every push, to
catch big slowdowns; shared runners are too noisy to catch small ones.

#!/bin/sh
# Runs both engines on the same Postgres with the same workload grid, three
# times each, appending one JSON line per run to bench/results.jsonl.
#   CONCLAVE_BENCH_PG=postgresql://localhost sh bench/run.sh
set -e
PG=${CONCLAVE_BENCH_PG:-postgresql://localhost}
cd "$(dirname "$0")/.."
run() {
  for i in 1 2 3; do
    .venv/bin/python bench/conclave_bench.py --db "$PG/bench" \
      --workflows $1 --steps $2 --workers $3 --concurrency $4 >> bench/results.jsonl
    DBOS_POOL=20 bench/.venv-dbos/bin/python bench/dbos_bench.py --db "$PG/bench_dbos" \
      --workflows $1 --steps $2 --workers $3 --concurrency $4 2>/dev/null >> bench/results.jsonl
  done
}
run 5000 5 4 64
run 5000 5 4 128
run 2000 20 4 128
python3 "$(dirname "$0")/chart.py"

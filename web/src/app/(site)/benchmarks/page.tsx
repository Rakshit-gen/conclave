import type { Metadata } from "next";
import { loadBench } from "@/lib/bench";

export const metadata: Metadata = { title: "Benchmarks" };

const f = (x: number) => Math.round(x).toLocaleString("en-US");

export default function Benchmarks() {
  const rows = loadBench();
  return (
    <main className="wrap" style={{ paddingTop: 36 }}>
      <div className="prose">
        <h1>Benchmarks</h1>
        <p>
          Conclave 0.2 and DBOS Transact 3.7.0 on the same Postgres 14 server, the same machine (Apple M4, 10 cores, 16 GB,
          default Postgres settings) and the same workload, measured on 2026-12-11. These are <b>local, synthetic</b> numbers: the
          steps do nothing, so they measure engine overhead (claiming, recording, replaying), not production throughput.
        </p>
      </div>
      <div className="table-wrap" style={{ overflowX: "auto", margin: "20px 0" }}>
        <table>
          <thead><tr><th>Workload</th><th>Engine</th><th className="num">Runs</th><th>All completed</th><th className="num">Steady steps/s</th><th className="num">Overall steps/s</th><th className="num">Run p50</th><th className="num">Run p99</th><th className="num">Enqueue/s</th><th>Steady rate per run</th></tr></thead>
          <tbody>{rows.map((r) => (
            <tr key={r.config + r.engine}>
              <td className="small">{r.config}</td><td>{r.engine}</td><td className="num">{r.runs}</td><td>{r.completedAll ? "yes" : <b className="error">no</b>}</td>
              <td className="num">{f(r.steady)}</td><td className="num">{f(r.overall)}</td><td className="num">{r.p50.toFixed(1)}s</td><td className="num">{r.p99.toFixed(1)}s</td>
              <td className="num">{f(r.enqueue)}</td><td className="small mono">{r.steadyRuns.map(f).join(", ")}</td>
            </tr>))}
          </tbody>
        </table>
      </div>
      <div className="prose">
        <h2>Method</h2>
        <p>Each workflow runs N sequential no-op steps. All runs are enqueued first, then 4 worker processes start with 64 or 128 runs in flight each. Timing comes from each engine&apos;s own tables. Figures are medians of three runs. Steady steps/s counts steps between the 10% and 90% completion marks; overall divides all steps by the time from the first worker starting to the last run finishing.</p>
        <p>DBOS ran with a system database pool of 20 and 10ms queue polling, the fastest of the settings I tried (pools of 10 and 20, polling at 10ms and 1ms). Its default polling interval is 1 second, which would have made it look much slower.</p>
        <h2>Not covered</h2>
        <p>Temporal and Restate run as separate servers and weren&apos;t benchmarked. Nor were steps with real latency, large payloads or very long histories.</p>
        <h2>Reproduce</h2>
        <pre>{`createdb bench && createdb bench_dbos
python -m venv bench/.venv-dbos && bench/.venv-dbos/bin/pip install dbos==3.7.0 psycopg
CONCLAVE_BENCH_PG=postgresql://localhost sh bench/run.sh`}</pre>
        <p>The harnesses are <a href="https://github.com/Rakshit-gen/conclave/tree/main/bench">bench/conclave_bench.py and bench/dbos_bench.py</a>. The raw results, one line per run, are in <code>bench/results.jsonl</code>.</p>
      </div>
    </main>
  );
}

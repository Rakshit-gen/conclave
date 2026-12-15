import type { Metadata } from "next";
import { loadBench } from "@/lib/bench";

export const metadata: Metadata = { title: "Benchmarks" };

const f = (x: number) => Math.round(x).toLocaleString("en-US");
const spread = (xs: number[]) => {
  const s = [...xs].sort((a, b) => a - b);
  return Math.round(((s[s.length - 1] - s[0]) / s[(s.length - 1) >> 1]) * 100);
};

export default function Benchmarks() {
  const rows = loadBench();
  const pairs = rows.filter((r) => r.engine.startsWith("Conclave")).map((c) => ({ c, d: rows.find((r) => r.config === c.config && r !== c)! }));
  const ratios = pairs.map(({ c, d }) => c.steady / d.steady);
  const lo = Math.min(...ratios).toFixed(1), hi = Math.max(...ratios).toFixed(1);
  const p50 = pairs.map(({ c, d }) => c.p50 / d.p50);
  const pct = (x: number) => Math.round(x * 100);
  const allDone = rows.every((r) => r.completedAll);
  const maxSpread = (engine: string) => Math.max(...rows.filter((r) => r.engine.startsWith(engine)).map((r) => spread(r.steadyRuns)));

  return (
    <main className="wrap" style={{ paddingTop: 36 }}>
      <div className="prose">
        <h1>Benchmarks</h1>
        <p>
          How much does it cost to make a workflow durable? Every step has to be written to Postgres before the
          function moves on, and every run has to be claimed by a worker first. This page measures that cost for
          Conclave and for <a href="https://github.com/dbos-inc/dbos-transact-py">DBOS Transact</a>, the other
          durable-execution library that keeps everything in Postgres, on the same machine, the same Postgres server
          and the same workload.
        </p>
        <p>
          The short version: on this workload Conclave recorded <b>{lo}× to {hi}×</b> as many steps per second as
          DBOS, and the median run finished in {pct(Math.min(...p50))}% to {pct(Math.max(...p50))}% of the time DBOS took. {allDone ? "Every run of both engines completed all of its workflows." : ""}
        </p>
        <p>
          The steps do nothing, on purpose. With empty steps, the only work left is the engine&apos;s own: claiming
          runs, writing each result and replaying history. A real agent step spends seconds waiting on a model, and at
          that point neither engine is the bottleneck. So read these as a measure of overhead and of where the ceiling
          is, not as the throughput you&apos;ll see in production.
        </p>

        <h2>Results</h2>
        <p>
          Three workloads, each run three times per engine. The figures are the medians. Each workload enqueues every
          run up front, then starts 4 worker processes that drain the backlog.
        </p>
      </div>

      <div className="table-wrap" style={{ overflowX: "auto", margin: "20px 0" }}>
        <table>
          <thead><tr><th>Workload</th><th>Engine</th><th className="num">Steps/s, steady</th><th className="num">Steps/s, overall</th><th className="num">Run done, p50</th><th className="num">Run done, p99</th><th className="num">Enqueued/s</th><th>Steady rate of each of the {rows[0]?.runs} runs</th></tr></thead>
          <tbody>{rows.map((r) => (
            <tr key={r.config + r.engine}>
              <td className="small">{r.config}</td><td>{r.engine}{r.completedAll ? "" : <b className="error"> (not all completed)</b>}</td>
              <td className="num">{f(r.steady)}</td><td className="num">{f(r.overall)}</td><td className="num">{r.p50.toFixed(1)}s</td><td className="num">{r.p99.toFixed(1)}s</td>
              <td className="num">{f(r.enqueue)}</td><td className="small mono">{r.steadyRuns.map(f).join(", ")}</td>
            </tr>))}
          </tbody>
        </table>
      </div>

      <div className="prose">
        <h2>Reading the columns</h2>
        <ul>
          <li><b>Steps/s, steady</b> counts the steps completed between the moment 10% of runs had finished and the moment 90% had. That cuts out worker start-up at one end and the last few stragglers at the other, so it&apos;s the rate the engine holds once it&apos;s going.</li>
          <li><b>Steps/s, overall</b> is every step divided by the time from the first worker starting to the last run finishing. Start-up and the tail are in it, which is why it&apos;s a little lower.</li>
          <li><b>Run done, p50 and p99</b> run from a workflow being enqueued to it completing. All runs are enqueued before the workers start, so most of this is time spent waiting in the backlog. It tells you how fast a pile of work drains, not how long one run takes on an idle system.</li>
          <li><b>Enqueued/s</b> is how fast a single client process could insert the 2,000 or 5,000 runs before the workers started.</li>
          <li>The last column shows all three measurements, so you can see how much they moved. The widest spread across a row&apos;s runs, as (max − min) / median, was {maxSpread("Conclave")}% for Conclave and {maxSpread("DBOS")}% for DBOS. Laptops are noisy; the gap between the engines is much bigger than the noise.</li>
        </ul>

        <h2>The machine</h2>
        <ul>
          <li>Apple M4 with 10 cores and 16 GB of RAM, on macOS.</li>
          <li>PostgreSQL 14 from Homebrew with its default settings, so <code>fsync</code> and <code>synchronous_commit</code> are on: every commit waits for the disk, as it would in production.</li>
          <li>Python 3.14. Conclave 0.2 and DBOS 3.7.0, each in its own virtualenv.</li>
          <li>Each engine had its own database on the same server, emptied before every run. Nothing else heavy was running. An earlier set of runs overlapped with a test suite and was thrown away.</li>
        </ul>

        <h2>Being fair to DBOS</h2>
        <p>
          Out of the box, DBOS polls its queue once a second, which would make it look far slower than it is. I tried
          system database pools of 10 and 20 connections and polling every 10ms and every 1ms, and used the fastest
          combination, a pool of 20 with 10ms polling, for every DBOS row above.
        </p>
        <p>
          Both harnesses, <code>bench/conclave_bench.py</code> and <code>bench/dbos_bench.py</code>, are kept as close
          to identical as the two APIs allow, and timing is read from each engine&apos;s own tables rather than from
          the client. If you know DBOS better than I do and see a setting that would change the picture, I&apos;d like
          to hear about it.
        </p>

        <h2>Why the gap</h2>
        <p>
          On Postgres, Conclave records a step with one SQL statement: it checks the worker&apos;s fence token,
          advances the run&apos;s sequence number and inserts the event, all at once. Workers also claim runs in
          batches with <code>FOR UPDATE SKIP LOCKED</code> instead of one at a time. That&apos;s what I&apos;d point
          to on the Conclave side. I haven&apos;t profiled DBOS closely enough to say where its time goes, so treat
          the gap as measured on this workload, not explained.
        </p>

        <h2>What this doesn&apos;t tell you</h2>
        <ul>
          <li><b>Temporal and Restate aren&apos;t here.</b> They run as separate servers, and their single-node dev modes wouldn&apos;t be a fair stand-in for a production cluster, so I haven&apos;t benchmarked them.</li>
          <li><b>Real steps.</b> Steps that take seconds, carry large payloads, or call slow APIs weren&apos;t measured. With those, the engine&apos;s overhead becomes a small share of the total.</li>
          <li><b>Very long runs.</b> These workflows have 5 or 20 steps. Conclave replays a run&apos;s whole history each time a worker picks it up, so a run with tens of thousands of steps would be slower than these numbers suggest.</li>
          <li><b>Tuned Postgres or bigger hardware.</b> Everything here is a laptop on default settings.</li>
        </ul>

        <h2>Run it yourself</h2>
        <p>You need a local Postgres. This runs the whole grid and appends to <code>bench/results.jsonl</code>; it keeps every core busy for about 20 minutes:</p>
        <pre>{`createdb bench && createdb bench_dbos
python -m venv bench/.venv-dbos && bench/.venv-dbos/bin/pip install dbos==3.7.0 psycopg
CONCLAVE_BENCH_PG=postgresql://localhost sh bench/run.sh`}</pre>
        <p>
          The harnesses and every raw result, one line per run, are in{" "}
          <a href="https://github.com/Rakshit-gen/conclave/tree/main/bench">bench/ on GitHub</a>. This page is built
          from that file, so the numbers here are the numbers there.
        </p>
      </div>
    </main>
  );
}

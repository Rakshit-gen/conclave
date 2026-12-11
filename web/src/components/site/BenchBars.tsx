import type { BenchRow } from "@/lib/bench";

// Horizontal bars from bench/results.jsonl medians, one group per workload.
export function BenchBars({ rows }: { rows: BenchRow[] }) {
  const configs = [...new Set(rows.map((r) => r.config))];
  const max = Math.max(...rows.map((r) => r.steady));
  return (
    <div className="bars">
      {configs.map((c) => (
        <div key={c} className="bars-group">
          <div className="bars-label mono">{c.replace(/, 4 workers × (\d+)/, " · 4×$1")}</div>
          {rows.filter((r) => r.config === c).sort((a, b) => b.steady - a.steady).map((r) => (
            <div key={r.engine} className={r.engine.startsWith("Conclave") ? "bar us" : "bar"}>
              <span className="bar-name">{r.engine.split(" ")[0]}</span>
              <span className="bar-track"><span className="bar-fill" style={{ width: `${(r.steady / max) * 100}%` }} /></span>
              <span className="bar-val mono">{Math.round(r.steady).toLocaleString("en-US")}<span className="muted"> steps/s · p99 {r.p99.toFixed(1)}s</span></span>
            </div>
          ))}
        </div>
      ))}
    </div>
  );
}

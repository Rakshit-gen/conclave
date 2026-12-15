"use client";
import { useEffect, useRef, useState } from "react";
import type { BenchRow } from "@/lib/bench";
import { CountUp } from "./CountUp";

// Horizontal bars from bench/results.jsonl medians, one group per workload.
export function BenchBars({ rows }: { rows: BenchRow[] }) {
  const configs = [...new Set(rows.map((r) => r.config))];
  const max = Math.max(...rows.map((r) => r.steady));
  // bars grow from zero the first time they come into view
  const ref = useRef<HTMLDivElement>(null);
  const [shown, setShown] = useState(false);
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    const io = new IntersectionObserver(([e]) => { if (e.isIntersecting) { setShown(true); io.disconnect(); } }, { threshold: 0.3 });
    io.observe(el);
    return () => io.disconnect();
  }, []);
  return (
    <div ref={ref} className={shown ? "bars in" : "bars"}>
      {configs.map((c) => (
        <div key={c} className="bars-group">
          <div className="bars-label mono">{c.replace(/, 4 workers × (\d+)/, " · 4×$1")}</div>
          {rows.filter((r) => r.config === c).sort((a, b) => b.steady - a.steady).map((r) => (
            <div key={r.engine} className={r.engine.startsWith("Conclave") ? "bar us" : "bar"}>
              <span className="bar-name">{r.engine.split(" ")[0]}</span>
              <span className="bar-track"><span className="bar-fill" style={{ width: `${(r.steady / max) * 100}%` }} /></span>
              <span className="bar-val mono"><CountUp to={Math.round(r.steady)} /><span className="muted"> steps/s · p99 {r.p99.toFixed(1)}s</span></span>
            </div>
          ))}
        </div>
      ))}
    </div>
  );
}

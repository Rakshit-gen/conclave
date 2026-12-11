"use client";
import { useState } from "react";
import { dur, json, stamp } from "@/lib/format";
import type { Span } from "@/lib/types";

const COLOR: Record<string, string> = {
  completed: "var(--ok)", failed: "var(--bad)", timed_out: "var(--bad)", retrying: "var(--warn)", open: "var(--accent)",
};

/** One row per durable call, positioned on the run's own clock. */
export function Timeline({ spans, origin }: { spans: Span[]; origin: number }) {
  const [sel, setSel] = useState<string | null>(null);
  if (!spans.length) return <div className="panel empty">No durable calls recorded yet.</div>;
  const end = Math.max(...spans.map((s) => s.start + s.duration), origin + 0.001);
  const total = end - origin;
  const pct = (t: number) => `${((t - origin) / total) * 100}%`;
  const picked = spans.find((s) => s.cid === sel);
  return (
    <div className="panel">
      <div className="tl" role="list" aria-label="Durable calls in order">
        <div className="tl-axis small muted"><span>0</span><span>{dur(total)}</span></div>
        {spans.map((s) => (
          <button key={s.cid} role="listitem" className={sel === s.cid ? "tl-row on" : "tl-row"} onClick={() => setSel(sel === s.cid ? null : s.cid)}
            aria-label={`${s.kind} ${s.name ?? ""} call ${s.cid}, ${s.status}, ${dur(s.duration)}`}>
            <span className="tl-label">
              <span className="mono small muted">{s.cid}</span> {s.name ?? s.kind}
              <span className="small muted"> {s.kind !== "step" ? s.kind : ""}{s.attempts > 1 ? ` · ${s.attempts} attempts` : ""}</span>
            </span>
            <span className="tl-track">
              <span className="tl-bar" style={{ left: pct(s.start), width: `max(2px, ${(s.duration / total) * 100}%)`, background: COLOR[s.status] ?? "var(--idle)", opacity: s.status === "open" ? 0.55 : 1 }} />
            </span>
            <span className="tl-dur small"><span className={`st st-${s.status}`}>{s.status === "open" ? "waiting" : s.status}</span> {dur(s.duration)}</span>
          </button>
        ))}
      </div>
      {picked && (
        <div className="panel-body" style={{ borderTop: "1px solid var(--rule-2)" }}>
          <dl className="kv">
            <dt>Call id</dt><dd className="mono">{picked.cid}</dd>
            <dt>Kind</dt><dd>{picked.kind}</dd>
            <dt>Started</dt><dd>{stamp(picked.start)}</dd>
            <dt>Ended</dt><dd>{picked.end ? stamp(picked.end) : "not yet"}</dd>
            {picked.retry_at != null && picked.status === "retrying" && <><dt>Next attempt</dt><dd>{stamp(picked.retry_at)}</dd></>}
            {picked.timeout_at != null && <><dt>Times out</dt><dd>{stamp(picked.timeout_at)}</dd></>}
          </dl>
          {picked.errors.length > 0 && <><h3 style={{ marginTop: 12 }}>Errors, one per failed attempt</h3><pre className="small">{json(picked.errors)}</pre></>}
          {picked.payload !== undefined && <><h3 style={{ marginTop: 12 }}>Signal payload</h3><pre className="small">{json(picked.payload)}</pre></>}
          {picked.meta && <><h3 style={{ marginTop: 12 }}>Wait details</h3><pre className="small">{json(picked.meta)}</pre></>}
        </div>
      )}
    </div>
  );
}

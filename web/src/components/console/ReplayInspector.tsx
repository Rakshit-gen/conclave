"use client";
import { useMemo, useState } from "react";
import { json } from "@/lib/format";
import type { Event } from "@/lib/types";

const SETTLED = new Set(["STEP_COMPLETED", "STEP_FAILED", "SIGNAL_RECEIVED", "WAIT_TIMED_OUT"]);

/**
 * Pick a point in the log and see what a worker replaying from there would
 * do: which durable calls return straight from the log, and which call is the
 * first one that would actually run.
 */
export function ReplayInspector({ events }: { events: Event[] }) {
  const last = events.at(-1)?.seq ?? 0;
  const [at, setAt] = useState<number | null>(null);
  const seq = at ?? last;

  const calls = useMemo(() => {
    const byCid = new Map<string, { cid: string; name: string; first: number; settled: Event | null; attempts: number; waiting: boolean }>();
    for (const e of events) {
      if (e.seq > seq || !e.cid) continue;
      const c = byCid.get(e.cid) ?? { cid: e.cid, name: String(e.data.name ?? ""), first: e.seq, settled: null, attempts: 0, waiting: false };
      if (e.type === "STEP_ATTEMPT_FAILED") c.attempts += 1;
      if (e.type === "WAIT_STARTED") c.waiting = true;
      if (SETTLED.has(e.type)) c.settled = e;
      byCid.set(e.cid, c);
    }
    return [...byCid.values()].sort((a, b) => a.first - b.first);
  }, [events, seq]);

  const terminal = events.find((e) => e.seq <= seq && e.type.startsWith("WORKFLOW_") && e.type !== "WORKFLOW_STARTED");
  const open = calls.filter((c) => !c.settled);
  const current = events.find((e) => e.seq === seq);

  return (
    <div className="panel">
      <div className="panel-body">
        <label htmlFor="seq">Replay as of event <b className="mono">{seq}</b> of {last}</label>
        <input id="seq" type="range" min={0} max={last} value={seq} onChange={(e) => setAt(+e.target.value)} style={{ width: "100%" }} />
        <div className="row small">
          <button onClick={() => setAt(Math.max(0, seq - 1))} disabled={seq === 0}>Previous event</button>
          <button onClick={() => setAt(Math.min(last, seq + 1))} disabled={seq === last}>Next event</button>
          {current && <span className="mono muted">{current.type}{current.cid ? ` · call ${current.cid}` : ""}</span>}
        </div>
        <p className="small" style={{ marginTop: 12 }}>
          {terminal
            ? <>The run had finished ({terminal.type.replace("WORKFLOW_", "").toLowerCase()}). A replay would not run.</>
            : open.length
              ? <>A worker replaying here returns {calls.length - open.length} recorded call{calls.length - open.length === 1 ? "" : "s"} from the log without running them, then resumes at call <b className="mono">{open[0].cid}</b>{open[0].waiting ? ", which is a wait, so the run suspends until it resolves" : ", which runs again"}.</>
              : <>A worker replaying here returns all {calls.length} recorded calls from the log, then runs the next call the code makes, which has no record yet.</>}
        </p>
      </div>
      <table>
        <thead><tr><th>Call id</th><th>Name</th><th>On replay</th><th>Recorded result</th></tr></thead>
        <tbody>
          {calls.map((c) => (
            <tr key={c.cid}>
              <td className="mono small">{c.cid}</td>
              <td className="small">{c.name}</td>
              <td className="small">{c.settled ? <span className="st-completed">from the log</span> : c.waiting ? <span className="st-open">waits</span> : <span className="st-running">runs again{c.attempts ? ` (attempt ${c.attempts + 1})` : ""}</span>}</td>
              <td className="wide"><code className="small">{c.settled ? json(c.settled.data.result ?? c.settled.data.payload ?? c.settled.data.error ?? null, 160) : ""}</code></td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

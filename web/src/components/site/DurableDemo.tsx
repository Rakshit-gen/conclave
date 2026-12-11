"use client";
import { useState } from "react";

/*
 * A browser-side model of what the engine does with one workflow. It follows
 * the same rules as conclave/core (replay from the top, results looked up by
 * call id, A2A message ids derived from the call so an agent dedups a resend,
 * approvals as buffered signals), but nothing here talks to a server.
 */

type Call = { cid: string; kind: "delegate" | "approval" | "step"; label: string; agent?: string; line: string };
const CALLS: Call[] = [
  { cid: "0", kind: "delegate", label: "research", agent: "researcher", line: 'notes = await delegate(skill="research", message=topic)' },
  { cid: "1", kind: "delegate", label: "write", agent: "writer", line: 'draft = await delegate(skill="writing", message=notes)' },
  { cid: "2", kind: "approval", label: "publish", line: 'decision = await approval("publish", prompt="Publish?")' },
  { cid: "3", kind: "step", label: "publish", line: "await step(publish, draft)" },
];

type LogRow = { seq: number; type: string; cid?: string; note: string };
type State = {
  log: LogRow[];
  worker: number | null; // which worker holds the lease, null when none is running
  workers: number; // workers started so far
  inflight: string | null; // call whose side effect happened but isn't recorded
  tasks: Record<string, string[]>; // agent -> message ids it has accepted
  signal: boolean; // approval decision buffered
  suspended: boolean;
  done: boolean;
  narration: string[];
  lastReplayed: string[];
};

const fresh = (): State => ({
  log: [{ seq: 0, type: "WORKFLOW_STARTED", note: 'input "durable execution"' }],
  worker: 1, workers: 1, inflight: null, tasks: { researcher: [], writer: [] }, signal: false, suspended: false, done: false,
  narration: ["Worker 1 claimed the run. Press Next to let it work, or kill it at any point."], lastReplayed: [],
});

const recorded = (s: State, cid: string) => s.log.some((r) => r.cid === cid && (r.type === "STEP_COMPLETED" || r.type === "SIGNAL_RECEIVED"));

function advance(s0: State): State {
  const s: State = { ...s0, log: [...s0.log], tasks: { ...s0.tasks }, narration: [...s0.narration] };
  if (s.worker === null || s.done || s.suspended) return s0;
  const seq = () => s.log.length;
  const replayed = CALLS.filter((c) => recorded(s, c.cid)).map((c) => c.cid);
  const next = CALLS.find((c) => !recorded(s, c.cid));
  s.lastReplayed = replayed;
  if (!next) {
    s.log.push({ seq: seq(), type: "WORKFLOW_COMPLETED", note: "published" });
    s.done = true;
    s.narration.push("Every call has a record, so the function returned. The run is completed.");
    return s;
  }
  const replayNote = replayed.length ? `Replayed call${replayed.length > 1 ? "s" : ""} ${replayed.join(", ")} from the log without running them. ` : "";
  if (next.kind === "delegate") {
    const mid = `run-42:${next.cid}`;
    if (s.inflight !== next.cid) {
      const known = s.tasks[next.agent!].includes(mid);
      if (!known) s.tasks[next.agent!] = [...s.tasks[next.agent!], mid];
      s.inflight = next.cid;
      s.narration.push(`${replayNote}Call ${next.cid}: sent message ${mid} to the ${next.agent}. ` +
        (known ? "The agent already has a task for that message id, so it returned that task instead of starting over." : "The agent started a task."));
    } else {
      s.log.push({ seq: seq(), type: "STEP_COMPLETED", cid: next.cid, note: `${next.agent} replied` });
      s.inflight = null;
      s.narration.push(`Call ${next.cid}: the ${next.agent}'s task finished and its result was written to the log.`);
    }
  } else if (next.kind === "approval") {
    if (s.signal) {
      s.log.push({ seq: seq(), type: "SIGNAL_RECEIVED", cid: next.cid, note: "approved by ada" });
      s.narration.push(`${replayNote}Call 2: the decision was waiting in the signal table, so the approval returned it.`);
    } else {
      if (!s.log.some((r) => r.cid === next.cid)) s.log.push({ seq: seq(), type: "WAIT_STARTED", cid: next.cid, note: "approval: publish" });
      s.suspended = true;
      s.narration.push(`${replayNote}Call 2 is an approval with no decision yet. The run suspended and released the worker. It can wait for days.`);
    }
  } else {
    s.log.push({ seq: seq(), type: "STEP_COMPLETED", cid: next.cid, note: "post published" });
    s.narration.push(`${replayNote}Call 3: publish ran and its result was recorded.`);
  }
  return s;
}

export function DurableDemo() {
  const [s, set] = useState<State>(fresh);
  const kill = () => set((p) => ({
    ...p, worker: null, lastReplayed: [],
    narration: [...p.narration, p.inflight
      ? `Worker ${p.worker} was killed after sending call ${p.inflight}, before the result was recorded. The agent's task is still there.`
      : `Worker ${p.worker} was killed. Nothing in the log is lost.`],
  }));
  // The new worker knows nothing about the old one's in-flight call: it
  // replays and resends with the same message id.
  const restart = () => set((p) => ({
    ...p, worker: p.workers + 1, workers: p.workers + 1, inflight: null,
    narration: [...p.narration, `Worker ${p.workers + 1} claimed the run after the old lease expired. It replays from the top.`],
  }));
  const approve = () => set((p) => ({ ...p, signal: true, suspended: false, narration: [...p.narration, "Ada approved in the dashboard. The signal was stored and the run became runnable again."] }));

  const next = CALLS.find((c) => !recorded(s, c.cid));
  return (
    <div className="demo">
      <div className="demo-code">
        <pre aria-label="Workflow code">
          <span className="muted">@engine.workflow(){"\n"}async def launch_post(topic):{"\n"}</span>
          {CALLS.map((c) => {
            const st = recorded(s, c.cid) ? "rec" : s.inflight === c.cid ? "fly" : next?.cid === c.cid && !s.done ? "next" : "";
            return <span key={c.cid} className={`ln ${st}`}>{"    "}{c.line}<span className="cid">  # call {c.cid}</span>{"\n"}</span>;
          })}
          <span className="muted">{"    "}return draft</span>
        </pre>
        <div className="row demo-controls">
          <button className="primary" onClick={() => set(advance)} disabled={s.worker === null || s.done || s.suspended}>Next</button>
          <button className="danger" onClick={kill} disabled={s.worker === null || s.done}>Kill worker</button>
          <button onClick={restart} disabled={s.worker !== null || s.done}>Start a new worker</button>
          <button onClick={approve} disabled={!s.suspended}>Approve</button>
          <button onClick={() => set(fresh())}>Reset</button>
        </div>
        <p className="small muted" style={{ margin: 0 }}>
          Worker: {s.worker === null ? <b className="st-failed">none running</b> : <b>#{s.worker}</b>}
          {" · "}researcher tasks: <b>{s.tasks.researcher.length}</b> · writer tasks: <b>{s.tasks.writer.length}</b>
          {s.done ? " · completed" : s.suspended ? " · suspended" : ""}
        </p>
      </div>
      <div className="demo-side">
        <table aria-label="Event log">
          <thead><tr><th className="num">seq</th><th>event</th><th>call</th><th /></tr></thead>
          <tbody>{s.log.map((r) => <tr key={r.seq}><td className="num mono">{r.seq}</td><td className="mono">{r.type}</td><td className="mono">{r.cid ?? ""}</td><td className="muted">{r.note}</td></tr>)}</tbody>
        </table>
        <ol className="narration" aria-live="polite">{s.narration.slice(-4).map((t, i) => <li key={s.narration.length - 4 + i}>{t}</li>)}</ol>
      </div>
    </div>
  );
}

"use client";
import { useEffect, useReducer, useRef } from "react";

/*
 * A small live model of one run on three workers. Kill any worker at any
 * time. It follows the engine's rules: a claim bumps the fence token, a dead
 * worker's lease has to run out before anyone else can claim, the new owner
 * replays recorded calls from the log instead of running them, a resent A2A
 * message gets the existing task back, and a plain step that was in flight
 * runs again (steps are at-least-once; use idempotency_key()). Waiting for
 * an approval holds no lease. It runs in the browser; no server involved.
 */

type Kind = "delegate" | "step" | "approval";
type Call = { name: string; kind: Kind; secs: number; agent?: string };
const CALLS: Call[] = [
  { name: "research", kind: "delegate", secs: 2.4, agent: "researcher" },
  { name: "write draft", kind: "delegate", secs: 2.6, agent: "writer" },
  { name: "render cover", kind: "step", secs: 1.8 },
  { name: "approval: publish", kind: "approval", secs: 0 },
  { name: "publish", kind: "step", secs: 1.2 },
];
const LEASE = 3; // seconds a lease lasts without a heartbeat
const POLL = 0.5; // how long an idle worker takes to notice a claimable run
const REPLAY = 0.35; // per recorded call
const AUTO_APPROVE = 7;

type Row = { seq?: number; type: string; note: string; meta?: boolean; bad?: boolean; key: number };
type W = { alive: boolean; text: string };
type Sim = {
  run: number; now: number; workers: W[]; owner: number | null; fence: number; expires: number;
  done: number[]; // recorded call indexes
  ranTimes: number[]; // how many times each call's side effect started
  tasks: Record<string, { msgs: number; readyAt: number }>; // the agent keeps working on its task whatever happens to our workers
  inflight: { call: number; until: number } | null;
  replayUntil: number; claimableAt: number; waitingSince: number | null; finishedAt: number | null;
  rows: Row[]; seq: number; key: number;
};

const fresh = (run: number, workers?: W[]): Sim => ({
  run, now: 0, owner: null, fence: 0, expires: 0, done: [], ranTimes: CALLS.map(() => 0), tasks: {},
  workers: workers?.map((w) => ({ alive: w.alive, text: w.alive ? "polling" : "dead" })) ?? [1, 2, 3].map(() => ({ alive: true, text: "polling" })),
  inflight: null, replayUntil: 0, claimableAt: 0.6, waitingSince: null, finishedAt: null,
  rows: [{ seq: 0, type: "WORKFLOW_STARTED", note: '"launch post"', key: 0 }], seq: 1, key: 1,
});

function log(s: Sim, type: string, note: string, kind: "event" | "meta" | "bad" = "event") {
  s.rows.push({ seq: kind === "event" ? s.seq++ : undefined, type, note, meta: kind !== "event", bad: kind === "bad", key: s.key++ });
  if (s.rows.length > 40) s.rows.shift();
}

function tick(s: Sim, dt: number, approve: boolean): Sim {
  s.now += dt;
  const id = `run-${s.run}`;
  if (s.finishedAt !== null) return s;

  // owner heartbeats while alive; a dead owner's lease just runs down
  if (s.owner !== null) {
    if (s.workers[s.owner].alive) s.expires = s.now + LEASE;
    else if (s.now >= s.expires) {
      log(s, "lease expired", `worker ${s.owner + 1} held fence ${s.fence}`, "meta");
      s.owner = null;
      s.inflight = null;
      s.claimableAt = s.now + POLL;
    } else return s; // dead owner: nothing moves until the lease runs out
  }

  // waiting on a person: nobody holds the run
  if (s.waitingSince !== null) {
    if (approve || s.now - s.waitingSince > AUTO_APPROVE) {
      log(s, "SIGNAL_RECEIVED", approve ? "approved by you" : "approved by lee");
      s.done.push(3);
      s.waitingSince = null;
      s.claimableAt = s.now + POLL;
    } else return s;
  }

  // claim
  if (s.owner === null) {
    const free = s.workers.findIndex((w) => w.alive);
    if (free < 0 || s.now < s.claimableAt) return s;
    s.owner = free;
    s.fence += 1;
    s.expires = s.now + LEASE;
    log(s, "claimed", `worker ${free + 1}, fence ${s.fence}`, "meta");
    if (s.done.length) {
      s.replayUntil = s.now + REPLAY * s.done.length;
      log(s, "replayed", `call${s.done.length > 1 ? "s" : ""} ${s.done.join(", ")} from the log, nothing re-run`, "meta");
    }
  }
  const me = s.owner;
  const w = s.workers[me];
  if (s.now < s.replayUntil) { w.text = `replaying ${s.done.length} call${s.done.length > 1 ? "s" : ""}`; return s; }

  // run or finish the next call
  const next = CALLS.findIndex((_, i) => !s.done.includes(i));
  if (next < 0) {
    log(s, "WORKFLOW_COMPLETED", `${id} done`);
    s.finishedAt = s.now;
    s.owner = null;
    w.text = "done";
    return s;
  }
  const c = CALLS[next];
  if (c.kind === "approval") {
    log(s, "WAIT_STARTED", "approval publish, lease released");
    s.waitingSince = s.now;
    s.owner = null;
    w.text = "polling";
    return s;
  }
  if (!s.inflight || s.inflight.call !== next) {
    s.ranTimes[next] += 1;
    let secs = c.secs;
    if (c.kind === "delegate") {
      const t = s.tasks[c.agent!];
      if (t) {
        t.msgs += 1;
        log(s, "resent", `${id}:${next} to ${c.agent}, same task returned`, "meta");
        secs = Math.max(0.3, t.readyAt - s.now);
      } else s.tasks[c.agent!] = { msgs: 1, readyAt: s.now + secs };
    } else if (s.ranTimes[next] > 1) {
      log(s, "re-run", `${c.name} was in flight, runs again`, "meta");
    }
    s.inflight = { call: next, until: s.now + secs };
  }
  w.text = `call ${next}: ${c.name}`;
  if (s.now >= s.inflight.until) {
    log(s, "STEP_COMPLETED", `call ${next}, ${c.name}`);
    s.done.push(next);
    s.inflight = null;
  }
  return s;
}

export function HeroRun() {
  const sim = useRef<Sim>(fresh(42));
  const approveReq = useRef(false);
  const [, render] = useReducer((x: number) => x + 1, 0);
  const box = useRef<HTMLDivElement>(null);
  const logBox = useRef<HTMLDivElement>(null);

  useEffect(() => {
    let visible = true;
    const io = new IntersectionObserver(([e]) => { visible = e.isIntersecting; });
    if (box.current) io.observe(box.current);
    let last = performance.now();
    const id = setInterval(() => {
      const now = performance.now();
      const dt = Math.min(0.2, (now - last) / 1000);
      last = now;
      if (!visible || document.hidden) return;
      const s = sim.current;
      if (s.finishedAt !== null && s.now - s.finishedAt > 4) sim.current = fresh(s.run + 1, s.workers);
      else tick(s, dt, approveReq.current);
      approveReq.current = false;
      render();
    }, 100);
    return () => { clearInterval(id); io.disconnect(); };
  }, []);

  useEffect(() => {
    const el = logBox.current;
    if (el) el.scrollTop = el.scrollHeight;
  });

  const s = sim.current;
  const leaseLeft = s.owner === null ? 0 : Math.max(0, Math.min(1, (s.expires - s.now) / LEASE));
  const toggle = (i: number) => {
    const w = s.workers[i];
    w.alive = !w.alive;
    w.text = w.alive ? "restarted, polling" : "killed (SIGKILL)";
    if (!w.alive) log(s, "SIGKILL", `worker ${i + 1}${s.owner === i ? `, holding fence ${s.fence}` : ""}`, "bad");
    render();
  };
  const status = s.finishedAt !== null ? "completed" : s.waitingSince !== null ? "waiting for approval" : s.owner === null ? "claimable" : "running";

  return (
    <div className="hrun" ref={box}>
      <div className="hrun-head">
        <span className="mono">run-{s.run} · launch_post</span>
        <span className={`hrun-status st-${status.split(" ")[0]}`}>{status}</span>
      </div>

      <div className="hrun-workers">
        {s.workers.map((w, i) => {
          const owns = s.owner === i;
          return (
            <div key={i} className={`hw${owns ? " owns" : ""}${w.alive ? "" : " dead"}`}>
              <div className="hw-top mono">
                <span>worker {i + 1}</span>
                <button onClick={() => toggle(i)} className={w.alive ? "kill" : "revive"}>{w.alive ? "kill" : "restart"}</button>
              </div>
              <div className="hw-text">{w.text}</div>
              <div className="hw-lease" title={owns ? `lease, fence ${s.fence}` : undefined}>
                <span style={{ transform: `scaleX(${owns ? leaseLeft : 0})` }} className={owns && !w.alive ? "drain" : undefined} />
              </div>
              <div className="hw-fence mono">{owns ? `fence ${s.fence}` : " "}</div>
            </div>
          );
        })}
      </div>

      <div className="hrun-body">
        <ol className="hrun-calls">
          {CALLS.map((c, i) => {
            const done = s.done.includes(i);
            const live = s.inflight?.call === i && s.owner !== null;
            const waiting = i === 3 && s.waitingSince !== null;
            return (
              <li key={i} className={done ? "done" : live || waiting ? "live" : undefined}>
                <span className="mono cid">{i}</span>
                <span className="cname">{c.name}</span>
                {waiting ? (
                  <button className="approve" onClick={() => { approveReq.current = true; }}>Approve</button>
                ) : (
                  <span className="mono cstate">{done ? "recorded" : live ? (s.ranTimes[i] > 1 ? `running (×${s.ranTimes[i]})` : "running") : ""}</span>
                )}
              </li>
            );
          })}
          <li className="agents mono">
            {Object.entries(s.tasks).map(([a, t]) => <span key={a}>{a}: {t.msgs} msg, 1 task</span>)}
          </li>
        </ol>
        <div className="hrun-log" ref={logBox} aria-live="off">
          {s.rows.map((r) => (
            <div key={r.key} className={`hl${r.meta ? " meta" : ""}${r.bad ? " bad" : ""}`}>
              <span className="mono seq">{r.seq ?? ""}</span>
              <span className="mono type">{r.type}</span>
              <span className="note">{r.note}</span>
            </div>
          ))}
        </div>
      </div>
      <p className="hrun-hint">Kill the worker that holds the lease. Its lease runs out, another worker claims the run with a higher fence and carries on from the log.</p>
    </div>
  );
}

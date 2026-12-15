"use client";
import { useEffect, useRef, useState } from "react";

/*
 * One run, played on a clock: worker 1 claims it, stalls mid-call, loses its
 * lease to worker 2, comes back and has its late write refused, and the run
 * waits on a person holding no worker at all. Everything shown follows the
 * engine's rules (fence bumped on every claim, A2A message id = run:call,
 * replay from the log), but it is a script, not a live server.
 *
 * The picture at time t is rebuilt from the script on every frame, so the
 * chapter buttons can jump anywhere, forwards or back.
 */

type Worker = { text: string; tone: "idle" | "run" | "bad" | "warn" | "ok" };
type Row = { seq: number | null; type: string; cid?: string; note: string; at: number; tone?: "replay" | "reject" };
type S = {
  w: [Worker, Worker];
  lease: { owner: 1 | 2; fence: number; drainFrom?: number } | null;
  rows: Row[];
  agents: { researcher: [number, number]; writer: [number, number] }; // [messages, tasks]
  clock: string | null;
  done: boolean;
};

const DRAIN = 2.5; // seconds the stalled lease takes to run out, on the reel's clock
const END = 20;

const CHAPTERS: [number, string, string][] = [
  [0, "Claim", "Worker 1 claims run-42 with SKIP LOCKED. The claim bumps the fence token to 1."],
  [2, "Work", "Each call's result goes into the events table before the workflow moves on."],
  [5.2, "Stall", "Worker 1 freezes in the middle of a call: a long GC pause, or a network partition. Its lease stops being renewed."],
  [8.2, "Takeover", "Worker 2 claims the expired run with fence 2, replays call 0 from the log and resends call 1 with the same message id. The writer agent returns the task it already has."],
  [11.6, "Stale write", "Worker 1 wakes up and tries to record call 1. Its fence is 1, the run is at 2, so the write is refused and nothing in the log changes."],
  [13.4, "Approval", "The run waits for a person. It holds no lease and no worker, for minutes or for days."],
  [16.2, "Finish", "The decision arrives. Whichever worker is free picks the run up, replays three calls and publishes."],
];

type Ev = [number, (s: S) => void];
const SCRIPT: Ev[] = [
  [0, (s) => { s.rows.push({ seq: 0, type: "WORKFLOW_STARTED", note: '"launch post"', at: 0 }); s.w[0] = { text: "polling", tone: "idle" }; s.w[1] = { text: "polling", tone: "idle" }; }],
  [0.8, (s) => { s.lease = { owner: 1, fence: 1 }; s.w[0] = { text: "claimed run-42, fence 1", tone: "run" }; }],
  [2, (s) => { s.w[0] = { text: "call 0: delegate research", tone: "run" }; s.agents.researcher = [1, 1]; }],
  [3.4, (s) => { s.rows.push({ seq: 1, type: "STEP_COMPLETED", cid: "0", note: "research notes", at: 3.4 }); }],
  [4, (s) => { s.w[0] = { text: "call 1: delegate writing", tone: "run" }; s.agents.writer = [1, 1]; }],
  [5.2, (s) => { s.w[0] = { text: "stalled, no heartbeat", tone: "warn" }; if (s.lease) s.lease.drainFrom = 5.2; }],
  [7.7, (s) => { s.lease = null; s.w[0] = { text: "stalled, lease expired", tone: "bad" }; }],
  [8.2, (s) => { s.lease = { owner: 2, fence: 2 }; s.w[1] = { text: "claimed run-42, fence 2", tone: "run" }; }],
  [8.8, (s) => { s.w[1] = { text: "replay call 0 from the log", tone: "run" }; s.rows.push({ seq: null, type: "replayed", cid: "0", note: "read, not run", at: 8.8, tone: "replay" }); }],
  [9.6, (s) => { s.w[1] = { text: "call 1: resend run-42:1", tone: "run" }; s.agents.writer = [2, 1]; }],
  [10.8, (s) => { s.rows.push({ seq: 2, type: "STEP_COMPLETED", cid: "1", note: "draft", at: 10.8 }); s.w[1] = { text: "call 2: approval publish", tone: "run" }; }],
  [11.6, (s) => { s.w[0] = { text: "awake, still thinks it owns run-42", tone: "warn" }; }],
  [12.2, (s) => { s.rows.push({ seq: null, type: "LeaseLost", cid: "1", note: "fence 1, run is at 2: refused", at: 12.2, tone: "reject" }); s.w[0] = { text: "LeaseLost, dropped the run", tone: "bad" }; }],
  [13, (s) => { s.w[0] = { text: "polling", tone: "idle" }; }],
  [13.4, (s) => { s.rows.push({ seq: 3, type: "WAIT_STARTED", cid: "2", note: 'approval "publish"', at: 13.4 }); s.lease = null; s.w[1] = { text: "released run-42", tone: "idle" }; s.clock = "waiting"; }],
  [14, (s) => { s.w[1] = { text: "polling", tone: "idle" }; }],
  [15.6, (s) => { s.rows.push({ seq: 4, type: "SIGNAL_RECEIVED", cid: "2", note: "approved by lee", at: 15.6 }); s.clock = null; }],
  [16.2, (s) => { s.lease = { owner: 1, fence: 3 }; s.w[0] = { text: "claimed run-42, fence 3", tone: "run" }; }],
  [16.8, (s) => { s.w[0] = { text: "replay calls 0, 1, 2", tone: "run" }; s.rows.push({ seq: null, type: "replayed", cid: "0-2", note: "read, not run", at: 16.8, tone: "replay" }); }],
  [17.6, (s) => { s.w[0] = { text: "call 3: step publish", tone: "run" }; }],
  [18.2, (s) => { s.rows.push({ seq: 5, type: "STEP_COMPLETED", cid: "3", note: "published", at: 18.2 }); }],
  [18.6, (s) => { s.rows.push({ seq: 6, type: "WORKFLOW_COMPLETED", note: "", at: 18.6 }); s.lease = null; s.done = true; s.w[0] = { text: "done", tone: "ok" }; }],
];

function at(t: number): S {
  const s: S = {
    w: [{ text: "starting", tone: "idle" }, { text: "starting", tone: "idle" }],
    lease: null, rows: [], agents: { researcher: [0, 0], writer: [0, 0] }, clock: null, done: false,
  };
  for (const [when, fn] of SCRIPT) if (when <= t) fn(s);
  return s;
}

const chapterAt = (t: number) => CHAPTERS.reduce((i, c, j) => (c[0] <= t ? j : i), 0);

export function RunReel() {
  const [t, setT] = useState(0);
  const [playing, setPlaying] = useState(true);
  const box = useRef<HTMLDivElement>(null);
  const visible = useRef(false);

  useEffect(() => {
    if (window.matchMedia("(prefers-reduced-motion: reduce)").matches) {
      setPlaying(false);
      setT(END - 0.01);
    }
    const io = new IntersectionObserver(([e]) => { visible.current = e.isIntersecting; }, { threshold: 0.25 });
    if (box.current) io.observe(box.current);
    return () => io.disconnect();
  }, []);

  useEffect(() => {
    if (!playing) return;
    let raf = 0;
    let last = performance.now();
    const tick = (now: number) => {
      const dt = Math.min(0.1, (now - last) / 1000);
      last = now;
      if (visible.current && !document.hidden) setT((x) => (x + dt >= END ? 0 : x + dt));
      raf = requestAnimationFrame(tick);
    };
    raf = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(raf);
  }, [playing]);

  const s = at(t);
  const ch = chapterAt(t);
  const leaseLeft = s.lease?.drainFrom !== undefined ? Math.max(0, 1 - (t - s.lease.drainFrom) / DRAIN) : s.lease ? 1 : 0;
  const days = s.clock ? Math.min(3, (t - 13.4) / 2.2 * 3) : 0;

  return (
    <div className="reel" ref={box}>
      <div className="reel-grid">
        <div className="reel-side">
          {s.w.map((w, i) => (
            <div key={i} className={`lane tone-${w.tone}${s.lease?.owner === i + 1 ? " owns" : ""}`}>
              <div className="lane-head mono"><span>worker {i + 1}</span>{s.lease?.owner === i + 1 && <span className="muted">fence {s.lease.fence}</span>}</div>
              <div className="lane-text">{w.text}</div>
              <div className="lease" aria-hidden="true"><span style={{ transform: `scaleX(${s.lease?.owner === i + 1 ? leaseLeft : 0})` }} className={leaseLeft < 1 ? "draining" : undefined} /></div>
            </div>
          ))}
          <div className="agents mono small">
            <div className="spread"><span>researcher</span><span>{s.agents.researcher[0]} msg · {s.agents.researcher[1]} task</span></div>
            <div className={`spread${s.agents.writer[0] > s.agents.writer[1] ? " dedup" : ""}`}><span>writer</span><span>{s.agents.writer[0]} msg · {s.agents.writer[1]} task</span></div>
          </div>
          <div className={`waitclock mono${s.clock ? " on" : ""}`}>{s.clock ? `no worker held · ${days < 1 ? `${Math.round(days * 24)} h` : `${days.toFixed(1)} days`}` : s.done ? "run-42 completed" : " "}</div>
        </div>
        <div className="reel-log">
          <div className="log-head mono small"><span>events, run-42</span><span className="muted">Postgres</span></div>
          <table className="mono">
            <tbody>
              {s.rows.map((r, i) => (
                <tr key={`${r.at}-${i}`} className={r.tone ?? undefined}>
                  <td className="num">{r.seq ?? ""}</td>
                  <td>{r.type}</td>
                  <td className="muted">{r.cid !== undefined ? `call ${r.cid}` : ""}</td>
                  <td className="note">{r.note}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </div>

      <p className="reel-caption" aria-live="off">{CHAPTERS[ch][2]}</p>

      <div className="reel-bar">
        <button className="reel-play" onClick={() => setPlaying(!playing)} aria-label={playing ? "Pause" : "Play"}>{playing ? "Pause" : "Play"}</button>
        <ol className="chapters">
          {CHAPTERS.map(([start, name], i) => {
            const end = CHAPTERS[i + 1]?.[0] ?? END;
            const fill = Math.min(1, Math.max(0, (t - start) / (end - start)));
            return (
              <li key={name} style={{ flexGrow: end - start }}>
                <button className={i === ch ? "on" : undefined} onClick={() => setT(start + 0.001)} aria-current={i === ch ? "step" : undefined}>
                  <span className="ch-track"><span style={{ transform: `scaleX(${fill})` }} /></span>
                  <span className="ch-name">{name}</span>
                </button>
              </li>
            );
          })}
        </ol>
      </div>
    </div>
  );
}

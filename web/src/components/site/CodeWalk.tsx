"use client";
import { useEffect, useRef, useState } from "react";

// The code section: steps through each await in the example, marks it saved
// and lights up the note that explains it. Runs only while on screen.
const LINES = [
  "@engine.workflow()",
  "async def launch_post(topic: str) -> dict:",
  '    notes = text_of(await delegate(skill="research", message=topic))',
  '    draft = text_of(await delegate(skill="writing", message=notes))',
  '    ok = await approval("publish", prompt="Publish this post?")',
  "    if ok.approved:",
  "        await step(publish, draft)",
  '    return {"published": ok.approved}',
];

const CALLS: [string, string][] = [
  ["delegate()", "asks another agent. Asked again after a crash, it returns the first answer."],
  ["approval()", "waits for a person, for minutes or days, without holding a worker."],
  ["step()", "runs your function once and saves what it returned."],
];

// [line index, note index] in the order the function runs
const ORDER: [number, number][] = [[2, 0], [3, 0], [4, 1], [6, 2]];

export function CodeWalk() {
  const ref = useRef<HTMLDivElement>(null);
  const [at, setAt] = useState(-1);
  useEffect(() => {
    const el = ref.current;
    if (!el || window.matchMedia("(prefers-reduced-motion: reduce)").matches) return;
    let timer = 0;
    const io = new IntersectionObserver(([e]) => {
      clearInterval(timer);
      if (!e.isIntersecting) return;
      timer = window.setInterval(() => setAt((a) => (a + 1) % (ORDER.length + 1)), 1700);
    }, { threshold: 0.5 });
    io.observe(el);
    return () => { io.disconnect(); clearInterval(timer); };
  }, []);

  const active = ORDER[at];
  const saved = new Set(ORDER.slice(0, at + 1).map(([l]) => l));
  return (
    <div ref={ref} className="wrap split">
      <div>
        <h2>It&apos;s just a Python function</h2>
        <pre className="code walk">
          {LINES.map((t, i) => (
            <span key={i} className={active?.[0] === i ? "wl on" : "wl"}>
              <span className="wl-mark" aria-label={saved.has(i) ? "saved" : undefined}>{saved.has(i) ? "✓" : ""}</span>
              {t}
              {"\n"}
            </span>
          ))}
        </pre>
      </div>
      <div className="calls-explained">
        <h2>Each await is saved</h2>
        {CALLS.map(([fn, text], i) => (
          <p key={fn} className={active?.[1] === i ? "on" : undefined}><code>{fn}</code> {text}</p>
        ))}
      </div>
    </div>
  );
}

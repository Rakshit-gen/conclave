"use client";
import { useEffect, useRef, useState } from "react";

// The crash diagram: a run's steps as a single thread that snaps when
// its worker dies and carries on, from the same point, on another worker.

const A = 72; // worker 1's line
const B = 156; // worker 2's line

// Plays when scrolled into view, then replays every 8s while visible.
export function HeroThread() {
  const ref = useRef<HTMLElement>(null);
  const [round, setRound] = useState(0);
  useEffect(() => {
    const el = ref.current;
    if (!el || window.matchMedia("(prefers-reduced-motion: reduce)").matches) return;
    let timer = 0;
    const io = new IntersectionObserver(([e]) => {
      clearInterval(timer);
      if (!e.isIntersecting) return;
      setRound((r) => r + 1);
      timer = window.setInterval(() => setRound((r) => r + 1), 8000);
    }, { threshold: 0.4 });
    io.observe(el);
    return () => { io.disconnect(); clearInterval(timer); };
  }, []);
  return (
    <figure ref={ref} className={round ? "hthread go" : "hthread"}>
      <svg key={round} viewBox="0 0 1000 220" role="img" aria-labelledby="hthread-cap">
        <text x="0" y={A + 4} className="lane">worker 1</text>
        <text x="0" y={B + 4} className="lane">worker 2</text>
        <line x1="96" y1={A} x2="1000" y2={A} className="rail" />
        <line x1="96" y1={B} x2="1000" y2={B} className="rail" />

        {/* worker 1: two steps saved, the third cut off */}
        <path d={`M110 ${A} H452`} className="run draw" />
        <path d={`M452 ${A} H486`} className="cut" />
        <path d={`M478 ${A - 9} l16 18 M494 ${A - 9} l-16 18`} className="x" />
        <text x="486" y={A - 18} className="note bad" textAnchor="middle">worker killed</text>

        {/* the handover */}
        <path d={`M486 ${A + 12} C 486 ${B - 20}, 520 ${B}, 560 ${B}`} className="hand" />
        <text x="572" y={B - 34} className="note">worker 2 takes over</text>
        <text x="572" y={B - 18} className="note dim">research and draft come from the log, not run again</text>

        {/* worker 2 carries on */}
        <path d={`M560 ${B} H960`} className="run draw late" />

        {[
          [180, A, "research"],
          [330, A, "draft"],
          [640, B, "cover image"],
          [790, B, "approval"],
          [930, B, "publish"],
        ].map(([x, y, label]) => (
          <g key={label as string}>
            <circle cx={x} cy={y} r={label === "approval" ? 6 : 5} className={label === "approval" ? "node wait" : "node"} />
            <text x={x} y={(y as number) + 26} className="step" textAnchor="middle">{label}</text>
          </g>
        ))}
      </svg>
      <figcaption id="hthread-cap">
        A worker dies in the middle of a run. Another one carries on from the last saved step, so nothing that finished runs twice.
      </figcaption>
    </figure>
  );
}

"use client";
import { useEffect, useRef, useState } from "react";

// "When something breaks": the rows light up one after another while on screen.
export function BreakRows({ rows }: { rows: [string, string][] }) {
  const ref = useRef<HTMLDivElement>(null);
  const [at, setAt] = useState(-1);
  useEffect(() => {
    const el = ref.current;
    if (!el || window.matchMedia("(prefers-reduced-motion: reduce)").matches) return;
    let timer = 0;
    const io = new IntersectionObserver(([e]) => {
      clearInterval(timer);
      if (!e.isIntersecting) return;
      setAt((a) => (a < 0 ? 0 : a));
      timer = window.setInterval(() => setAt((a) => (a + 1) % rows.length), 2200);
    }, { threshold: 0.4 });
    io.observe(el);
    return () => { io.disconnect(); clearInterval(timer); };
  }, [rows.length]);
  return (
    <div ref={ref} className="gtable">
      {rows.map(([when, then], i) => (
        <div key={when} className={i === at ? "grow grow-2 on" : "grow grow-2"}>
          <span className="g-when">{when}</span>
          <span className="g-then">{then}</span>
        </div>
      ))}
    </div>
  );
}

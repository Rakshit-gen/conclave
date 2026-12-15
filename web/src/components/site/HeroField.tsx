"use client";
import { useEffect, useRef } from "react";

/*
 * The hero background: a field of runs. Each row is a run, each dot a step.
 * Steps fill in left to right as they finish. Now and then a row's worker is
 * killed: its next dot flashes red, the row stalls for a moment, then carries
 * on from the same dot. Finished dots never go out.
 *
 * Every few seconds a band of light sweeps left to right, like replay reading
 * a run's history back, and lights up the finished steps it passes. Dots
 * near the pointer brighten too.
 *
 * Plain 2D canvas, capped at 30fps, paused off screen and in background tabs.
 * With reduced motion it draws one still frame.
 */
const GAP = 22; // px between dots

type Row = { done: number; speed: number; acc: number; stall: number; killed: number };
// a ring that grows from a dot: red when a worker dies, gold when another picks the row up
type Ring = { x: number; y: number; age: number; color: string };

export function HeroField() {
  const ref = useRef<HTMLCanvasElement>(null);

  useEffect(() => {
    const canvas = ref.current;
    const ctx = canvas?.getContext("2d");
    if (!canvas || !ctx) return;
    const host = canvas.parentElement!;
    const still = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    const css = getComputedStyle(host);
    const ink = css.getPropertyValue("--ink").trim() || "#ededed";
    const accent = css.getPropertyValue("--accent").trim() || "#c4a77d";
    const bad = css.getPropertyValue("--bad").trim() || "#e5826f";

    let w = 0, h = 0, cols = 0, dpr = 1;
    let rings: Ring[] = [];
    let rows: Row[] = [];
    const fresh = (done: number): Row => ({ done, speed: 1 + Math.random() * 3, acc: 0, stall: 0, killed: -1 });
    const resize = () => {
      dpr = Math.min(2, window.devicePixelRatio || 1);
      w = host.clientWidth;
      h = host.clientHeight;
      canvas.width = w * dpr;
      canvas.height = h * dpr;
      cols = Math.ceil(w / GAP) + 1;
      const n = Math.ceil(h / GAP) + 1;
      rows = Array.from({ length: n }, (_, i) => rows[i] ?? fresh(Math.floor(Math.random() * cols)));
      draw();
    };

    // fade dots near the headline so the text stays readable
    const fade = (x: number, y: number) => {
      const dx = (x - w / 2) / (w * 0.42), dy = (y - h * 0.3) / (h * 0.36);
      return Math.min(1, Math.max(0.3, Math.sqrt(dx * dx + dy * dy) - 0.1));
    };

    // replay sweep: x of the band, or -1 between sweeps
    let sweep = -1e4, wait = 1.5; // -1e4 = idle
    let pointer = { x: -1e4, y: -1e4 };
    const lift = (x: number, y: number) => {
      const sw = sweep < -1000 ? 0 : Math.max(0, 1 - Math.abs(x - sweep) / 150);
      const dx = x - pointer.x, dy = y - pointer.y;
      const pt = Math.max(0, 1 - Math.sqrt(dx * dx + dy * dy) / 160);
      return Math.max(sw, pt * 0.8);
    };

    // no dots behind text: the headline, lede, buttons, install line and each stat
    const textEls = () => host.querySelectorAll<HTMLElement>(".hero-inner h1, .hero-inner .lede, .hero-inner .hero-cta > *, .hero-inner .hero-install, .hero-inner .facts > div");
    let holes: { l: number; r: number; t: number; b: number }[] = [];
    const inHole = (x: number, y: number) => holes.some((o) => x > o.l && x < o.r && y > o.t && y < o.b);

    const draw = () => {
      const hr = host.getBoundingClientRect();
      holes = [...textEls()].map((e) => {
        const r = e.getBoundingClientRect();
        return { l: r.left - hr.left - 14, r: r.right - hr.left + 14, t: r.top - hr.top - 12, b: r.bottom - hr.top + 12 };
      });
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      ctx.clearRect(0, 0, w, h);
      // the sweep itself: a soft vertical band of warm light
      if (sweep >= -150) {
        const g = ctx.createLinearGradient(sweep - 150, 0, sweep + 150, 0);
        g.addColorStop(0, "rgba(196,167,125,0)");
        g.addColorStop(0.5, "rgba(196,167,125,0.07)");
        g.addColorStop(1, "rgba(196,167,125,0)");
        ctx.fillStyle = g;
        ctx.fillRect(sweep - 150, 0, 300, h);
      }
      rows.forEach((r, j) => {
        const y = j * GAP + GAP / 2;
        for (let i = 0; i < cols; i++) {
          const x = i * GAP + GAP / 2;
          if (inHole(x, y)) continue;
          const L = lift(x, y);
          const f = Math.min(1, fade(x, y) + L * 0.8);
          if (i === r.killed) {
            ctx.fillStyle = bad;
            ctx.globalAlpha = 0.85 * f;
            ctx.fillRect(x - 3, y - 3, 6, 6);
          } else if (i < r.done) {
            ctx.fillStyle = accent;
            const head = i === r.done - 1;
            ctx.globalAlpha = Math.min(1, (head ? 1 : 0.28 + 0.5 * Math.max(0, 1 - (r.done - 1 - i) / 10)) + L * 0.7) * f;
            const s = head ? 5 : 3 + L * 1.5;
            ctx.fillRect(x - s / 2, y - s / 2, s, s);
          } else {
            ctx.fillStyle = ink;
            ctx.globalAlpha = (0.12 + L * 0.25) * f;
            ctx.fillRect(x - 1, y - 1, 2, 2);
          }
        }
      });
      ctx.lineWidth = 1.6;
      for (const g of rings) {
        if (inHole(g.x, g.y)) continue;
        const k = g.age / 1.1;
        ctx.strokeStyle = g.color;
        ctx.globalAlpha = (1 - k) * Math.max(0.6, fade(g.x, g.y));
        ctx.beginPath();
        ctx.arc(g.x, g.y, 4 + k * 44, 0, Math.PI * 2);
        ctx.stroke();
      }
      ctx.globalAlpha = 1;
    };

    const step = (dt: number) => {
      for (const g of rings) g.age += dt;
      rings = rings.filter((g) => g.age < 1.1);
      if (sweep < -1000) {
        wait -= dt;
        if (wait <= 0) sweep = -150;
      } else {
        sweep += dt * w / 2.2;
        if (sweep > w + 150) { sweep = -1e4; wait = 4 + Math.random() * 3; }
      }
      for (let j = 0; j < rows.length; j++) {
        const r = rows[j];
        if (r.stall > 0) {
          r.stall -= dt;
          if (r.stall <= 0) {
            rings.push({ x: r.killed * GAP + GAP / 2, y: j * GAP + GAP / 2, age: 0, color: accent });
            r.killed = -1;
          }
          continue;
        }
        if (Math.random() < dt * 0.045) {
          r.killed = r.done;
          r.stall = 1.2 + Math.random() * 1.5;
          rings.push({ x: r.done * GAP + GAP / 2, y: j * GAP + GAP / 2, age: 0, color: bad });
          continue;
        }
        r.acc += dt * r.speed;
        while (r.acc >= 1) {
          r.acc -= 1;
          r.done++;
        }
        if (r.done > cols + 6) rows[j] = fresh(0);
      }
    };

    resize();
    const ro = new ResizeObserver(resize);
    ro.observe(host);
    if (still) return () => ro.disconnect();

    const move = (e: PointerEvent) => { const r = host.getBoundingClientRect(); pointer = { x: e.clientX - r.left, y: e.clientY - r.top }; };
    const leave = () => { pointer = { x: -1e4, y: -1e4 }; };
    host.addEventListener("pointermove", move);
    host.addEventListener("pointerleave", leave);
    let visible = true;
    const io = new IntersectionObserver(([e]) => (visible = e.isIntersecting));
    io.observe(canvas);
    let raf = 0, last = performance.now(), acc = 0;
    const loop = (now: number) => {
      raf = requestAnimationFrame(loop);
      const dt = Math.min(0.1, (now - last) / 1000);
      last = now;
      if (!visible || document.hidden) return;
      acc += dt;
      if (acc < 1 / 30) return;
      step(acc);
      acc = 0;
      draw();
    };
    raf = requestAnimationFrame(loop);
    return () => {
      cancelAnimationFrame(raf);
      ro.disconnect();
      io.disconnect();
      host.removeEventListener("pointermove", move);
      host.removeEventListener("pointerleave", leave);
    };
  }, []);

  return <canvas ref={ref} className="hero-field" aria-hidden="true" />;
}

"use client";
import { useEffect, useRef } from "react";

/*
 * Plain 2D canvas, no WebGL. Agent threads fan in from the left and merge
 * into one line, the run's event log. Dots travel along the threads; when
 * one reaches the merge point it becomes a tick on the log, and the log
 * scrolls right. Clicking "crashes" the workers: threads scatter and the
 * dots in flight are lost, but the ticks already on the log stay, which is
 * the whole idea of the product.
 *
 * Capped at 30fps, paused off screen and in background tabs. With reduced
 * motion it draws one still frame.
 */
const THREADS = 84;
const SEGMENTS = 70;

type Pulse = { thread: number; p: number; speed: number };

export function HeroThreads() {
  const ref = useRef<HTMLCanvasElement>(null);

  useEffect(() => {
    const canvas = ref.current;
    const ctx = canvas?.getContext("2d");
    if (!canvas || !ctx) return;
    const host = canvas.parentElement!;
    const still = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    const css = getComputedStyle(host);
    const ink = css.getPropertyValue("--ink").trim() || "#16140f";
    const accent = css.getPropertyValue("--accent").trim() || "#e8611a";

    let w = 0, h = 0, dpr = 1;
    const resize = () => {
      dpr = Math.min(2, window.devicePixelRatio || 1);
      w = host.clientWidth;
      h = host.clientHeight;
      canvas.width = w * dpr;
      canvas.height = h * dpr;
    };
    resize();
    const ro = new ResizeObserver(resize);
    ro.observe(host);

    const seeds = Array.from({ length: THREADS }, (_, i) => ({
      spread: (i / (THREADS - 1)) * 2 - 1,
      phase: i * 0.61,
      amp: 0.5 + ((i * 37) % 11) / 11,
    }));
    const pulses: Pulse[] = [];
    let ticks: number[] = []; // x offsets past the merge point
    let pointer = { x: -1e4, y: -1e4 };
    let crashAt = -100;
    let t = 0;

    // threads end at the crash diagram's left edge. The diagram re-mounts its
    // svg on every replay, so look it up each frame, and keep the last good
    // point if it is briefly missing or has no size, so the threads never vanish.
    let lastMerge: { x: number; y: number; panel: boolean } | null = null;
    const merge = () => {
      const target = host.querySelector<HTMLElement>(".hthread svg");
      const r = target?.getBoundingClientRect();
      if (r && r.width > 0 && r.height > 0) {
        const hr = host.getBoundingClientRect();
        lastMerge = { x: r.left - hr.left + 1, y: r.top - hr.top + r.height * 0.5, panel: true };
      }
      return lastMerge ?? { x: w * 0.8, y: h * 0.3, panel: false };
    };

    // y of thread i at x, at time t
    const yAt = (i: number, x: number, m: { x: number; y: number; panel: boolean }, shake: number) => {
      const s = seeds[i];
      const k = Math.min(1, Math.max(0, x / m.x));
      const pull = k * k * (3 - 2 * k); // smoothstep: 0 at the left edge, 1 at the merge
      const twist = Math.sin(t * 0.18 + s.spread * 2.2);
      const fan = s.spread * h * (0.62 + 0.18 * twist);
      const wave = Math.sin(x * 0.006 + t * 0.5 + s.phase) * 38 * s.amp;
      let y = m.y + (fan + wave) * (1 - pull);
      y += Math.sin(i * 12.9898 + x * 0.05 + t * 9) * shake * 60 * (1 - pull * 0.6);
      const dx = x - pointer.x, dy = y - pointer.y;
      const d2 = dx * dx + dy * dy;
      if (d2 < 140 * 140) y += (dy >= 0 ? 1 : -1) * (1 - Math.sqrt(d2) / 140) * 34 * (1 - pull);
      return y;
    };

    const draw = () => {
      const m = merge();
      const shake = Math.max(0, Math.exp(-(t - crashAt) * 2.2));
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      ctx.clearRect(0, 0, w, h);

      ctx.lineWidth = 0.7;
      ctx.strokeStyle = ink;
      ctx.globalAlpha = 0.11;
      for (let i = 0; i < THREADS; i++) {
        ctx.beginPath();
        for (let j = 0; j <= SEGMENTS; j++) {
          const x = (j / SEGMENTS) * m.x;
          const y = yAt(i, x, m, shake);
          if (j) ctx.lineTo(x, y); else ctx.moveTo(x, y);
        }
        ctx.stroke();
      }

      // the log (only when there's no panel to flow into)
      if (!m.panel) {
      ctx.globalAlpha = 0.85;
      ctx.lineWidth = 1.4;
      ctx.beginPath();
      ctx.moveTo(m.x, m.y);
      ctx.lineTo(w, m.y);
      ctx.stroke();
      ctx.lineWidth = 1.4;
      for (const off of ticks) {
        const x = m.x + off;
        ctx.globalAlpha = Math.min(0.85, off / 40);
        ctx.beginPath();
        ctx.moveTo(x, m.y - 6);
        ctx.lineTo(x, m.y + 6);
        ctx.stroke();
      }
      }

      // in-flight work
      ctx.globalAlpha = 1;
      ctx.fillStyle = accent;
      for (const p of pulses) {
        const x = p.p * m.x;
        ctx.beginPath();
        ctx.arc(x, yAt(p.thread, x, m, shake), 2.2, 0, Math.PI * 2);
        ctx.fill();
      }
      if (!m.panel) {
        ctx.beginPath();
        ctx.arc(m.x, m.y, 3.5, 0, Math.PI * 2);
        ctx.fill();
      }
    };

    const step = (dt: number) => {
      t += dt;
      if (pulses.length < 26 && Math.random() < dt * 9) {
        pulses.push({ thread: Math.floor(Math.random() * THREADS), p: 0, speed: 0.09 + Math.random() * 0.08 });
      }
      for (let k = pulses.length - 1; k >= 0; k--) {
        pulses[k].p += pulses[k].speed * dt;
        if (pulses[k].p >= 1) {
          pulses.splice(k, 1);
          ticks.push(0);
        }
      }
      ticks = ticks.map((x) => x + 26 * dt).filter((x) => x < w);
    };

    if (still) {
      t = 4;
      for (let x = 30; x < w; x += 22) ticks.push(x);
      draw();
      return () => ro.disconnect();
    }

    let raf = 0, last = performance.now(), acc = 0, visible = true;
    const io = new IntersectionObserver(([e]) => { visible = e.isIntersecting; });
    io.observe(host);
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

    const move = (e: PointerEvent) => { const r = canvas.getBoundingClientRect(); pointer = { x: e.clientX - r.left, y: e.clientY - r.top }; };
    const leave = () => { pointer = { x: -1e4, y: -1e4 }; };
    const crash = (e: MouseEvent) => {
      if ((e.target as HTMLElement).closest("a, button, code, .hthread")) return;
      crashAt = t;
      pulses.length = 0;
    };
    host.addEventListener("pointermove", move);
    host.addEventListener("pointerleave", leave);
    host.addEventListener("click", crash);
    return () => {
      cancelAnimationFrame(raf);
      io.disconnect();
      ro.disconnect();
      host.removeEventListener("pointermove", move);
      host.removeEventListener("pointerleave", leave);
      host.removeEventListener("click", crash);
    };
  }, []);

  return <canvas ref={ref} className="hero-canvas" aria-hidden="true" />;
}

"use client";
import { useEffect, useRef } from "react";
import { HERO_FRAG } from "./heroFrag";

/*
 * Many agent threads converging into one durable line, with pulses (events)
 * travelling along them toward the log. Pointer bends the threads; a click
 * sends a "crash" ripple that the threads recover from.
 *
 * Kept light on purpose: half-resolution render, 30fps cap, paused when off
 * screen or in a background tab. With reduced motion it stops drifting but
 * still follows the pointer.
 */
const VERT = `attribute vec2 p; void main(){ gl_Position = vec4(p, 0.0, 1.0); }`;


export function HeroShader() {
  const ref = useRef<HTMLCanvasElement>(null);

  useEffect(() => {
    const canvas = ref.current;
    const host = canvas?.parentElement;
    const gl = canvas?.getContext("webgl", { antialias: false, premultipliedAlpha: false, powerPreference: "low-power" });
    if (!canvas || !host) return;
    if (!gl || gl.isContextLost()) {
      canvas.style.display = "none";
      return;
    }

    const compile = (type: number, src: string) => {
      const s = gl.createShader(type)!;
      gl.shaderSource(s, src);
      gl.compileShader(s);
      if (!gl.getShaderParameter(s, gl.COMPILE_STATUS)) console.warn(gl.getShaderInfoLog(s));
      return s;
    };
    const prog = gl.createProgram()!;
    gl.attachShader(prog, compile(gl.VERTEX_SHADER, VERT));
    gl.attachShader(prog, compile(gl.FRAGMENT_SHADER, HERO_FRAG));
    gl.linkProgram(prog);
    if (!gl.getProgramParameter(prog, gl.LINK_STATUS)) {
      canvas.style.display = "none";
      return;
    }
    gl.useProgram(prog);
    const buf = gl.createBuffer();
    gl.bindBuffer(gl.ARRAY_BUFFER, buf);
    gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 1, -1, -1, 1, 1, 1]), gl.STATIC_DRAW);
    const loc = gl.getAttribLocation(prog, "p");
    gl.enableVertexAttribArray(loc);
    gl.vertexAttribPointer(loc, 2, gl.FLOAT, false, 0, 0);
    const u = (n: string) => gl.getUniformLocation(prog, n);
    const uRes = u("res"), uT = u("t"), uMouse = u("mouse"), uHover = u("hover"), uCrash = u("crash");

    const reduced = window.matchMedia("(prefers-reduced-motion: reduce)");
    const mouse = { x: -1, y: -1, tx: -1, ty: -1 };
    let hover = 0, hoverTarget = 0, crashAt = -1, crash = { x: 0, y: 0 };
    let t = 3, last = 0, frame = 0, visible = true;
    const SCALE = 0.5; // render at half resolution; the shader is soft anyway

    function resize() {
      const r = canvas!.getBoundingClientRect();
      canvas!.width = Math.max(1, Math.round(r.width * SCALE));
      canvas!.height = Math.max(1, Math.round(r.height * SCALE));
      gl!.viewport(0, 0, canvas!.width, canvas!.height);
      draw();
    }
    function draw() {
      gl!.uniform2f(uRes, canvas!.width, canvas!.height);
      gl!.uniform1f(uT, t);
      gl!.uniform2f(uMouse, mouse.x, mouse.y);
      gl!.uniform1f(uHover, hover);
      gl!.uniform3f(uCrash, crash.x, crash.y, crashAt < 0 ? -1 : t - crashAt);
      gl!.drawArrays(gl!.TRIANGLE_STRIP, 0, 4);
    }
    function loop(now: number) {
      if (!visible || document.hidden) return;
      if (now - last > 33) {
        const dt = Math.min((now - (last || now)) / 1000, 0.1);
        last = now;
        // With reduced motion the scene doesn't drift, but it still follows the
        // pointer and plays the crash ripple.
        t += reduced.matches ? (crashAt >= 0 ? dt : 0) : dt;
        hover += (hoverTarget - hover) * 0.08;
        mouse.x += (mouse.tx - mouse.x) * 0.15;
        mouse.y += (mouse.ty - mouse.y) * 0.15;
        if (crashAt >= 0 && t - crashAt > 3) crashAt = -1;
        draw();
      }
      frame = requestAnimationFrame(loop);
    }
    function sync() {
      cancelAnimationFrame(frame);
      last = 0;
      if (visible && !document.hidden) frame = requestAnimationFrame(loop);
      else draw();
    }
    function pos(e: PointerEvent) {
      const r = canvas!.getBoundingClientRect();
      return { x: (e.clientX - r.left) / r.width, y: 1 - (e.clientY - r.top) / r.height };
    }
    function onMove(e: PointerEvent) {
      const p = pos(e);
      if (hoverTarget === 0) { mouse.x = p.x; mouse.y = p.y; }
      mouse.tx = p.x; mouse.ty = p.y; hoverTarget = 1;
    }
    function onLeave() { hoverTarget = 0; }
    function onDown(e: PointerEvent) {
      if ((e.target as Element).closest("a, button, input, code")) return;
      crash = pos(e);
      crashAt = t;
    }

    // If the GPU drops the context, hide the canvas; the hero's own dark
    // background stays, so the text is never left on a blank box.
    function onLost(e: Event) {
      e.preventDefault();
      cancelAnimationFrame(frame);
      canvas!.style.display = "none";
    }
    canvas.addEventListener("webglcontextlost", onLost);
    canvas.style.display = "";

    const ro = new ResizeObserver(resize);
    ro.observe(canvas);
    const io = new IntersectionObserver(([en]) => { visible = en.isIntersecting; sync(); });
    io.observe(canvas);
    host.addEventListener("pointermove", onMove, { passive: true });
    host.addEventListener("pointerleave", onLeave);
    host.addEventListener("pointerdown", onDown, { passive: true });
    reduced.addEventListener("change", sync);
    document.addEventListener("visibilitychange", sync);
    resize();
    sync();
    return () => {
      cancelAnimationFrame(frame);
      ro.disconnect();
      io.disconnect();
      host.removeEventListener("pointermove", onMove);
      host.removeEventListener("pointerleave", onLeave);
      host.removeEventListener("pointerdown", onDown);
      reduced.removeEventListener("change", sync);
      document.removeEventListener("visibilitychange", sync);
      canvas.removeEventListener("webglcontextlost", onLost);
      gl.deleteProgram(prog);
      gl.deleteBuffer(buf);
    };
  }, []);

  return <canvas ref={ref} className="hero-canvas" aria-hidden="true" />;
}

import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { ImageResponse } from "next/og";
import { RAVEN_PATH } from "@/components/Logo";

// The link preview: the hero's threads merging into the log line, drawn as
// SVG at one fixed moment, with the headline in the site's serif.
export const size = { width: 1200, height: 630 };

const W = 1200, H = 630, MX = 850, MY = 232, THREADS = 64;

function threads() {
  const paths: string[] = [];
  for (let i = 0; i < THREADS; i++) {
    const spread = (i / (THREADS - 1)) * 2 - 1;
    const amp = 0.5 + ((i * 37) % 11) / 11;
    const pts: string[] = [];
    for (let j = 0; j <= 48; j++) {
      const x = (j / 48) * MX;
      const k = x / MX;
      const pull = k * k * (3 - 2 * k);
      const fan = spread * H * (0.7 + 0.18 * Math.sin(0.7 + spread * 2.2));
      const wave = Math.sin(x * 0.007 + i * 0.61 + 2) * 30 * amp;
      pts.push(`${x.toFixed(1)},${(MY + (fan + wave) * (1 - pull)).toFixed(1)}`);
    }
    paths.push(`M${pts.join(" L")}`);
  }
  return paths;
}

export async function card() {
  const dir = join(process.cwd(), "src/og-fonts");
  const [serif, mono, sans] = await Promise.all(
    ["newsreader-500.woff", "mono-500.woff", "sans-400.woff"].map((f) => readFile(join(dir, f))),
  );
  const ticks = Array.from({ length: 11 }, (_, i) => MX + 50 + i * 27);
  // pulses: [thread, position along x]
  const dots: [number, number][] = [[9, 0.34], [21, 0.52], [33, 0.21], [41, 0.68], [52, 0.43], [27, 0.8], [58, 0.15]];
  const P = threads();
  const yOf = (i: number, f: number) => {
    const m = P[i].split(" L")[Math.round(f * 48)].replace("M", "").split(",");
    return [Number(m[0]), Number(m[1])];
  };

  return new ImageResponse(
    (
      <div style={{ width: W, height: H, display: "flex", position: "relative", background: "#09090b", color: "#EDEDED" }}>
        <svg width={W} height={H} viewBox={`0 0 ${W} ${H}`} style={{ position: "absolute", left: 0, top: 0 }}>
          {P.map((d, i) => <path key={i} d={d} stroke="#EDEDED" strokeOpacity={0.16} strokeWidth={1} fill="none" />)}
          <line x1={MX} y1={MY} x2={W} y2={MY} stroke="#EDEDED" strokeWidth={2} />
          {ticks.map((x) => <line key={x} x1={x} y1={MY - 9} x2={x} y2={MY + 9} stroke="#EDEDED" strokeWidth={2} />)}
          {dots.map(([i, f]) => { const [x, y] = yOf(i, f); return (x < 660 && y > 200) || (x < 300 && y < 120) ? null : <circle key={i} cx={x} cy={y} r={4} fill="#c4a77d" />; })}
          
        </svg>
        <div style={{ position: "absolute", left: 72, top: 60, display: "flex", alignItems: "center", gap: 14, fontFamily: "Sans", fontSize: 30 }}>
          Conclave
        </div>
        <svg width={261} height={243} viewBox="3 5 29 27" style={{ position: "absolute", left: MX - 221, top: MY - 97 }}>
          <path d={RAVEN_PATH} fill="#EDEDED" />
          <circle cx={18.2} cy={11} r={1.5} fill="#09090b" /><circle cx={18.5} cy={10.9} r={0.75} fill="#EDEDED" />
          <circle cx={27.6} cy={15.8} r={2.5} fill="#c4a77d" />
        </svg>
        <div style={{ position: "absolute", left: MX + 40, top: MY + 22, fontFamily: "Mono", fontSize: 18, color: "#6f6f79", display: "flex" }}>
          events, one row per call
        </div>
        <div style={{ position: "absolute", left: 72, bottom: 64, display: "flex", flexDirection: "column" }}>
          <div style={{ fontFamily: "Serif", fontSize: 92, lineHeight: 0.98, letterSpacing: -2.5, width: 760, display: "flex", flexWrap: "wrap" }}>
            Durable agent workflows on Postgres
          </div>
          <div style={{ fontFamily: "Mono", fontSize: 22, color: "#a4a4ac", marginTop: 28, display: "flex" }}>
            crash-safe runs · A2A agents · human approvals
          </div>
        </div>
      </div>
    ),
    {
      ...size,
      fonts: [
        { name: "Serif", data: serif, weight: 500 },
        { name: "Mono", data: mono, weight: 500 },
        { name: "Sans", data: sans, weight: 400 },
      ],
    },
  );
}

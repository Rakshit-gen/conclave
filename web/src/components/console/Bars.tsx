// Stacked bars per time bucket. Hand-drawn SVG: one chart doesn't justify a
// charting library.
type Point = { t: number; completed: number; failed: number; canceled: number };
const SERIES = [
  { key: "completed", label: "Completed", color: "var(--ok)" },
  { key: "failed", label: "Failed", color: "var(--bad)" },
  { key: "canceled", label: "Canceled", color: "var(--idle)" },
] as const;

export function Bars({ data, bucket }: { data: Point[]; bucket: number }) {
  const W = 640, H = 150, pad = 22;
  const max = Math.max(1, ...data.map((d) => d.completed + d.failed + d.canceled));
  const bw = (W - pad) / Math.max(1, data.length);
  const fmt = (t: number) => new Date(t * 1000).toLocaleTimeString(undefined, bucket >= 3600 ? { month: "short", day: "numeric" } : { hour: "2-digit", minute: "2-digit" });
  const total = data.reduce((s, d) => s + d.completed + d.failed + d.canceled, 0);
  return (
    <figure style={{ margin: 0 }}>
      <svg viewBox={`0 0 ${W} ${H + 18}`} width="100%" role="img" aria-label={`Finished runs per ${Math.round(bucket / 60)} minutes, ${total} in total`}>
        <line x1={pad} x2={W} y1={H} y2={H} stroke="var(--rule)" />
        <text x={pad - 4} y={10} fontSize="10" textAnchor="end" fill="var(--ink-3)">{max}</text>
        <text x={pad - 4} y={H} fontSize="10" textAnchor="end" fill="var(--ink-3)">0</text>
        {data.map((d, i) => {
          let y = H;
          return (
            <g key={d.t}>
              <title>{`${fmt(d.t)}: ${d.completed} completed, ${d.failed} failed, ${d.canceled} canceled`}</title>
              <rect x={pad + i * bw} y={0} width={bw} height={H} fill="transparent" />
              {SERIES.map((s) => {
                const h = (d[s.key] / max) * (H - 4);
                y -= h;
                return h > 0 ? <rect key={s.key} x={pad + i * bw + 0.5} y={y} width={Math.max(1, bw - 1.5)} height={h} fill={s.color} /> : null;
              })}
            </g>
          );
        })}
        {data.length > 0 && (
          <>
            <text x={pad} y={H + 14} fontSize="10" fill="var(--ink-3)">{fmt(data[0].t)}</text>
            <text x={W} y={H + 14} fontSize="10" textAnchor="end" fill="var(--ink-3)">now</text>
          </>
        )}
      </svg>
      <figcaption className="row small muted" style={{ gap: 14 }}>
        {SERIES.map((s) => (
          <span key={s.key}><span style={{ display: "inline-block", width: 9, height: 9, background: s.color, marginRight: 5 }} />{s.label}</span>
        ))}
      </figcaption>
    </figure>
  );
}

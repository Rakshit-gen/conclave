export function ago(ts: number | null | undefined, now = Date.now() / 1000): string {
  if (ts == null) return "never";
  const s = Math.round(now - ts);
  if (s < -1) return `in ${dur(-s)}`;
  if (s < 5) return "just now";
  return `${dur(s)} ago`;
}

export function dur(seconds: number | null | undefined): string {
  if (seconds == null) return "n/a";
  const s = Math.abs(seconds);
  if (s < 1) return `${Math.round(s * 1000)}ms`;
  if (s < 60) return `${s < 10 ? s.toFixed(1) : Math.round(s)}s`;
  if (s < 3600) return `${Math.floor(s / 60)}m ${Math.round(s % 60)}s`;
  if (s < 86400) return `${Math.floor(s / 3600)}h ${Math.round((s % 3600) / 60)}m`;
  return `${Math.floor(s / 86400)}d ${Math.round((s % 86400) / 3600)}h`;
}

export function stamp(ts: number | null | undefined): string {
  if (ts == null) return "";
  return new Date(ts * 1000).toLocaleString(undefined, {
    month: "short", day: "numeric", hour: "2-digit", minute: "2-digit", second: "2-digit",
  });
}

export function json(v: unknown, max = 4000): string {
  const s = JSON.stringify(v, null, 2) ?? "null";
  return s.length > max ? `${s.slice(0, max)}\n… (${s.length - max} more characters)` : s;
}

export const n = (x: number) => x.toLocaleString("en-US");
export const taskState = (s: string) => s.replace(/^TASK_STATE_/, "").toLowerCase().replace(/_/g, "-");

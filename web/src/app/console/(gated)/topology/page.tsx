"use client";
import Link from "next/link";
import { useMemo, useState } from "react";
import { usePoll } from "@/lib/client";
import { n, taskState } from "@/lib/format";
import type { Agent, Edge } from "@/lib/types";

const WINDOWS = [{ s: 3600, l: "1 hour" }, { s: 86400, l: "24 hours" }, { s: 7 * 86400, l: "7 days" }, { s: 30 * 86400, l: "30 days" }];
const BAD = new Set(["failed", "canceled", "rejected", "timed_out"]);

type Node = { id: string; label: string; kind: "workflow" | "agent"; col: number; row: number };

// Columns by how deep a workflow sits in the child-workflow tree; agents in
// the last column. Plain layered layout, good for the tens of nodes a
// namespace has, not for thousands.
function layout(edges: Edge[], names: Map<string, string>) {
  const wf = new Set<string>(), agents = new Set<string>();
  for (const e of edges) { wf.add(e.source); (e.kind === "starts" ? wf : agents).add(e.target); }
  const depth = new Map<string, number>([...wf].map((w) => [w, 0]));
  for (let i = 0; i < wf.size; i++)
    for (const e of edges) if (e.kind === "starts" && e.source !== e.target) depth.set(e.target, Math.max(depth.get(e.target)!, Math.min(depth.get(e.source)! + 1, wf.size)));
  const last = Math.max(0, ...depth.values()) + 1;
  const cols = new Map<number, string[]>();
  for (const [w, d] of depth) cols.set(d, [...(cols.get(d) ?? []), w]);
  cols.set(last, [...agents]);
  const nodes = new Map<string, Node>();
  for (const [c, ids] of cols) ids.sort().forEach((id, r) => nodes.set(`${c === last ? "a" : "w"}:${id}`, {
    id, kind: c === last ? "agent" : "workflow", col: c, row: r, label: c === last ? names.get(id) ?? id.replace(/^https?:\/\//, "") : id,
  }));
  return { nodes: [...nodes.values()], cols: last + 1, rows: Math.max(1, ...[...cols.values()].map((v) => v.length)) };
}

export default function TopologyPage() {
  const [window, setWindow] = useState(86400);
  const { data, error } = usePoll<{ edges: Edge[] }>(`/v1/topology?window=${window}`, 15000);
  const agents = usePoll<{ items: Agent[] }>("/v1/agents", 0);
  const names = useMemo(() => new Map((agents.data?.items ?? []).map((a) => [a.url, a.name])), [agents.data]);
  const edges = data?.edges ?? [];
  const g = useMemo(() => layout(edges, names), [edges, names]);

  const CW = 230, RH = 64, NW = 170, NH = 34;
  const W = g.cols * CW, H = g.rows * RH + 10;
  const pos = (kind: string, id: string) => {
    const node = g.nodes.find((x) => x.id === id && (kind === "agent" ? x.kind === "agent" : x.kind === "workflow"))!;
    return { x: node.col * CW + 10, y: node.row * RH + 10 };
  };
  const maxTotal = Math.max(1, ...edges.map((e) => e.total));

  return (
    <>
      <div className="page-head">
        <h1>Topology</h1>
        <select aria-label="Window" value={window} onChange={(e) => setWindow(+e.target.value)}>
          {WINDOWS.map((w) => <option key={w.s} value={w.s}>Last {w.l}</option>)}
        </select>
      </div>
      <p className="small muted">Which workflows start which child workflows, and which agents they delegate to, from the runs and A2A calls recorded in this window. Edge width follows call volume; red edges had failures.</p>
      {error && <p className="error">{error}</p>}
      {data && edges.length === 0 && <div className="panel empty">No child workflows or delegations in this window.</div>}
      {edges.length > 0 && (
        <div className="panel" style={{ overflowX: "auto", padding: 10, marginBottom: 16 }}>
          <svg width={W} height={H} role="img" aria-label="Workflow and agent graph; the table below lists the same edges">
            {edges.map((e) => {
              const a = pos("workflow", e.source), b = pos(e.kind === "starts" ? "workflow" : "agent", e.target);
              const x1 = a.x + NW, y1 = a.y + NH / 2, x2 = b.x, y2 = b.y + NH / 2;
              const failed = Object.entries(e.outcomes).some(([k, v]) => BAD.has(taskState(k)) && v > 0);
              const mx = (x1 + x2) / 2;
              return (
                <path key={`${e.kind}${e.source}${e.target}`} d={x2 > x1 ? `M${x1},${y1} C${mx},${y1} ${mx},${y2} ${x2},${y2}` : `M${x1},${y1} C${x1 + 60},${y1 - 50} ${x2 - 60},${y2 - 50} ${x2},${y2}`}
                  fill="none" stroke={failed ? "var(--bad)" : "var(--ink-3)"} strokeWidth={1 + 4 * Math.log1p(e.total) / Math.log1p(maxTotal)} strokeDasharray={e.kind === "starts" ? "5 3" : undefined} opacity={0.8}>
                  <title>{`${e.source} ${e.kind === "starts" ? "started" : "delegated to"} ${e.target}: ${Object.entries(e.outcomes).map(([k, v]) => `${v} ${taskState(k)}`).join(", ")}`}</title>
                </path>
              );
            })}
            {g.nodes.map((nd) => {
              const x = nd.col * CW + 10, y = nd.row * RH + 10;
              return (
                <g key={`${nd.kind}${nd.id}`}>
                  <rect x={x} y={y} width={NW} height={NH} rx={3} fill="var(--sheet)" stroke={nd.kind === "agent" ? "var(--accent)" : "var(--ink-2)"} />
                  <text x={x + 10} y={y + 21} fontSize="12" fill="var(--ink)" fontFamily={nd.kind === "workflow" ? "var(--mono)" : undefined}>
                    {nd.label.length > 22 ? `${nd.label.slice(0, 21)}…` : nd.label}
                    <title>{nd.id}</title>
                  </text>
                </g>
              );
            })}
          </svg>
          <p className="small muted" style={{ margin: "6px 0 0" }}>Dashed: starts a child workflow. Solid: delegates over A2A. Blue boxes are agents.</p>
        </div>
      )}
      {edges.length > 0 && (
        <div className="table-wrap">
          <table>
            <thead><tr><th>From workflow</th><th>Relation</th><th>To</th><th className="num">Total</th><th>Outcomes</th></tr></thead>
            <tbody>{edges.sort((a, b) => b.total - a.total).map((e) => (
              <tr key={`${e.kind}${e.source}${e.target}`}>
                <td className="mono small"><Link href={`/console/runs?name=${encodeURIComponent(e.source)}`}>{e.source}</Link></td>
                <td className="small">{e.kind === "starts" ? "starts child" : "delegates to"}</td>
                <td className="small">{e.kind === "starts" ? <Link className="mono" href={`/console/runs?name=${encodeURIComponent(e.target)}`}>{e.target}</Link> : names.get(e.target) ?? e.target}</td>
                <td className="num">{n(e.total)}</td>
                <td className="small">{Object.entries(e.outcomes).map(([k, v]) => <span key={k} className={`st-${taskState(k)}`} style={{ marginRight: 10 }}>{v} {taskState(k)}</span>)}</td>
              </tr>))}
            </tbody>
          </table>
        </div>
      )}
    </>
  );
}

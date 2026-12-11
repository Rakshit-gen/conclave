"use client";
import { usePoll } from "@/lib/client";
import { ago, dur, n } from "@/lib/format";
import type { WorkerRow } from "@/lib/types";

export default function WorkersPage() {
  const { data, error, updatedAt } = usePoll<{ items: WorkerRow[]; queues: Record<string, number> }>("/v1/workers", 3000);
  const live = data?.items.filter((w) => w.healthy) ?? [];
  const backlog = Object.values(data?.queues ?? {}).reduce((a, b) => a + b, 0);
  const cap = live.reduce((a, w) => a + w.concurrency, 0);
  const busy = live.reduce((a, w) => a + w.active, 0);
  return (
    <>
      <div className="page-head">
        <h1>Workers</h1>
        <span className="live">{updatedAt ? `updated ${ago(updatedAt / 1000)}` : ""}</span>
      </div>
      <p className="small muted">Every worker heartbeats each lease/3 seconds (10s by default). One that hasn&apos;t for a minute is shown as stale; its runs go back to the queue when their leases expire.</p>
      {error && <p className="error">{error}</p>}
      <dl className="figs">
        <div><dt>live workers</dt><dd>{live.length}</dd></div>
        <div><dt>slots busy</dt><dd>{busy} / {cap}</dd></div>
        <div><dt>backlog</dt><dd>{n(backlog)}</dd></div>
      </dl>
      <div className="table-wrap" style={{ marginBottom: 20 }}>
        <table>
          <thead><tr><th>Worker</th><th>Host</th><th className="num">PID</th><th>State</th><th className="num">In flight</th><th>Workflows</th><th>Up</th><th>Heartbeat</th></tr></thead>
          <tbody>{data?.items.map((w) => (
            <tr key={w.id}>
              <td className="mono small">{w.id}</td><td className="small">{w.hostname}</td><td className="num small">{w.pid}</td>
              <td>{w.healthy ? <span className="st st-completed">live</span> : <span className="st st-failed">stale</span>}</td>
              <td className="num">{w.active} / {w.concurrency}</td>
              <td className="wide small">{w.workflows.join(", ")}</td>
              <td className="small">{dur(Date.now() / 1000 - w.started_at)}</td>
              <td className="small muted">{ago(w.heartbeat_at)}</td>
            </tr>))}
          </tbody>
        </table>
        {data?.items.length === 0 && <div className="empty">No worker has run in the last hour. Start one with <code>conclave worker yourmodule:engine</code>.</div>}
      </div>
      <h2>Backlog by workflow</h2>
      <div className="table-wrap">
        <table>
          <thead><tr><th>Workflow</th><th className="num">Runnable, unclaimed</th></tr></thead>
          <tbody>{Object.entries(data?.queues ?? {}).sort((a, b) => b[1] - a[1]).map(([k, v]) => <tr key={k}><td className="mono small">{k}</td><td className="num">{n(v)}</td></tr>)}</tbody>
        </table>
        {backlog === 0 && data && <div className="empty">Empty: workers are keeping up.</div>}
      </div>
    </>
  );
}

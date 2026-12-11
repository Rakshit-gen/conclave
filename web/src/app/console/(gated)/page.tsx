"use client";
import Link from "next/link";
import { useState } from "react";
import { Bars } from "@/components/console/Bars";
import { usePoll } from "@/lib/client";
import { ago, dur, n } from "@/lib/format";
import type { Agent, Overview, Status } from "@/lib/types";

const WINDOWS = [{ s: 3600, label: "1 hour" }, { s: 86400, label: "24 hours" }, { s: 7 * 86400, label: "7 days" }];
const ORDER: Status[] = ["running", "pending", "suspended", "blocked", "completed", "failed", "canceled"];

export default function OverviewPage() {
  const [window, setWindow] = useState(3600);
  const { data, error, updatedAt } = usePoll<Overview>(`/v1/overview?window=${window}`, 5000);
  const agents = usePoll<{ items: Agent[] }>("/v1/agents", 30000);

  if (error && !data) return <p className="error">{error}</p>;
  if (!data) return <p className="muted">Loading…</p>;

  const backlog = Object.values(data.queues).reduce((a, b) => a + b, 0);
  const capacity = data.workers.reduce((a, w) => a + w.concurrency, 0);
  const busy = data.workers.reduce((a, w) => a + w.active, 0);
  const failedInWindow = data.stats.series.reduce((a, b) => a + b.failed, 0);
  const sick = agents.data?.items.filter((a) => !a.healthy) ?? [];

  const alerts: { bad?: boolean; text: React.ReactNode }[] = [];
  if (data.workers.length === 0 && backlog > 0)
    alerts.push({ bad: true, text: <>No worker has heartbeated in the last two minutes, and {n(backlog)} runs are waiting. Start one with <code>conclave worker module:engine</code>.</> });
  if ((data.counts.blocked ?? 0) > 0)
    alerts.push({ bad: true, text: <><Link href="/console/runs?status=blocked">{n(data.counts.blocked!)} blocked runs</Link>: the code no longer matches their history. Fix and deploy, then retry them.</> });
  if (failedInWindow > 0)
    alerts.push({ text: <><Link href="/console/runs?status=failed">{n(failedInWindow)} runs failed</Link> in the last {WINDOWS.find((w) => w.s === window)?.label}.</> });
  if (capacity > 0 && backlog > capacity * 4)
    alerts.push({ text: <>Backlog ({n(backlog)}) is more than four times worker capacity ({n(capacity)} slots).</> });
  for (const a of sick) alerts.push({ text: <>Agent <Link href="/console/agents">{a.name}</Link> failed its last check: {a.last_error ?? "unreachable"}.</> });

  return (
    <>
      <div className="page-head">
        <h1>Overview</h1>
        <div className="row">
          <label htmlFor="win" className="sr-only">Window</label>
          <select id="win" value={window} onChange={(e) => setWindow(+e.target.value)}>
            {WINDOWS.map((w) => <option key={w.s} value={w.s}>Last {w.label}</option>)}
          </select>
          <span className="live">{updatedAt ? `updated ${ago(updatedAt / 1000)}` : ""}{error ? ` · ${error}` : ""}</span>
        </div>
      </div>

      <dl className="figs">
        {ORDER.map((s) => (
          <div key={s}>
            <Link href={`/console/runs?status=${s}`}>
              <dt>{s}</dt>
              <dd className={`st-${s}`}>{n(data.counts[s] ?? 0)}</dd>
            </Link>
          </div>
        ))}
        <div><Link href="/console/approvals"><dt>open approvals</dt><dd>{n(data.open_approvals)}</dd></Link></div>
      </dl>

      {alerts.length > 0 && <section aria-label="Alerts" style={{ marginBottom: 16 }}>{alerts.map((a, i) => <div key={i} className={a.bad ? "alert bad" : "alert"}>{a.text}</div>)}</section>}

      <div className="grid2">
        <section className="panel">
          <h3>Finished runs</h3>
          <div className="panel-body">
            {data.stats.finished === 0 ? <div className="empty">Nothing finished in this window.</div> : <Bars data={data.stats.series} bucket={data.stats.bucket} />}
          </div>
        </section>
        <section className="panel">
          <h3>In this window</h3>
          <div className="panel-body">
            <dl className="kv">
              <dt>Runs finished</dt><dd>{n(data.stats.finished)}</dd>
              <dt>Run duration p50</dt><dd>{dur(data.stats.duration_p50)}</dd>
              <dt>p95 / p99</dt><dd>{dur(data.stats.duration_p95)} / {dur(data.stats.duration_p99)}</dd>
              <dt>Steps completed</dt><dd>{n(data.stats.steps.STEP_COMPLETED ?? 0)}</dd>
              <dt>Attempts retried</dt><dd>{n(data.stats.steps.STEP_ATTEMPT_FAILED ?? 0)}</dd>
              <dt>Steps failed</dt><dd>{n(data.stats.steps.STEP_FAILED ?? 0)}</dd>
            </dl>
            <p className="small muted" style={{ marginTop: 10, marginBottom: 0 }}>Durations run from start to finish and include time spent waiting for approvals.</p>
          </div>
        </section>
      </div>

      <div className="grid2">
        <section className="panel">
          <h3>Backlog by workflow</h3>
          {backlog === 0 ? <div className="empty">No runnable runs waiting for a worker.</div> : (
            <table><tbody>
              {Object.entries(data.queues).sort((a, b) => b[1] - a[1]).map(([name, c]) => (
                <tr key={name}><td><Link href={`/console/runs?name=${encodeURIComponent(name)}`}>{name}</Link></td><td className="num">{n(c)}</td></tr>
              ))}
            </tbody></table>
          )}
        </section>
        <section className="panel">
          <h3>Workers <span className="muted small">{busy} of {capacity} slots busy</span></h3>
          {data.workers.length === 0 ? <div className="empty">No live workers.</div> : (
            <table><tbody>
              {data.workers.map((w) => (
                <tr key={w.id}><td className="mono small">{w.hostname}:{w.pid}</td><td className="num">{w.active}/{w.concurrency}</td><td className="muted small">beat {ago(w.heartbeat_at)}</td></tr>
              ))}
            </tbody></table>
          )}
        </section>
      </div>
    </>
  );
}

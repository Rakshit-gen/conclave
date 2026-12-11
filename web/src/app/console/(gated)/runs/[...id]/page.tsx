"use client";
import { use, useCallback, useEffect, useMemo, useState } from "react";
import { RunLink } from "@/components/console/RunLink";
import { useMe } from "@/components/console/Shell";
import { Timeline } from "@/components/console/Timeline";
import { ReplayInspector } from "@/components/console/ReplayInspector";
import { ApprovalBox } from "@/components/console/ApprovalBox";
import { api, usePoll } from "@/lib/client";
import { ago, dur, json, stamp, taskState } from "@/lib/format";
import { can, type Call, type Event, type Span, type WorkflowDetail } from "@/lib/types";

const ACTIVE = ["pending", "running", "suspended"];

export default function RunPage({ params }: { params: Promise<{ id: string[] }> }) {
  const id = use(params).id.map(decodeURIComponent).join("/");
  const path = `/v1/workflows/${id.split("/").map(encodeURIComponent).join("/")}`;
  const me = useMe();
  const [run, setRun] = useState<WorkflowDetail | null>(null);
  const [events, setEvents] = useState<Event[]>([]);
  const [spans, setSpans] = useState<Span[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [live, setLive] = useState(false);
  const [tab, setTab] = useState<"timeline" | "events" | "replay" | "calls">("timeline");
  const calls = usePoll<{ items: Call[] }>(`/v1/calls?workflow_id=${encodeURIComponent(id)}`, run && ACTIVE.includes(run.status) ? 5000 : 0);

  const refresh = useCallback(async () => {
    try {
      const [detail, tl] = await Promise.all([api<WorkflowDetail>(path), api<{ spans: Span[] }>(`${path}/timeline`)]);
      setRun(detail);
      setSpans(tl.spans);
      setError(null);
    } catch (e) { setError((e as Error).message); }
  }, [path]);

  // History once, then live over SSE from the last seq we have.
  useEffect(() => {
    let es: EventSource | null = null;
    let closed = false;
    let pending: ReturnType<typeof setTimeout> | null = null;
    (async () => {
      try {
        const { items } = await api<{ items: Event[] }>(`${path}/events`);
        if (closed) return;
        setEvents(items);
        await refresh();
        const after = items.at(-1)?.seq ?? -1;
        es = new EventSource(`/api/c${path}/stream?after=${after}`);
        es.onopen = () => setLive(true);
        es.addEventListener("event", (m) => {
          const e = JSON.parse((m as MessageEvent).data) as Event;
          setEvents((prev) => (prev.some((p) => p.seq === e.seq) ? prev : [...prev, e]));
        });
        es.addEventListener("workflow", () => {
          if (pending) clearTimeout(pending);
          pending = setTimeout(refresh, 150);
        });
        es.onerror = () => { setLive(false); };
      } catch (e) { setError((e as Error).message); }
    })();
    return () => { closed = true; es?.close(); if (pending) clearTimeout(pending); };
  }, [path, refresh]);

  // Blocked and suspended runs don't stream changes forever; poll the row slowly.
  useEffect(() => {
    if (!run || !["blocked", "suspended"].includes(run.status)) return;
    const t = setInterval(refresh, 5000);
    return () => clearInterval(t);
  }, [run, refresh]);

  if (error && !run) return <p className="error">{error}</p>;
  if (!run) return <p className="muted">Loading…</p>;

  const approvals = run.waits.filter((w) => w.kind === "approval");
  return (
    <>
      <div className="page-head">
        <div>
          <h1 className="mono" style={{ fontSize: "1.2rem", overflowWrap: "anywhere" }}>{run.id}</h1>
          <p className="small">
            <b>{run.name}</b> · <span className={`st st-${run.status}`}>{run.status}</span>
            {run.cancel_requested && run.status !== "canceled" && " · cancel requested"} · started {stamp(run.created_at)}
            {!ACTIVE.includes(run.status) && run.status !== "blocked" ? ` · took ${dur(run.updated_at - run.created_at)}` : ""}
            {" · "}<span className="live">{live ? "live" : ACTIVE.includes(run.status) ? "reconnecting" : "finished"}</span>
          </p>
        </div>
        {can(me, "operator") && <Actions run={run} path={path} onChange={refresh} />}
      </div>

      {run.error && <div className="alert bad"><b>{run.status === "blocked" ? "Blocked" : "Error"}:</b> <span className="mono small" style={{ whiteSpace: "pre-wrap" }}>{run.error}</span>
        {run.status === "blocked" && <p className="small" style={{ margin: "6px 0 0" }}>The workflow code no longer matches this run&apos;s history. Its history is intact: fix or version-gate the code, deploy, then press Retry.</p>}</div>}

      {approvals.map((w) => <ApprovalBox key={w.cid} wait={w} workflowPath={path} onDone={refresh} canDecide={can(me, "operator")} />)}
      {run.waits.filter((w) => w.kind !== "approval").map((w) => (
        <div key={w.cid} className="alert">Waiting on {w.kind} <b>{w.name}</b> since {ago(w.created_at)}{w.timeout_at ? `, times out ${ago(w.timeout_at)}` : ""}.</div>
      ))}

      <div className="tabs" role="tablist">
        {(["timeline", "events", "replay", "calls"] as const).map((t) => (
          <button key={t} role="tab" aria-selected={tab === t} onClick={() => setTab(t)}>
            {{ timeline: "Timeline", events: `Events (${events.length})`, replay: "Replay inspector", calls: `Agent calls (${calls.data?.items.length ?? 0})` }[t]}
          </button>
        ))}
      </div>

      {tab === "timeline" && <Timeline spans={spans} origin={run.created_at} />}
      {tab === "events" && <EventTable events={events} />}
      {tab === "replay" && <ReplayInspector events={events} />}
      {tab === "calls" && <CallTable calls={calls.data?.items ?? []} />}

      <div className="grid2" style={{ marginTop: 16 }}>
        <section className="panel"><h3>Input</h3><pre style={{ margin: 0, border: 0 }}>{json(run.input)}</pre></section>
        <section className="panel"><h3>Result</h3><pre style={{ margin: 0, border: 0 }}>{run.status === "completed" ? json(run.result) : "(not finished)"}</pre></section>
      </div>
      <section className="panel">
        <h3>Details</h3>
        <div className="panel-body">
          <dl className="kv">
            <dt>Parent</dt><dd>{run.parent_id ? <RunLink id={run.parent_id} /> : "none"}</dd>
            <dt>Lease</dt><dd className="mono small">{run.lease_owner ? `${run.lease_owner}, expires ${ago(run.lease_expires)}` : "not held"}</dd>
            <dt>Runnable after</dt><dd>{stamp(run.run_after)}</dd>
            <dt>Children</dt>
            <dd>{run.children.length === 0 ? "none" : run.children.map((c) => <div key={c.id}><RunLink id={c.id} /> {c.name} <span className={`st st-${c.status}`}>{c.status}</span></div>)}</dd>
          </dl>
        </div>
      </section>
    </>
  );
}

function Actions({ run, path, onChange }: { run: WorkflowDetail; path: string; onChange: () => void }) {
  const [msg, setMsg] = useState<string | null>(null);
  const [sig, setSig] = useState(false);
  async function act(what: "cancel" | "retry") {
    if (what === "cancel" && !confirm(`Cancel ${run.id}? Running steps, delegated agent tasks and child runs are canceled too.`)) return;
    try { await api(`${path}/${what}`, { method: "POST" }); setMsg(null); onChange(); } catch (e) { setMsg((e as Error).message); }
  }
  return (
    <div style={{ display: "grid", gap: 6, justifyItems: "end" }}>
      <div className="row">
        {(ACTIVE.includes(run.status) || run.status === "blocked") && !run.cancel_requested && <button className="danger" onClick={() => act("cancel")}>Cancel</button>}
        {run.status === "blocked" && <button className="primary" onClick={() => act("retry")}>Retry</button>}
        {ACTIVE.includes(run.status) && <button onClick={() => setSig(!sig)}>Send signal</button>}
      </div>
      {sig && <SignalForm path={path} onSent={() => { setSig(false); onChange(); }} />}
      {msg && <p className="error small">{msg}</p>}
    </div>
  );
}

function SignalForm({ path, onSent }: { path: string; onSent: () => void }) {
  const [name, setName] = useState("");
  const [payload, setPayload] = useState("null");
  const [err, setErr] = useState<string | null>(null);
  async function send(e: React.FormEvent) {
    e.preventDefault();
    let p: unknown;
    try { p = JSON.parse(payload || "null"); } catch { return setErr("Payload must be JSON."); }
    try { await api(`${path}/signals`, { method: "POST", body: { name, payload: p } }); onSent(); } catch (e2) { setErr((e2 as Error).message); }
  }
  return (
    <form onSubmit={send} className="panel panel-body" style={{ display: "grid", gap: 6, width: 320 }}>
      <label htmlFor="sn">Signal name</label><input id="sn" value={name} onChange={(e) => setName(e.target.value)} required />
      <label htmlFor="sp">Payload (JSON)</label><textarea id="sp" rows={3} value={payload} onChange={(e) => setPayload(e.target.value)} />
      {err && <p className="error small">{err}</p>}
      <button className="primary">Send</button>
    </form>
  );
}

function EventTable({ events }: { events: Event[] }) {
  const [open, setOpen] = useState<number | null>(null);
  const t0 = events[0]?.recorded_at ?? 0;
  return (
    <div className="table-wrap">
      <table>
        <thead><tr><th className="num">Seq</th><th>Type</th><th>Call id</th><th>Name</th><th className="num">+time</th><th>Data</th></tr></thead>
        <tbody>
          {events.map((e) => (
            <tr key={e.seq}>
              <td className="num mono small">{e.seq}</td>
              <td className="mono small">{e.type}</td>
              <td className="mono small">{e.cid ?? ""}</td>
              <td className="small">{String(e.data.name ?? "")}</td>
              <td className="num small">{dur(e.recorded_at - t0)}</td>
              <td className="wide">
                <button className="linkish small" aria-expanded={open === e.seq} onClick={() => setOpen(open === e.seq ? null : e.seq)}>{open === e.seq ? "hide" : "show"}</button>
                {open === e.seq && <pre className="small" style={{ marginTop: 6 }}>{json(e.data)}</pre>}
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

function CallTable({ calls }: { calls: Call[] }) {
  const sorted = useMemo(() => [...calls].sort((a, b) => a.sent_at - b.sent_at), [calls]);
  if (!sorted.length) return <div className="panel empty">This run hasn&apos;t delegated to any agent.</div>;
  return (
    <div className="table-wrap">
      <table>
        <thead><tr><th>Call id</th><th>Agent</th><th>State</th><th>Task</th><th>Message id</th><th>Sent</th><th>Last update</th></tr></thead>
        <tbody>{sorted.map((c) => (
          <tr key={c.message_id}>
            <td className="mono small">{c.cid}</td><td className="small">{c.agent_url}</td>
            <td><span className={`st st-${taskState(c.state)}`}>{taskState(c.state)}</span></td>
            <td className="mono small">{c.task_id ?? ""}</td><td className="mono small">{c.message_id}</td>
            <td className="small">{stamp(c.sent_at)}</td><td className="small muted">{ago(c.updated_at)}</td>
          </tr>))}
        </tbody>
      </table>
    </div>
  );
}

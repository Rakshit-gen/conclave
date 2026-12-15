"use client";
import { useRouter, useSearchParams } from "next/navigation";
import { Suspense, useState } from "react";
import { RunLink, runHref } from "@/components/console/RunLink";
import { useMe } from "@/components/console/Shell";
import { api, usePoll } from "@/lib/client";
import { ago, dur } from "@/lib/format";
import { can, type Workflow } from "@/lib/types";

const STATUSES = ["", "pending", "running", "suspended", "blocked", "completed", "failed", "canceled"];

export default function RunsPage() {
  return <Suspense><Runs /></Suspense>;
}

function Runs() {
  const params = useSearchParams();
  const router = useRouter();
  const me = useMe();
  const status = params.get("status") ?? "";
  const name = params.get("name") ?? "";
  const search = params.get("q") ?? "";
  const [pages, setPages] = useState<[number, string][]>([]); // (updated_at, id) cursors, newest first
  const before = pages.at(-1);
  const [q, setQ] = useState(search);
  const [showStart, setShowStart] = useState(false);

  const qs = new URLSearchParams({ limit: "50" });
  if (status) qs.set("status", status);
  if (name) qs.set("name", name);
  if (search) qs.set("search", search);
  if (before) { qs.set("before", String(before[0])); qs.set("before_id", before[1]); }
  const { data, error, reload } = usePoll<{ items: Workflow[]; next: number | null; next_id: string | null }>(`/v1/workflows?${qs}`, before ? 0 : 4000);

  function setParam(k: string, v: string) {
    const p = new URLSearchParams(params);
    if (v) p.set(k, v); else p.delete(k);
    setPages([]);
    router.replace(`/console/runs?${p}`);
  }

  return (
    <>
      <div className="page-head">
        <h1>Runs</h1>
        {can(me, "operator") && <button className="primary" onClick={() => setShowStart(!showStart)}>Start a run</button>}
      </div>
      {showStart && <StartForm onDone={(id) => router.push(runHref(id))} defaultName={name} />}

      <div className="filters">
        <label htmlFor="status" className="sr-only">Status</label>
        <select id="status" value={status} onChange={(e) => setParam("status", e.target.value)}>
          {STATUSES.map((s) => <option key={s} value={s}>{s || "any status"}</option>)}
        </select>
        <form onSubmit={(e) => { e.preventDefault(); setParam("q", q.trim()); }} className="row">
          <label htmlFor="q" className="sr-only">Search by id</label>
          <input id="q" value={q} onChange={(e) => setQ(e.target.value)} placeholder="Run id contains…" />
          <button>Search</button>
        </form>
        {name && <span className="small">workflow <b>{name}</b> <button onClick={() => setParam("name", "")} aria-label="Clear workflow filter">×</button></span>}
      </div>

      {error && <p className="error">{error}</p>}
      <div className="table-wrap">
        <table>
          <thead><tr><th>Run</th><th>Workflow</th><th>Status</th><th className="num">Events</th><th>Started</th><th>Took</th><th>Updated</th></tr></thead>
          <tbody>
            {data?.items.map((w) => (
              <tr key={w.id}>
                <td><RunLink id={w.id} /></td>
                <td><button className="linkish" onClick={() => setParam("name", w.name)}>{w.name}</button></td>
                <td><span className={`st st-${w.status}`}>{w.status}</span>{w.cancel_requested && w.status !== "canceled" && <span className="small muted"> canceling</span>}</td>
                <td className="num">{w.event_count}</td>
                <td className="small" title={new Date(w.created_at * 1000).toISOString()}>{ago(w.created_at)}</td>
                <td className="small">{["completed", "failed", "canceled"].includes(w.status) ? dur(w.updated_at - w.created_at) : ""}</td>
                <td className="small muted">{ago(w.updated_at)}</td>
              </tr>
            ))}
          </tbody>
        </table>
        {data && data.items.length === 0 && <div className="empty">No runs match. {can(me, "operator") ? "Start one above, or with conclave start <workflow>." : ""}</div>}
        {!data && !error && <div className="empty">Loading…</div>}
      </div>
      <div className="row" style={{ marginTop: 10 }}>
        <button disabled={!pages.length} onClick={() => setPages(pages.slice(0, -1))}>Newer</button>
        <button disabled={!data?.next} onClick={() => data?.next && data.next_id && setPages([...pages, [data.next, data.next_id]])}>Older</button>
        <button onClick={reload}>Refresh</button>
      </div>
    </>
  );
}

function StartForm({ onDone, defaultName }: { onDone: (id: string) => void; defaultName: string }) {
  const [name, setName] = useState(defaultName);
  const [input, setInput] = useState("null");
  const [id, setId] = useState("");
  const [error, setError] = useState<string | null>(null);
  async function submit(e: React.FormEvent) {
    e.preventDefault();
    setError(null);
    let parsed: unknown;
    try { parsed = JSON.parse(input || "null"); } catch { return setError("Input must be JSON, for example \"Ada\" or {\"topic\": \"x\"}."); }
    try {
      const w = await api<{ id: string }>("/v1/workflows", { method: "POST", body: { name, input: parsed, id: id || undefined } });
      onDone(w.id);
    } catch (err) { setError((err as Error).message); }
  }
  return (
    <form className="panel panel-body" onSubmit={submit} style={{ display: "grid", gap: 8, marginBottom: 16, maxWidth: 560 }}>
      <label htmlFor="wf">Workflow name (as registered with <code>@engine.workflow()</code>)</label>
      <input id="wf" value={name} onChange={(e) => setName(e.target.value)} required />
      <label htmlFor="in">Input (JSON)</label>
      <textarea id="in" rows={3} value={input} onChange={(e) => setInput(e.target.value)} />
      <label htmlFor="rid">Run id (optional; starting the same id twice is refused)</label>
      <input id="rid" value={id} onChange={(e) => setId(e.target.value)} />
      {error && <p className="error small" role="alert">{error}</p>}
      <div><button className="primary">Start</button></div>
    </form>
  );
}

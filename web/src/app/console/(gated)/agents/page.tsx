"use client";
import { Fragment, useState } from "react";
import { RunLink } from "@/components/console/RunLink";
import { useMe } from "@/components/console/Shell";
import { api, usePoll } from "@/lib/client";
import { ago, json, taskState } from "@/lib/format";
import { can, type Agent, type Call } from "@/lib/types";

export default function AgentsPage() {
  const me = useMe();
  const agents = usePoll<{ items: Agent[] }>("/v1/agents", 15000);
  const calls = usePoll<{ items: Call[] }>("/v1/calls?limit=100", 5000);
  const [url, setUrl] = useState("");
  const [msg, setMsg] = useState<{ bad?: boolean; text: string } | null>(null);
  const [busy, setBusy] = useState(false);
  const [open, setOpen] = useState<string | null>(null);
  const operator = can(me, "operator");

  async function run(fn: () => Promise<unknown>, ok: string) {
    setBusy(true);
    try { await fn(); setMsg({ text: ok }); agents.reload(); } catch (e) { setMsg({ bad: true, text: (e as Error).message }); } finally { setBusy(false); }
  }

  return (
    <>
      <div className="page-head">
        <h1>Agents</h1>
        {operator && <button disabled={busy} onClick={() => run(() => api("/v1/agents/refresh", { method: "POST" }), "Re-read every Agent Card.")}>Check all now</button>}
      </div>
      {operator && (
        <form className="row" style={{ marginBottom: 14 }} onSubmit={(e) => { e.preventDefault(); run(() => api("/v1/agents", { method: "POST", body: { url: url.trim() } }), `Registered ${url.trim()}.`).then(() => setUrl("")); }}>
          <label htmlFor="url" className="sr-only">Agent base URL</label>
          <input id="url" type="url" required placeholder="https://agent.example.com" value={url} onChange={(e) => setUrl(e.target.value)} style={{ minWidth: 300, flex: 1 }} />
          <button className="primary" disabled={busy}>Register agent</button>
          <span className="small muted">Conclave reads <code>/.well-known/agent-card.json</code> from that URL.</span>
        </form>
      )}
      {msg && <p className={msg.bad ? "error small" : "small"} role="status">{msg.text}</p>}

      <div className="table-wrap" style={{ marginBottom: 20 }}>
        <table>
          <thead><tr><th>Agent</th><th>URL</th><th>Skills</th><th>Health</th><th>Checked</th><th /></tr></thead>
          <tbody>
            {agents.data?.items.map((a) => (
              <Fragment key={a.url}>
                <tr>
                  <td><button className="linkish" aria-expanded={open === a.url} onClick={() => setOpen(open === a.url ? null : a.url)}>{a.name}</button>{a.card.version ? <span className="muted small"> v{a.card.version}</span> : null}</td>
                  <td className="mono small">{a.url}</td>
                  <td className="wide small">{(a.card.skills ?? []).map((s) => s.id).join(", ") || <span className="muted">none listed</span>}</td>
                  <td>{a.healthy ? <span className="st st-completed">reachable</span> : <span className="st st-failed" title={a.last_error ?? ""}>failing</span>}</td>
                  <td className="small muted">{ago(a.checked_at)}</td>
                  <td>{operator && <button className="danger small" disabled={busy} onClick={() => confirm(`Remove ${a.name} from the registry? Workflows that call it by URL keep working.`) && run(() => api(`/v1/agents?url=${encodeURIComponent(a.url)}`, { method: "DELETE" }), `Removed ${a.name}.`)}>Remove</button>}</td>
                </tr>
                {open === a.url && (
                  <tr><td colSpan={6}>
                    {a.last_error && <p className="error small">Last check failed: {a.last_error}</p>}
                    {a.card.description && <p className="small">{a.card.description}</p>}
                    <p className="small muted">Agent Card as last fetched:</p>
                    <pre className="small" style={{ maxHeight: 360 }}>{json(a.card, 20000)}</pre>
                  </td></tr>
                )}
              </Fragment>
            ))}
          </tbody>
        </table>
        {agents.data?.items.length === 0 && <div className="empty">No agents registered. Register one above, or run <code>conclave agents add &lt;url&gt;</code>.</div>}
      </div>

      <h2>Recent A2A calls</h2>
      <p className="small muted">Every <code>delegate()</code> a workflow made, newest first. The message id is derived from the run and the call, so a retried delegation reuses it and the agent returns the existing task.</p>
      <div className="table-wrap">
        <table>
          <thead><tr><th>Run</th><th>Call</th><th>Agent</th><th>State</th><th>Task id</th><th>Message id</th><th>Updated</th></tr></thead>
          <tbody>{calls.data?.items.map((c) => (
            <tr key={c.message_id}>
              <td><RunLink id={c.workflow_id} /></td><td className="mono small">{c.cid}</td><td className="small">{c.agent_url}</td>
              <td><span className={`st st-${taskState(c.state)}`}>{taskState(c.state)}</span></td><td className="mono small">{c.task_id ?? ""}</td>
              <td className="mono small">{c.message_id}</td><td className="small muted">{ago(c.updated_at)}</td>
            </tr>))}
          </tbody>
        </table>
        {calls.data?.items.length === 0 && <div className="empty">No delegations recorded yet.</div>}
      </div>
    </>
  );
}

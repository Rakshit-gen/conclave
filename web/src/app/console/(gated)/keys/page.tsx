"use client";
import { useState } from "react";
import { useMe } from "@/components/console/Shell";
import { api, usePoll } from "@/lib/client";
import { ago, stamp } from "@/lib/format";
import { can } from "@/lib/types";

type Key = { id: string; namespace: string; name: string; role: string; created_at: number; last_used_at: number | null };

const ROLE_HELP: Record<string, string> = {
  viewer: "read runs, events, agents and metrics",
  operator: "also start, signal, cancel and retry runs, decide approvals, register agents",
  admin: "also create and revoke keys in this namespace",
};

export default function KeysPage() {
  const me = useMe();
  const keys = usePoll<{ items: Key[] }>("/v1/keys", 0);
  const spaces = usePoll<{ items: { name: string; created_at: number; workflows: number }[] }>("/v1/namespaces", 0);
  const [name, setName] = useState("");
  const [role, setRole] = useState("viewer");
  const [created, setCreated] = useState<string | null>(null);
  const [ns, setNs] = useState("");
  const [err, setErr] = useState<string | null>(null);

  if (!can(me, "admin")) return <p>Managing keys needs an admin key.</p>;

  async function create(e: React.FormEvent) {
    e.preventDefault();
    setErr(null);
    try {
      const r = await api<{ key: string }>("/v1/keys", { method: "POST", body: { name, role } });
      setCreated(r.key);
      setName("");
      keys.reload();
    } catch (e2) { setErr((e2 as Error).message); }
  }
  async function revoke(k: Key) {
    if (!confirm(`Revoke "${k.name}"? Anything using it gets 401 from now on.`)) return;
    try { await api(`/v1/keys/${k.id}`, { method: "DELETE" }); keys.reload(); } catch (e) { setErr((e as Error).message); }
  }
  async function addNs(e: React.FormEvent) {
    e.preventDefault();
    try { await api("/v1/namespaces", { method: "POST", body: { name: ns } }); setNs(""); spaces.reload(); } catch (e2) { setErr((e2 as Error).message); }
  }

  return (
    <>
      <div className="page-head"><h1>Keys and access</h1><span className="small muted">namespace <b>{me!.namespace}</b></span></div>
      <p className="small muted">Keys are stored as SHA-256 hashes; the secret is shown once, when the key is created. Each key belongs to one namespace and sees only its runs.</p>

      <form onSubmit={create} className="panel panel-body" style={{ display: "grid", gap: 8, maxWidth: 560, marginBottom: 16 }}>
        <h3 style={{ margin: 0 }}>New key</h3>
        <label htmlFor="kn">Name (who or what uses it)</label>
        <input id="kn" required maxLength={100} value={name} onChange={(e) => setName(e.target.value)} placeholder="ci-deploys" />
        <fieldset style={{ border: 0, padding: 0, margin: 0, display: "grid", gap: 4 }}>
          <legend className="small" style={{ color: "var(--ink-2)", marginBottom: 4 }}>Role</legend>
          {Object.entries(ROLE_HELP).map(([r, h]) => (
            <label key={r} className="small"><input type="radio" name="role" value={r} checked={role === r} onChange={() => setRole(r)} /> <b>{r}</b>: {h}</label>
          ))}
        </fieldset>
        <div><button className="primary">Create key</button></div>
        {created && (
          <div role="status">
            <p className="small" style={{ margin: "6px 0" }}>Copy it now. It won&apos;t be shown again.</p>
            <div className="row"><code style={{ overflowWrap: "anywhere" }}>{created}</code><button type="button" onClick={() => navigator.clipboard.writeText(created)}>Copy</button></div>
          </div>
        )}
      </form>
      {err && <p className="error small" role="alert">{err}</p>}

      <div className="table-wrap" style={{ marginBottom: 24 }}>
        <table>
          <thead><tr><th>Name</th><th>Key id</th><th>Role</th><th>Created</th><th>Last used</th><th /></tr></thead>
          <tbody>{keys.data?.items.map((k) => (
            <tr key={k.id}>
              <td>{k.name}{k.id === me!.key_id && <span className="small muted"> (this session)</span>}</td>
              <td className="mono small">ck_{k.id}_…</td><td>{k.role}</td>
              <td className="small">{stamp(k.created_at)}</td><td className="small muted">{ago(k.last_used_at)}</td>
              <td>{k.id !== me!.key_id && <button className="danger small" onClick={() => revoke(k)}>Revoke</button>}</td>
            </tr>))}
          </tbody>
        </table>
      </div>

      {me!.role === "owner" && (
        <>
          <h2>Namespaces</h2>
          <p className="small muted">Owner keys can act in any namespace; switch with the selector in the sidebar. Keys made here belong to the namespace you are in.</p>
          <ul>{spaces.data?.items.map((s) => <li key={s.name} className="small"><span className="mono">{s.name}</span> <span className="muted">{s.workflows} runs, created {stamp(s.created_at)}</span></li>)}</ul>
          <form onSubmit={addNs} className="row">
            <label htmlFor="ns" className="sr-only">New namespace</label>
            <input id="ns" required pattern="[a-z0-9][a-z0-9-]{0,62}" value={ns} onChange={(e) => setNs(e.target.value)} placeholder="team-b" />
            <button>Create namespace</button>
          </form>
        </>
      )}
    </>
  );
}

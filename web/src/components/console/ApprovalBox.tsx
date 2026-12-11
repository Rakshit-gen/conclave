"use client";
import { useState } from "react";
import { api } from "@/lib/client";
import { ago, json } from "@/lib/format";

/** `workflowPath` is the run's API path, /v1/workflows/<encoded id>. */
export function ApprovalBox({ wait, workflowPath, onDone, canDecide }: { wait: { name: string; meta: Record<string, unknown> | null; created_at: number; timeout_at: number | null }; workflowPath: string; onDone: () => void; canDecide: boolean }) {
  const [comment, setComment] = useState("");
  const [err, setErr] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const meta = wait.meta ?? {};
  async function decide(approved: boolean) {
    setBusy(true);
    try {
      const wid = workflowPath.replace(/^\/v1\/workflows\//, "");
      await api(`/v1/approvals/${wid}/${encodeURIComponent(wait.name)}`, { method: "POST", body: { approved, comment: comment || null } });
      onDone();
    } catch (e) { setErr((e as Error).message); } finally { setBusy(false); }
  }
  return (
    <section className="panel" style={{ marginBottom: 12, borderLeft: "3px solid var(--warn)" }}>
      <h3>Approval <span className="mono">{wait.name}</span> <span className="muted small">open {ago(wait.created_at)}{wait.timeout_at ? `, expires ${ago(wait.timeout_at)}` : ""}</span></h3>
      <div className="panel-body">
        {typeof meta.prompt === "string" && <p>{meta.prompt}</p>}
        {Array.isArray(meta.assignees) && meta.assignees.length > 0 && <p className="small muted">Assigned to {(meta.assignees as string[]).join(", ")}</p>}
        {meta.context != null && <pre className="small" style={{ maxHeight: 260 }}>{json(meta.context)}</pre>}
        {canDecide ? (
          <div className="row">
            <input aria-label="Comment" placeholder="Comment (optional)" value={comment} onChange={(e) => setComment(e.target.value)} style={{ flex: 1, minWidth: 200 }} />
            <button className="primary" disabled={busy} onClick={() => decide(true)}>Approve</button>
            <button className="danger" disabled={busy} onClick={() => decide(false)}>Reject</button>
          </div>
        ) : <p className="small muted">Deciding needs an operator key.</p>}
        {err && <p className="error small">{err}</p>}
      </div>
    </section>
  );
}


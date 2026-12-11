"use client";
import { ApprovalBox } from "@/components/console/ApprovalBox";
import { RunLink } from "@/components/console/RunLink";
import { useMe } from "@/components/console/Shell";
import { usePoll } from "@/lib/client";
import { can, type Wait } from "@/lib/types";

export default function ApprovalsPage() {
  const me = useMe();
  const { data, error, reload } = usePoll<{ items: Wait[] }>("/v1/approvals", 4000);
  return (
    <>
      <div className="page-head">
        <h1>Approvals</h1>
        <p className="small muted">Runs paused on <code>approval()</code>. They hold no worker while they wait.</p>
      </div>
      {error && <p className="error">{error}</p>}
      {data?.items.length === 0 && <div className="panel empty">Nothing is waiting for a decision.</div>}
      {data?.items.map((w) => (
        <div key={`${w.workflow_id}:${w.cid}`}>
          <p className="small" style={{ margin: "0 0 4px" }}><RunLink id={w.workflow_id} /> <span className="muted">{w.workflow_name}</span></p>
          <ApprovalBox wait={w} workflowPath={`/v1/workflows/${w.workflow_id.split("/").map(encodeURIComponent).join("/")}`} onDone={reload} canDecide={can(me, "operator")} />
        </div>
      ))}
    </>
  );
}

export type Status = "pending" | "running" | "suspended" | "completed" | "failed" | "canceled" | "blocked";

export type Workflow = {
  namespace: string; id: string; name: string; status: Status; input: unknown; result: unknown;
  error: string | null; parent_id: string | null; run_after: number;
  lease_owner: string | null; lease_expires: number | null; cancel_requested: boolean;
  created_at: number; updated_at: number; event_count: number;
};

export type Wait = {
  workflow_id: string; cid: string; name: string; kind: string; meta: Record<string, unknown> | null;
  timeout_at: number | null; created_at: number; workflow_name?: string;
};

export type WorkflowDetail = Workflow & { waits: Wait[]; children: Workflow[] };

export type Event = { workflow_id: string; seq: number; type: string; data: Record<string, unknown>; recorded_at: number; cid: string | null };

export type Span = {
  cid: string; name: string | null; kind: string; start: number; end: number | null; status: string;
  attempts: number; errors: unknown[]; duration: number; retry_at?: number; timeout_at?: number | null;
  meta?: Record<string, unknown> | null; payload?: unknown;
};

export type Agent = {
  url: string; name: string; card: { description?: string; version?: string; skills?: { id: string; name?: string; description?: string; tags?: string[] }[]; [k: string]: unknown };
  tags: string[]; healthy: boolean; last_error: string | null; checked_at: number; registered_at: number;
};

export type Call = {
  workflow_id: string; cid: string; agent_url: string; message_id: string; task_id: string | null; state: string;
  request: unknown; response: unknown; sent_at: number; updated_at: number;
};

export type WorkerRow = {
  id: string; hostname: string; pid: number; workflows: string[]; concurrency: number; active: number;
  started_at: number; heartbeat_at: number; healthy?: boolean;
};

export type Overview = {
  counts: Partial<Record<Status, number>>;
  stats: {
    window: number; bucket: number; finished: number;
    series: { t: number; completed: number; failed: number; canceled: number }[];
    duration_p50: number | null; duration_p95: number | null; duration_p99: number | null;
    steps: Record<string, number>;
  };
  queues: Record<string, number>; workers: WorkerRow[]; open_approvals: number;
};

export type Edge = { kind: "delegates" | "starts"; source: string; target: string; total: number; outcomes: Record<string, number> };

export type Me = { key_id: string; name: string; role: "viewer" | "operator" | "admin" | "owner"; namespace: string };

export const ROLES = ["viewer", "operator", "admin", "owner"] as const;
export const can = (me: Me | null, role: (typeof ROLES)[number]) => !!me && ROLES.indexOf(me.role) >= ROLES.indexOf(role);

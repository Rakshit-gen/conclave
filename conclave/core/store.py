"""Durable state for workflows: runs, their event logs, signal inboxes, open
waits, and worker heartbeats.

One SQL implementation serves both Postgres (production, many workers) and
SQLite (local development, one process). The differences are small enough to
keep in a dialect table rather than two classes.

Two rules keep the engine correct when several workers share a database:

1. A worker may only run a workflow while it holds the lease, and every write
   it makes presents the fence token it got when it claimed the run. Claiming
   bumps the fence, so a worker that stalled past its lease (GC pause, network
   partition) gets `LeaseLost` on its next write instead of corrupting a log
   another worker now owns.
2. Anything that changes whether a workflow can run (a new signal, a cancel
   request, releasing it after a suspension) locks the workflow row first. That
   serializes wakeups against releases, so a signal that lands while a worker
   is suspending the run is never lost.
"""

from __future__ import annotations

import json
import os
import sqlite3
import threading
import time
from collections.abc import Iterator, Sequence
from contextlib import contextmanager
from dataclasses import dataclass
from pathlib import Path
from typing import Any

from .events import Event, EventType

ACTIVE = ("pending", "running", "suspended")
TERMINAL = ("completed", "failed", "canceled")


class LeaseLost(BaseException):
    """This worker no longer owns the workflow. Not an `Exception`, so user
    code cannot catch it by accident and keep writing."""


class WorkflowExists(Exception):
    pass


@dataclass(frozen=True, slots=True)
class Claim:
    namespace: str
    workflow_id: str
    name: str
    fence: int
    cancel_requested: bool


@dataclass(frozen=True, slots=True)
class WorkflowRow:
    namespace: str
    id: str
    name: str
    status: str
    input: Any
    result: Any
    error: str | None
    parent_id: str | None
    run_after: float | None
    lease_owner: str | None
    lease_expires: float | None
    cancel_requested: bool
    created_at: float
    updated_at: float
    event_count: int

    def as_dict(self) -> dict[str, Any]:
        return {
            "namespace": self.namespace,
            "id": self.id,
            "name": self.name,
            "status": self.status,
            "input": self.input,
            "result": self.result,
            "error": self.error,
            "parent_id": self.parent_id,
            "run_after": self.run_after,
            "lease_owner": self.lease_owner,
            "lease_expires": self.lease_expires,
            "cancel_requested": self.cancel_requested,
            "created_at": self.created_at,
            "updated_at": self.updated_at,
            "event_count": self.event_count,
        }


_WF_COLS = (
    "namespace, id, name, status, input, result, error, parent_id, run_after, "
    "lease_owner, lease_expires, cancel_requested, created_at, updated_at, next_seq"
)


def _wf_row(r: Sequence[Any]) -> WorkflowRow:
    return WorkflowRow(
        r[0], r[1], r[2], r[3], _load(r[4]), _load(r[5]), r[6], r[7], r[8], r[9], r[10],
        bool(r[11]), r[12], r[13], r[14],
    )


def _dump(value: Any) -> str:
    return json.dumps(value, separators=(",", ":"))


def _load(text: str | None) -> Any:
    return None if text is None else json.loads(text)


_SCHEMA = """
CREATE TABLE IF NOT EXISTS workflows (
    namespace TEXT NOT NULL,
    id TEXT NOT NULL,
    name TEXT NOT NULL,
    status TEXT NOT NULL,
    input TEXT,
    result TEXT,
    error TEXT,
    parent_id TEXT,
    parent_cid TEXT,
    run_after {REAL},
    lease_owner TEXT,
    lease_expires {REAL},
    fence BIGINT NOT NULL DEFAULT 0,
    next_seq BIGINT NOT NULL DEFAULT 0,
    cancel_requested INTEGER NOT NULL DEFAULT 0,
    created_at {REAL} NOT NULL,
    updated_at {REAL} NOT NULL,
    PRIMARY KEY (namespace, id)
);
CREATE INDEX IF NOT EXISTS workflows_runnable ON workflows (run_after)
    WHERE status IN ('pending', 'running', 'suspended');
CREATE INDEX IF NOT EXISTS workflows_listing ON workflows (namespace, updated_at);
CREATE INDEX IF NOT EXISTS workflows_parent ON workflows (namespace, parent_id);
CREATE TABLE IF NOT EXISTS events (
    namespace TEXT NOT NULL,
    workflow_id TEXT NOT NULL,
    seq BIGINT NOT NULL,
    type TEXT NOT NULL,
    cid TEXT,
    data TEXT NOT NULL,
    recorded_at {REAL} NOT NULL,
    PRIMARY KEY (namespace, workflow_id, seq)
);
CREATE TABLE IF NOT EXISTS signals (
    id {AUTOID},
    namespace TEXT NOT NULL,
    workflow_id TEXT NOT NULL,
    name TEXT NOT NULL,
    payload TEXT,
    dedup_key TEXT,
    created_at {REAL} NOT NULL,
    consumed_at {REAL}
);
CREATE INDEX IF NOT EXISTS signals_pending ON signals (namespace, workflow_id, name)
    WHERE consumed_at IS NULL;
CREATE UNIQUE INDEX IF NOT EXISTS signals_dedup ON signals (namespace, workflow_id, dedup_key)
    WHERE dedup_key IS NOT NULL;
CREATE TABLE IF NOT EXISTS waits (
    namespace TEXT NOT NULL,
    workflow_id TEXT NOT NULL,
    cid TEXT NOT NULL,
    name TEXT NOT NULL,
    kind TEXT NOT NULL,
    meta TEXT,
    timeout_at {REAL},
    created_at {REAL} NOT NULL,
    resolved_at {REAL},
    resolution TEXT,
    PRIMARY KEY (namespace, workflow_id, cid)
);
CREATE INDEX IF NOT EXISTS waits_open ON waits (namespace, kind) WHERE resolved_at IS NULL;
CREATE TABLE IF NOT EXISTS agents (
    namespace TEXT NOT NULL,
    url TEXT NOT NULL,
    name TEXT NOT NULL,
    card TEXT NOT NULL,
    tags TEXT NOT NULL,
    healthy INTEGER NOT NULL,
    last_error TEXT,
    checked_at {REAL} NOT NULL,
    registered_at {REAL} NOT NULL,
    PRIMARY KEY (namespace, url)
);
CREATE TABLE IF NOT EXISTS a2a_calls (
    namespace TEXT NOT NULL,
    workflow_id TEXT NOT NULL,
    cid TEXT NOT NULL,
    agent_url TEXT NOT NULL,
    message_id TEXT NOT NULL,
    task_id TEXT,
    state TEXT NOT NULL,
    request TEXT NOT NULL,
    response TEXT,
    sent_at {REAL} NOT NULL,
    updated_at {REAL} NOT NULL,
    PRIMARY KEY (namespace, message_id)
);
CREATE INDEX IF NOT EXISTS a2a_calls_recent ON a2a_calls (namespace, updated_at);
CREATE TABLE IF NOT EXISTS namespaces (
    name TEXT PRIMARY KEY,
    created_at {REAL} NOT NULL
);
CREATE TABLE IF NOT EXISTS api_keys (
    id TEXT PRIMARY KEY,
    namespace TEXT NOT NULL,
    name TEXT NOT NULL,
    role TEXT NOT NULL,
    secret_hash TEXT NOT NULL,
    created_at {REAL} NOT NULL,
    last_used_at {REAL},
    revoked_at {REAL}
);
CREATE TABLE IF NOT EXISTS workers (
    id TEXT PRIMARY KEY,
    hostname TEXT NOT NULL,
    pid INTEGER NOT NULL,
    workflows TEXT NOT NULL,
    concurrency INTEGER NOT NULL,
    active INTEGER NOT NULL,
    started_at {REAL} NOT NULL,
    heartbeat_at {REAL} NOT NULL
);
"""

_DIALECTS = {
    "sqlite": {
        "REAL": "REAL",
        "AUTOID": "INTEGER PRIMARY KEY AUTOINCREMENT",
        "lock": "",
        "skip_locked": "",
    },
    "postgres": {
        "REAL": "DOUBLE PRECISION",
        "AUTOID": "BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY",
        "lock": " FOR UPDATE",
        "skip_locked": " FOR UPDATE SKIP LOCKED",
    },
}


class Store:
    """Use `Store.open(url)`; the constructor takes an already-open backend."""

    def __init__(self, dialect: str, connect, *, pool=None):
        self.dialect = dialect
        self._d = _DIALECTS[dialect]
        self._connect = connect
        self._pool = pool
        self._sqlite_lock = threading.RLock()
        self._sqlite_conn: sqlite3.Connection | None = None
        self.migrate()

    @classmethod
    def open(cls, url: str | Path, *, pool_size: int | None = None) -> Store:
        """`pool_size` caps Postgres connections from this process (default
        10, or CONCLAVE_POOL_SIZE). Workers x pool_size must stay under the
        server's max_connections."""
        url = str(url)
        if url.startswith(("postgres://", "postgresql://")):
            from psycopg_pool import ConnectionPool

            size = pool_size or int(os.environ.get("CONCLAVE_POOL_SIZE", "10"))
            pool = ConnectionPool(url, min_size=1, max_size=size, open=True)
            return cls("postgres", None, pool=pool)
        path = url.removeprefix("sqlite:///").removeprefix("sqlite://")
        return cls("sqlite", lambda: _sqlite_connect(path))

    def close(self) -> None:
        if self._pool is not None:
            self._pool.close()
        if self._sqlite_conn is not None:
            self._sqlite_conn.close()

    # -- plumbing ---------------------------------------------------------

    def _sql(self, sql: str) -> str:
        sql = sql.replace("{LOCK}", self._d["lock"]).replace("{SKIP}", self._d["skip_locked"])
        return sql.replace("?", "%s") if self.dialect == "postgres" else sql

    @contextmanager
    def _tx(self) -> Iterator[_Cursor]:
        if self.dialect == "postgres":
            with self._pool.connection() as conn, conn.cursor() as cur:
                yield _Cursor(cur, self._sql)
            return
        with self._sqlite_lock:
            if self._sqlite_conn is None:
                self._sqlite_conn = self._connect()
            conn = self._sqlite_conn
            conn.execute("BEGIN IMMEDIATE")
            try:
                yield _Cursor(conn.cursor(), self._sql)
            except BaseException:
                conn.rollback()
                raise
            else:
                conn.commit()

    def migrate(self) -> None:
        ddl = _SCHEMA.replace("{REAL}", self._d["REAL"]).replace("{AUTOID}", self._d["AUTOID"])
        with self._tx() as cur:
            if self.dialect == "postgres":
                # Several processes may boot at once; one migrates, the rest wait.
                cur.execute("SELECT pg_advisory_xact_lock(4242001)")
            for statement in ddl.split(";"):
                if statement.strip():
                    cur.execute(statement)

    # -- creating and finding workflows ------------------------------------

    def create(
        self,
        namespace: str,
        workflow_id: str,
        name: str,
        input_: Any,
        *,
        parent_id: str | None = None,
        parent_cid: str | None = None,
        run_after: float | None = None,
    ) -> bool:
        """Insert a run and its WORKFLOW_STARTED event. Returns False if a run
        with this id already exists (the insert is the uniqueness check, so two
        concurrent starts cannot both win)."""
        now = time.time()
        with self._tx() as cur:
            cur.execute(
                "INSERT INTO workflows (namespace, id, name, status, input, parent_id, parent_cid,"
                " run_after, next_seq, created_at, updated_at)"
                " VALUES (?, ?, ?, 'pending', ?, ?, ?, ?, 1, ?, ?)"
                " ON CONFLICT (namespace, id) DO NOTHING",
                (namespace, workflow_id, name, _dump(input_), parent_id, parent_cid,
                 run_after or now, now, now),
            )
            if cur.rowcount == 0:
                return False
            cur.execute(
                "INSERT INTO events (namespace, workflow_id, seq, type, cid, data, recorded_at)"
                " VALUES (?, ?, 0, ?, NULL, ?, ?)",
                (namespace, workflow_id, EventType.WORKFLOW_STARTED.value,
                 _dump({"workflow_name": name, "input": input_, "parent_id": parent_id}), now),
            )
        return True

    def get(self, namespace: str, workflow_id: str) -> WorkflowRow | None:
        with self._tx() as cur:
            cur.execute(f"SELECT {_WF_COLS} FROM workflows WHERE namespace = ? AND id = ?",
                        (namespace, workflow_id))
            row = cur.fetchone()
        return _wf_row(row) if row else None

    def list(
        self,
        namespace: str,
        *,
        status: str | None = None,
        name: str | None = None,
        search: str | None = None,
        parent_id: str | None = None,
        before: float | None = None,
        before_id: str | None = None,
        limit: int = 50,
    ) -> list[WorkflowRow]:
        """Newest first. `before` and `before_id` are the `updated_at` and id of
        the last row of the previous page (keyset pagination, so deep pages
        stay cheap). Runs often share an `updated_at`, so without the id a page
        boundary inside a tie would skip the rest of the tie."""
        sql = f"SELECT {_WF_COLS} FROM workflows WHERE namespace = ?"
        args: list[Any] = [namespace]
        if status:
            sql += " AND status = ?"
            args.append(status)
        if name:
            sql += " AND name = ?"
            args.append(name)
        if search:
            sql += " AND id LIKE ?"
            args.append(f"%{search}%")
        if parent_id:
            sql += " AND parent_id = ?"
            args.append(parent_id)
        if before is not None and before_id is not None:
            sql += " AND (updated_at < ? OR (updated_at = ? AND id < ?))"
            args += [before, before, before_id]
        elif before is not None:
            sql += " AND updated_at < ?"
            args.append(before)
        sql += " ORDER BY updated_at DESC, id DESC LIMIT ?"
        args.append(limit)
        with self._tx() as cur:
            cur.execute(sql, args)
            return [_wf_row(r) for r in cur.fetchall()]

    def counts(self, namespace: str) -> dict[str, int]:
        with self._tx() as cur:
            cur.execute(
                "SELECT status, COUNT(*) FROM workflows WHERE namespace = ? GROUP BY status",
                (namespace,),
            )
            return {status: n for status, n in cur.fetchall()}

    def read(self, namespace: str, workflow_id: str, after_seq: int = -1) -> list[Event]:
        with self._tx() as cur:
            cur.execute(
                "SELECT seq, type, cid, data, recorded_at FROM events"
                " WHERE namespace = ? AND workflow_id = ? AND seq > ? ORDER BY seq",
                (namespace, workflow_id, after_seq),
            )
            rows = cur.fetchall()
        return [
            Event(workflow_id, seq, EventType(type_), _load(data), recorded_at, cid)
            for seq, type_, cid, data, recorded_at in rows
        ]

    # -- the worker's side -------------------------------------------------

    def claim(
        self, worker_id: str, names: Sequence[str], limit: int, lease_s: float
    ) -> list[Claim]:
        if not names or limit <= 0:
            return []
        now = time.time()
        marks = ", ".join("?" for _ in names)
        with self._tx() as cur:
            cur.execute(
                "SELECT namespace, id FROM workflows"
                " WHERE status IN ('pending', 'running', 'suspended') AND run_after <= ?"
                " AND (lease_expires IS NULL OR lease_expires < ?)"
                f" AND name IN ({marks}) ORDER BY run_after LIMIT ?{{SKIP}}",
                (now, now, *names, limit),
            )
            picked = cur.fetchall()
            claims = []
            for namespace, workflow_id in picked:
                cur.execute(
                    "UPDATE workflows SET status = 'running', lease_owner = ?, lease_expires = ?,"
                    " fence = fence + 1, updated_at = ? WHERE namespace = ? AND id = ?"
                    " RETURNING name, fence, cancel_requested",
                    (worker_id, now + lease_s, now, namespace, workflow_id),
                )
                name, fence, cancel = cur.fetchone()
                claims.append(Claim(namespace, workflow_id, name, fence, bool(cancel)))
        return claims

    def heartbeat(self, worker_id: str, claims: Sequence[Claim], lease_s: float) -> dict[str, str]:
        """Extend every lease this worker still holds. Returns `{workflow_id:
        reason}` for runs it must stop: 'lost' (fenced out) or 'cancel'."""
        now = time.time()
        verdicts: dict[str, str] = {}
        with self._tx() as cur:
            for c in claims:
                cur.execute(
                    "UPDATE workflows SET lease_expires = ? WHERE namespace = ? AND id = ?"
                    " AND fence = ? AND lease_owner = ? RETURNING cancel_requested",
                    (now + lease_s, c.namespace, c.workflow_id, c.fence, worker_id),
                )
                row = cur.fetchone()
                if row is None:
                    verdicts[c.workflow_id] = "lost"
                elif row[0] and not c.cancel_requested:
                    verdicts[c.workflow_id] = "cancel"
        return verdicts

    def _fenced(self, cur: _Cursor, c: Claim, worker_id: str) -> int:
        """Lock the run's row and check this worker still owns it. Returns the
        next event sequence number."""
        cur.execute(
            "SELECT fence, lease_owner, next_seq FROM workflows"
            " WHERE namespace = ? AND id = ?{LOCK}",
            (c.namespace, c.workflow_id),
        )
        row = cur.fetchone()
        if row is None or row[0] != c.fence or row[1] != worker_id:
            raise LeaseLost(c.workflow_id)
        return row[2]

    def _append(self, cur: _Cursor, c: Claim, seq: int, type_: EventType, cid: str | None,
                data: dict[str, Any], now: float) -> Event:
        cur.execute(
            "INSERT INTO events (namespace, workflow_id, seq, type, cid, data, recorded_at)"
            " VALUES (?, ?, ?, ?, ?, ?, ?)",
            (c.namespace, c.workflow_id, seq, type_.value, cid, _dump(data), now),
        )
        cur.execute(
            "UPDATE workflows SET next_seq = ?, updated_at = ? WHERE namespace = ? AND id = ?",
            (seq + 1, now, c.namespace, c.workflow_id),
        )
        return Event(c.workflow_id, seq, type_, data, now, cid)

    def append(self, c: Claim, worker_id: str, type_: EventType, cid: str | None,
               data: dict[str, Any]) -> Event:
        """The hot path: one per step. On Postgres it's a single statement
        that checks the fence, takes the row lock, bumps the sequence and
        inserts the event."""
        now = time.time()
        if self.dialect != "postgres":
            with self._tx() as cur:
                seq = self._fenced(cur, c, worker_id)
                return self._append(cur, c, seq, type_, cid, data, now)
        with self._tx() as cur:
            cur.execute(
                "WITH w AS (UPDATE workflows SET next_seq = next_seq + 1, updated_at = ?"
                " WHERE namespace = ? AND id = ? AND fence = ? AND lease_owner = ?"
                " RETURNING next_seq - 1 AS seq)"
                " INSERT INTO events (namespace, workflow_id, seq, type, cid, data, recorded_at)"
                " SELECT ?, ?, seq, ?, ?, ?, ? FROM w RETURNING seq",
                (now, c.namespace, c.workflow_id, c.fence, worker_id,
                 c.namespace, c.workflow_id, type_.value, cid, _dump(data), now),
            )
            row = cur.fetchone()
        if row is None:
            raise LeaseLost(c.workflow_id)
        return Event(c.workflow_id, row[0], type_, data, now, cid)

    def open_wait(self, c: Claim, worker_id: str, cid: str, name: str, kind: str,
                  meta: Any, timeout_at: float | None) -> Event:
        now = time.time()
        with self._tx() as cur:
            seq = self._fenced(cur, c, worker_id)
            cur.execute(
                "INSERT INTO waits (namespace, workflow_id, cid, name, kind, meta, timeout_at,"
                " created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)",
                (c.namespace, c.workflow_id, cid, name, kind, _dump(meta), timeout_at, now),
            )
            data = {"name": name, "kind": kind, "meta": meta, "timeout_at": timeout_at}
            return self._append(cur, c, seq, EventType.WAIT_STARTED, cid, data, now)

    def take_signal(self, c: Claim, worker_id: str, cid: str, name: str) -> Event | None:
        """Consume the oldest buffered signal called `name`, record it in the
        log against `cid`, and close the wait, all in one transaction."""
        now = time.time()
        with self._tx() as cur:
            seq = self._fenced(cur, c, worker_id)
            cur.execute(
                "SELECT id, payload FROM signals WHERE namespace = ? AND workflow_id = ?"
                " AND name = ? AND consumed_at IS NULL ORDER BY id LIMIT 1",
                (c.namespace, c.workflow_id, name),
            )
            row = cur.fetchone()
            if row is None:
                return None
            cur.execute("UPDATE signals SET consumed_at = ? WHERE id = ?", (now, row[0]))
            self._resolve_wait(cur, c, cid, "signal", now)
            data = {"name": name, "payload": _load(row[1])}
            return self._append(cur, c, seq, EventType.SIGNAL_RECEIVED, cid, data, now)

    def time_out_wait(self, c: Claim, worker_id: str, cid: str, name: str) -> Event:
        now = time.time()
        with self._tx() as cur:
            seq = self._fenced(cur, c, worker_id)
            self._resolve_wait(cur, c, cid, "timeout", now)
            return self._append(cur, c, seq, EventType.WAIT_TIMED_OUT, cid, {"name": name}, now)

    def _resolve_wait(self, cur: _Cursor, c: Claim, cid: str, resolution: str, now: float) -> None:
        cur.execute(
            "UPDATE waits SET resolved_at = ?, resolution = ? WHERE namespace = ?"
            " AND workflow_id = ? AND cid = ?",
            (now, resolution, c.namespace, c.workflow_id, cid),
        )

    def suspend(self, c: Claim, worker_id: str, wake_at: float | None,
                waiting: Sequence[str] = ()) -> None:
        """Give the run back. It becomes claimable again at `wake_at`, or when
        a signal it's waiting on arrives, or right away if one already has.
        Signals for waits the run hasn't reached yet stay buffered and don't
        wake it."""
        now = time.time()
        with self._tx() as cur:
            self._fenced(cur, c, worker_id)  # row lock first, then look for signals
            if waiting:
                marks = ", ".join("?" for _ in waiting)
                cur.execute(
                    "SELECT 1 FROM signals WHERE namespace = ? AND workflow_id = ?"
                    f" AND consumed_at IS NULL AND name IN ({marks}) LIMIT 1",
                    (c.namespace, c.workflow_id, *waiting),
                )
                if cur.fetchone() is not None:
                    wake_at = now
            cur.execute(
                "UPDATE workflows SET status = 'suspended', run_after = ?, lease_owner = NULL,"
                " lease_expires = NULL, updated_at = ? WHERE namespace = ? AND id = ?",
                (wake_at, now, c.namespace, c.workflow_id),
            )

    def release(self, c: Claim, worker_id: str) -> None:
        """Hand the run back unchanged, runnable now (worker shutting down)."""
        with self._tx() as cur:
            self._fenced(cur, c, worker_id)
            cur.execute(
                "UPDATE workflows SET lease_owner = NULL, lease_expires = NULL"
                " WHERE namespace = ? AND id = ?",
                (c.namespace, c.workflow_id),
            )

    def finish(self, c: Claim, worker_id: str, status: str, *, result: Any = None,
               error: str | None = None) -> tuple[str, str] | None:
        """Record the terminal event and status. If the run is a child, wake
        the parent with a signal. Returns the parent's (namespace, id)."""
        assert status in TERMINAL
        now = time.time()
        type_ = {
            "completed": EventType.WORKFLOW_COMPLETED,
            "failed": EventType.WORKFLOW_FAILED,
            "canceled": EventType.WORKFLOW_CANCELED,
        }[status]
        with self._tx() as cur:
            seq = self._fenced(cur, c, worker_id)
            self._append(cur, c, seq, type_, None, {"result": result, "error": error}, now)
            cur.execute(
                "UPDATE workflows SET status = ?, result = ?, error = ?, run_after = NULL,"
                " lease_owner = NULL, lease_expires = NULL, updated_at = ?"
                " WHERE namespace = ? AND id = ? RETURNING parent_id, parent_cid",
                (status, _dump(result), error, now, c.namespace, c.workflow_id),
            )
            parent_id, parent_cid = cur.fetchone()
            cur.execute(
                "UPDATE waits SET resolved_at = ?, resolution = 'abandoned' WHERE namespace = ?"
                " AND workflow_id = ? AND resolved_at IS NULL",
                (now, c.namespace, c.workflow_id),
            )
            if status == "canceled":
                cur.execute(
                    "UPDATE workflows SET cancel_requested = 1, run_after = ?, updated_at = ?"
                    " WHERE namespace = ? AND parent_id = ? AND status IN ('pending', 'running',"
                    " 'suspended')",
                    (now, now, c.namespace, c.workflow_id),
                )
            if parent_id is not None:
                payload = {"status": status, "result": result, "error": error}
                self._signal(cur, c.namespace, parent_id, f"__child__:{parent_cid}", payload,
                             f"child:{c.workflow_id}", now)
                return c.namespace, parent_id
        return None

    def block(self, c: Claim, worker_id: str, error: str) -> None:
        """Park a run whose code no longer matches its history. It stays out of
        the queue until an operator calls `retry` after deploying a fix."""
        now = time.time()
        with self._tx() as cur:
            self._fenced(cur, c, worker_id)
            cur.execute(
                "UPDATE workflows SET status = 'blocked', error = ?, run_after = NULL,"
                " lease_owner = NULL, lease_expires = NULL, updated_at = ?"
                " WHERE namespace = ? AND id = ?",
                (error, now, c.namespace, c.workflow_id),
            )

    # -- the client's side -------------------------------------------------

    def _signal(self, cur: _Cursor, namespace: str, workflow_id: str, name: str, payload: Any,
                dedup_key: str | None, now: float) -> bool:
        cur.execute(
            "SELECT status FROM workflows WHERE namespace = ? AND id = ?{LOCK}",
            (namespace, workflow_id),
        )
        row = cur.fetchone()
        if row is None or row[0] not in ACTIVE:
            return False
        cur.execute(
            "INSERT INTO signals (namespace, workflow_id, name, payload, dedup_key, created_at)"
            " VALUES (?, ?, ?, ?, ?, ?) ON CONFLICT DO NOTHING",
            (namespace, workflow_id, name, _dump(payload), dedup_key, now),
        )
        # Wake a suspended run only if it's waiting on this signal. A running
        # one will see the signal when it suspends (see `suspend`).
        cur.execute(
            "UPDATE workflows SET run_after = ?, updated_at = ? WHERE namespace = ? AND id = ?"
            " AND (status <> 'suspended' OR EXISTS (SELECT 1 FROM waits WHERE"
            " waits.namespace = ? AND waits.workflow_id = ? AND waits.name = ?"
            " AND waits.resolved_at IS NULL))",
            (now, now, namespace, workflow_id, namespace, workflow_id, name),
        )
        return True

    def signal(self, namespace: str, workflow_id: str, name: str, payload: Any = None,
               dedup_key: str | None = None) -> bool:
        """Buffer a signal and wake the run. Returns False if the run doesn't
        exist or has already finished. Sending the same `dedup_key` twice
        delivers once."""
        with self._tx() as cur:
            return self._signal(cur, namespace, workflow_id, name, payload, dedup_key, time.time())

    def request_cancel(self, namespace: str, workflow_id: str) -> bool:
        now = time.time()
        with self._tx() as cur:
            cur.execute(
                "UPDATE workflows SET cancel_requested = 1, run_after = ?, updated_at = ?"
                " WHERE namespace = ? AND id = ? AND status IN ('pending', 'running',"
                " 'suspended', 'blocked') RETURNING status",
                (now, now, namespace, workflow_id),
            )
            row = cur.fetchone()
            if row is not None and row[0] == "blocked":
                # A blocked run can't replay, so a worker can't cancel it. Do it here.
                cur.execute(
                    "SELECT next_seq FROM workflows WHERE namespace = ? AND id = ?",
                    (namespace, workflow_id),
                )
                (seq,) = cur.fetchone()
                cur.execute(
                    "INSERT INTO events (namespace, workflow_id, seq, type, cid, data,"
                    " recorded_at) VALUES (?, ?, ?, ?, NULL, ?, ?)",
                    (namespace, workflow_id, seq, EventType.WORKFLOW_CANCELED.value,
                     _dump({"result": None, "error": "canceled while blocked"}), now),
                )
                cur.execute(
                    "UPDATE workflows SET status = 'canceled', next_seq = ? WHERE namespace = ?"
                    " AND id = ?",
                    (seq + 1, namespace, workflow_id),
                )
        return row is not None

    def retry(self, namespace: str, workflow_id: str) -> bool:
        """Put a blocked run back in the queue."""
        now = time.time()
        with self._tx() as cur:
            cur.execute(
                "UPDATE workflows SET status = 'pending', error = NULL, run_after = ?,"
                " updated_at = ? WHERE namespace = ? AND id = ? AND status = 'blocked'",
                (now, now, namespace, workflow_id),
            )
            return cur.rowcount == 1

    def open_waits(self, namespace: str, kind: str | None = None, limit: int = 100) -> list[dict]:
        sql = (
            "SELECT w.workflow_id, w.cid, w.name, w.kind, w.meta, w.timeout_at, w.created_at,"
            " f.name FROM waits w JOIN workflows f ON f.namespace = w.namespace"
            " AND f.id = w.workflow_id WHERE w.namespace = ? AND w.resolved_at IS NULL"
        )
        args: list[Any] = [namespace]
        if kind:
            sql += " AND w.kind = ?"
            args.append(kind)
        sql += " ORDER BY w.created_at LIMIT ?"
        args.append(limit)
        with self._tx() as cur:
            cur.execute(sql, args)
            rows = cur.fetchall()
        return [
            {"workflow_id": r[0], "cid": r[1], "name": r[2], "kind": r[3], "meta": _load(r[4]),
             "timeout_at": r[5], "created_at": r[6], "workflow_name": r[7]}
            for r in rows
        ]

    # -- agents and A2A traffic ----------------------------------------------

    def put_agent(self, namespace: str, url: str, name: str, card: dict, tags: list[str],
                  healthy: bool, error: str | None) -> None:
        now = time.time()
        with self._tx() as cur:
            cur.execute(
                "INSERT INTO agents (namespace, url, name, card, tags, healthy, last_error,"
                " checked_at, registered_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)"
                " ON CONFLICT (namespace, url) DO UPDATE SET name = excluded.name,"
                " card = excluded.card, tags = excluded.tags, healthy = excluded.healthy,"
                " last_error = excluded.last_error, checked_at = excluded.checked_at",
                (namespace, url, name, _dump(card), _dump(tags), int(healthy), error, now, now),
            )

    def mark_agent(self, namespace: str, url: str, healthy: bool, error: str | None) -> None:
        with self._tx() as cur:
            cur.execute(
                "UPDATE agents SET healthy = ?, last_error = ?, checked_at = ?"
                " WHERE namespace = ? AND url = ?",
                (int(healthy), error, time.time(), namespace, url),
            )

    def remove_agent(self, namespace: str, url: str) -> bool:
        with self._tx() as cur:
            cur.execute("DELETE FROM agents WHERE namespace = ? AND url = ?", (namespace, url))
            return cur.rowcount == 1

    def agents(self, namespace: str) -> list[dict]:
        with self._tx() as cur:
            cur.execute(
                "SELECT url, name, card, tags, healthy, last_error, checked_at, registered_at"
                " FROM agents WHERE namespace = ? ORDER BY name, url",
                (namespace,),
            )
            rows = cur.fetchall()
        return [
            {"url": r[0], "name": r[1], "card": _load(r[2]), "tags": _load(r[3]),
             "healthy": bool(r[4]), "last_error": r[5], "checked_at": r[6],
             "registered_at": r[7]}
            for r in rows
        ]

    def record_call(self, namespace: str, workflow_id: str, cid: str, agent_url: str,
                    message_id: str, state: str, request: Any = None, task_id: str | None = None,
                    response: Any = None) -> None:
        """Upsert one delegation's progress. Observability only: the
        workflow's own log is what replay trusts."""
        now = time.time()
        with self._tx() as cur:
            cur.execute(
                "INSERT INTO a2a_calls (namespace, workflow_id, cid, agent_url, message_id,"
                " task_id, state, request, response, sent_at, updated_at)"
                " VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)"
                " ON CONFLICT (namespace, message_id) DO UPDATE SET"
                " task_id = COALESCE(excluded.task_id, a2a_calls.task_id),"
                " state = excluded.state,"
                " response = COALESCE(excluded.response, a2a_calls.response),"
                " updated_at = excluded.updated_at",
                (namespace, workflow_id, cid, agent_url, message_id, task_id, state,
                 _dump(request), None if response is None else _dump(response), now, now),
            )

    def calls(self, namespace: str, *, workflow_id: str | None = None,
              agent_url: str | None = None, limit: int = 100) -> list[dict]:
        sql = (
            "SELECT workflow_id, cid, agent_url, message_id, task_id, state, request, response,"
            " sent_at, updated_at FROM a2a_calls WHERE namespace = ?"
        )
        args: list[Any] = [namespace]
        if workflow_id:
            sql += " AND workflow_id = ?"
            args.append(workflow_id)
        if agent_url:
            sql += " AND agent_url = ?"
            args.append(agent_url)
        sql += " ORDER BY updated_at DESC LIMIT ?"
        args.append(limit)
        with self._tx() as cur:
            cur.execute(sql, args)
            rows = cur.fetchall()
        return [
            {"workflow_id": r[0], "cid": r[1], "agent_url": r[2], "message_id": r[3],
             "task_id": r[4], "state": r[5], "request": _load(r[6]), "response": _load(r[7]),
             "sent_at": r[8], "updated_at": r[9]}
            for r in rows
        ]

    # -- namespaces and API keys ---------------------------------------------

    def add_namespace(self, name: str) -> bool:
        with self._tx() as cur:
            cur.execute(
                "INSERT INTO namespaces (name, created_at) VALUES (?, ?) ON CONFLICT DO NOTHING",
                (name, time.time()),
            )
            return cur.rowcount == 1

    def namespaces(self) -> list[dict]:
        with self._tx() as cur:
            cur.execute(
                "SELECT n.name, n.created_at, (SELECT COUNT(*) FROM workflows w"
                " WHERE w.namespace = n.name) FROM namespaces n ORDER BY n.name"
            )
            return [{"name": r[0], "created_at": r[1], "workflows": r[2]} for r in cur.fetchall()]

    def add_key(self, key_id: str, namespace: str, name: str, role: str, secret_hash: str) -> None:
        with self._tx() as cur:
            cur.execute(
                "INSERT INTO api_keys (id, namespace, name, role, secret_hash, created_at)"
                " VALUES (?, ?, ?, ?, ?, ?)",
                (key_id, namespace, name, role, secret_hash, time.time()),
            )

    def key(self, key_id: str) -> dict | None:
        with self._tx() as cur:
            cur.execute(
                "SELECT id, namespace, name, role, secret_hash, created_at, last_used_at"
                " FROM api_keys WHERE id = ? AND revoked_at IS NULL",
                (key_id,),
            )
            r = cur.fetchone()
        if r is None:
            return None
        return {"id": r[0], "namespace": r[1], "name": r[2], "role": r[3], "secret_hash": r[4],
                "created_at": r[5], "last_used_at": r[6]}

    def touch_key(self, key_id: str) -> None:
        with self._tx() as cur:
            cur.execute("UPDATE api_keys SET last_used_at = ? WHERE id = ?", (time.time(), key_id))

    def keys(self, namespace: str | None) -> list[dict]:
        sql = ("SELECT id, namespace, name, role, created_at, last_used_at FROM api_keys"
               " WHERE revoked_at IS NULL")
        args: list[Any] = []
        if namespace is not None:
            sql += " AND namespace = ?"
            args.append(namespace)
        with self._tx() as cur:
            cur.execute(sql + " ORDER BY created_at", args)
            return [
                {"id": r[0], "namespace": r[1], "name": r[2], "role": r[3], "created_at": r[4],
                 "last_used_at": r[5]}
                for r in cur.fetchall()
            ]

    def revoke_key(self, key_id: str, namespace: str | None) -> bool:
        sql = "UPDATE api_keys SET revoked_at = ? WHERE id = ? AND revoked_at IS NULL"
        args: list[Any] = [time.time(), key_id]
        if namespace is not None:
            sql += " AND namespace = ?"
            args.append(namespace)
        with self._tx() as cur:
            cur.execute(sql, args)
            return cur.rowcount == 1

    def key_count(self) -> int:
        with self._tx() as cur:
            cur.execute("SELECT COUNT(*) FROM api_keys WHERE revoked_at IS NULL")
            return cur.fetchone()[0]

    # -- numbers for the dashboard -----------------------------------------

    def stats(self, namespace: str, window: float = 3600, bucket: float = 60) -> dict:
        """Finished runs per time bucket over the last `window` seconds, with
        run durations (created to finished). Computed from the workflows table,
        so it reflects what really ran, nothing sampled."""
        since = time.time() - window
        with self._tx() as cur:
            cur.execute(
                "SELECT status, updated_at, updated_at - created_at FROM workflows"
                " WHERE namespace = ? AND status IN ('completed', 'failed', 'canceled')"
                " AND updated_at >= ?",
                (namespace, since),
            )
            rows = cur.fetchall()
            cur.execute(
                "SELECT type, COUNT(*) FROM events e JOIN workflows w ON w.namespace = e.namespace"
                " AND w.id = e.workflow_id WHERE e.namespace = ? AND e.recorded_at >= ?"
                " AND e.type IN ('STEP_COMPLETED', 'STEP_ATTEMPT_FAILED', 'STEP_FAILED')"
                " GROUP BY type",
                (namespace, since),
            )
            steps = {t: n for t, n in cur.fetchall()}
        buckets = int(window // bucket)
        series = [{"t": since + i * bucket, "completed": 0, "failed": 0, "canceled": 0}
                  for i in range(buckets)]
        durations = []
        for status, finished, duration in rows:
            i = min(int((finished - since) // bucket), buckets - 1)
            series[i][status] += 1
            if status == "completed":
                durations.append(duration)
        durations.sort()

        def pct(p: float) -> float | None:
            if not durations:
                return None
            return durations[min(int(p * len(durations)), len(durations) - 1)]

        return {
            "window": window,
            "bucket": bucket,
            "series": series,
            "finished": len(rows),
            "duration_p50": pct(0.5),
            "duration_p95": pct(0.95),
            "duration_p99": pct(0.99),
            "steps": steps,
        }

    # -- workers ------------------------------------------------------------

    def worker_beat(self, worker_id: str, hostname: str, pid: int, workflows: Sequence[str],
                    concurrency: int, active: int, started_at: float) -> None:
        now = time.time()
        with self._tx() as cur:
            cur.execute(
                "INSERT INTO workers (id, hostname, pid, workflows, concurrency, active,"
                " started_at, heartbeat_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)"
                " ON CONFLICT (id) DO UPDATE SET active = excluded.active,"
                " heartbeat_at = excluded.heartbeat_at",
                (worker_id, hostname, pid, _dump(list(workflows)), concurrency, active,
                 started_at, now),
            )

    def worker_gone(self, worker_id: str) -> None:
        with self._tx() as cur:
            cur.execute("DELETE FROM workers WHERE id = ?", (worker_id,))

    def workers(self, stale_after: float = 3600) -> list[dict]:
        with self._tx() as cur:
            cur.execute(
                "SELECT id, hostname, pid, workflows, concurrency, active, started_at,"
                " heartbeat_at FROM workers WHERE heartbeat_at > ? ORDER BY started_at",
                (time.time() - stale_after,),
            )
            rows = cur.fetchall()
        return [
            {"id": r[0], "hostname": r[1], "pid": r[2], "workflows": _load(r[3]),
             "concurrency": r[4], "active": r[5], "started_at": r[6], "heartbeat_at": r[7]}
            for r in rows
        ]

    def topology(self, namespace: str, window: float = 86400) -> dict:
        """Who calls whom over the last `window` seconds: workflow-to-agent
        edges from recorded A2A calls and parent-to-child edges from child
        workflows, each counted per outcome."""
        since = time.time() - window
        with self._tx() as cur:
            cur.execute(
                "SELECT f.name, c.agent_url, c.state, COUNT(*) FROM a2a_calls c"
                " JOIN workflows f ON f.namespace = c.namespace AND f.id = c.workflow_id"
                " WHERE c.namespace = ? AND c.updated_at >= ?"
                " GROUP BY f.name, c.agent_url, c.state",
                (namespace, since),
            )
            calls = cur.fetchall()
            cur.execute(
                "SELECT p.name, c.name, c.status, COUNT(*) FROM workflows c"
                " JOIN workflows p ON p.namespace = c.namespace AND p.id = c.parent_id"
                " WHERE c.namespace = ? AND c.updated_at >= ? GROUP BY p.name, c.name, c.status",
                (namespace, since),
            )
            children = cur.fetchall()
        edges: dict[tuple[str, str, str], dict] = {}
        for kind, rows in (("delegates", calls), ("starts", children)):
            for src, dst, outcome, n in rows:
                edge = edges.setdefault((kind, src, dst), {
                    "kind": kind, "source": src, "target": dst, "total": 0, "outcomes": {}})
                edge["total"] += n
                edge["outcomes"][outcome] = n
        return {"window": window, "edges": list(edges.values())}

    def queue_depth(self, namespace: str | None = None) -> dict[str, int]:
        """Runnable-now runs per workflow name: the backlog workers haven't
        picked up yet."""
        sql = (
            "SELECT name, COUNT(*) FROM workflows WHERE status IN ('pending', 'running',"
            " 'suspended') AND run_after <= ? AND (lease_expires IS NULL OR lease_expires < ?)"
        )
        now = time.time()
        args: list[Any] = [now, now]
        if namespace:
            sql += " AND namespace = ?"
            args.append(namespace)
        sql += " GROUP BY name"
        with self._tx() as cur:
            cur.execute(sql, args)
            return {name: n for name, n in cur.fetchall()}


class _Cursor:
    """Rewrites `?` placeholders for the active dialect."""

    def __init__(self, cur, rewrite):
        self._cur = cur
        self._rewrite = rewrite

    def execute(self, sql: str, args: Sequence[Any] = ()) -> None:
        self._cur.execute(self._rewrite(sql), tuple(args))

    def fetchone(self):
        return self._cur.fetchone()

    def fetchall(self):
        return self._cur.fetchall()

    @property
    def rowcount(self) -> int:
        return self._cur.rowcount


def _sqlite_connect(path: str) -> sqlite3.Connection:
    conn = sqlite3.connect(path, check_same_thread=False, isolation_level=None, timeout=30)
    conn.execute("PRAGMA journal_mode=WAL")
    conn.execute("PRAGMA synchronous=NORMAL")
    conn.execute("PRAGMA busy_timeout=30000")
    return conn

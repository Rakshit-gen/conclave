"""The Conclave HTTP API: what the dashboard, the CLI and your own services
talk to. It reads and writes the same database the workers use, and never
runs workflow code itself.

Auth is by API key, `Authorization: Bearer ck_<id>_<secret>`. Keys belong to
one namespace and carry a role:

    viewer    read everything in the namespace
    operator  also start, signal, cancel, retry, approve, manage agents
    admin     also manage the namespace's API keys
    owner     any namespace (pick one with the X-Conclave-Namespace header),
              and create namespaces. The bootstrap key is an owner key.

Run it with `conclave server --db postgresql://...`.
"""

from __future__ import annotations

import asyncio
import hashlib
import hmac
import json
import os
import secrets
import time
from collections.abc import AsyncIterator
from typing import Any

from fastapi import Depends, FastAPI, HTTPException, Query, Request
from fastapi.responses import PlainTextResponse
from pydantic import BaseModel, Field
from sse_starlette.sse import EventSourceResponse

from .core.engine import Engine
from .core.store import ACTIVE, Store, WorkflowExists
from .core.timeline import timeline
from .orchestrator.registry import AgentRegistry

ROLES = ("viewer", "operator", "admin", "owner")
_NAME = r"^[A-Za-z0-9][A-Za-z0-9._:/-]{0,199}$"


def hash_secret(secret: str) -> str:
    return hashlib.sha256(secret.encode()).hexdigest()


def create_key(store: Store, namespace: str, name: str, role: str) -> str:
    """Make a key and return it. Only the hash is stored, so this is the one
    time the full key exists anywhere."""
    if role not in ROLES:
        raise ValueError(f"role must be one of {ROLES}")
    key_id = secrets.token_hex(6)
    secret = secrets.token_urlsafe(24)
    store.add_namespace(namespace)
    store.add_key(key_id, namespace, name, role, hash_secret(secret))
    return f"ck_{key_id}_{secret}"


class Principal(BaseModel):
    key_id: str
    name: str
    role: str
    namespace: str

    def can(self, role: str) -> bool:
        return ROLES.index(self.role) >= ROLES.index(role)


class StartRequest(BaseModel):
    name: str = Field(pattern=_NAME)
    input: Any = None
    id: str | None = Field(default=None, pattern=_NAME)
    delay: float | None = Field(default=None, ge=0)
    reuse: bool = False


class SignalRequest(BaseModel):
    name: str = Field(min_length=1, max_length=200)
    payload: Any = None
    dedup_key: str | None = Field(default=None, max_length=200)


class DecisionRequest(BaseModel):
    approved: bool
    comment: str | None = Field(default=None, max_length=4000)


class AgentRequest(BaseModel):
    url: str = Field(pattern=r"^https?://")


class KeyRequest(BaseModel):
    name: str = Field(min_length=1, max_length=100)
    role: str = Field(pattern="^(viewer|operator|admin)$")


class NamespaceRequest(BaseModel):
    name: str = Field(pattern=r"^[a-z0-9][a-z0-9-]{0,62}$")


def build_app(
    store: Store,
    *,
    bootstrap_key: str | None = None,
    max_backlog: int = 100_000,
    metrics_token: str | None = None,
) -> FastAPI:
    """`bootstrap_key`: if no keys exist yet, install this one as an owner key
    in the `default` namespace. It must look like `ck_<id>_<secret>`."""
    if bootstrap_key and store.key_count() == 0:
        _, key_id, secret = bootstrap_key.split("_", 2)
        store.add_namespace("default")
        store.add_key(key_id, "default", "bootstrap", "owner", hash_secret(secret))

    app = FastAPI(title="Conclave", version="0.2.0", docs_url="/docs", redoc_url=None)
    engine = Engine(store)
    backlog_cache: dict[str, tuple[float, int]] = {}

    def run(fn, *args, **kwargs):
        return asyncio.to_thread(fn, *args, **kwargs)

    async def principal(request: Request) -> Principal:
        header = request.headers.get("authorization", "")
        token = header[7:].strip() if header.lower().startswith("bearer ") else ""
        parts = token.split("_", 2)
        if len(parts) != 3 or parts[0] != "ck":
            raise HTTPException(401, "missing or malformed API key")
        key = await run(store.key, parts[1])
        if key is None or not hmac.compare_digest(key["secret_hash"], hash_secret(parts[2])):
            raise HTTPException(401, "invalid API key")
        if key["last_used_at"] is None or time.time() - key["last_used_at"] > 60:
            await run(store.touch_key, key["id"])
        namespace = key["namespace"]
        if key["role"] == "owner":
            namespace = request.headers.get("x-conclave-namespace") or namespace
        return Principal(key_id=key["id"], name=key["name"], role=key["role"],
                         namespace=namespace)

    def need(role: str):
        async def check(p: Principal = Depends(principal)) -> Principal:
            if not p.can(role):
                raise HTTPException(403, f"this needs the {role} role; your key is {p.role}")
            return p

        return check

    viewer, operator, admin, owner = (Depends(need(r)) for r in ROLES)

    async def row_or_404(ns: str, workflow_id: str):
        row = await run(store.get, ns, workflow_id)
        if row is None:
            raise HTTPException(404, f"no workflow {workflow_id!r}")
        return row

    # -- health ----------------------------------------------------------

    @app.get("/healthz", include_in_schema=False)
    async def healthz() -> dict:
        return {"ok": True}

    @app.get("/readyz", include_in_schema=False)
    async def readyz() -> dict:
        await run(store.counts, "default")
        return {"ok": True}

    @app.get("/v1/me")
    async def me(p: Principal = viewer) -> dict:
        return p.model_dump()

    # -- workflows -------------------------------------------------------

    @app.get("/v1/workflows")
    async def list_workflows(
        p: Principal = viewer,
        status: str | None = None,
        name: str | None = None,
        search: str | None = Query(default=None, max_length=200),
        before: float | None = None,
        before_id: str | None = Query(default=None, max_length=200),
        limit: int = Query(default=50, ge=1, le=500),
    ) -> dict:
        rows = await run(store.list, p.namespace, status=status, name=name, search=search,
                         before=before, before_id=before_id, limit=limit)
        items = [r.as_dict() for r in rows]
        full = len(items) == limit
        return {"items": items,
                "next": items[-1]["updated_at"] if full else None,
                "next_id": items[-1]["id"] if full else None}

    @app.post("/v1/workflows", status_code=201)
    async def start_workflow(body: StartRequest, p: Principal = operator) -> dict:
        cached = backlog_cache.get(p.namespace)
        if cached is None or time.monotonic() - cached[0] > 1.0:
            depth = sum((await run(store.queue_depth, p.namespace)).values())
            backlog_cache[p.namespace] = cached = (time.monotonic(), depth)
        if cached[1] >= max_backlog:
            raise HTTPException(429, f"backlog is {cached[1]} runs; add workers or slow down",
                                headers={"Retry-After": "5"})
        try:
            workflow_id = await engine.start(body.name, body.input, id=body.id,
                                             namespace=p.namespace, delay=body.delay,
                                             reuse=body.reuse)
        except WorkflowExists as exc:
            raise HTTPException(409, f"workflow {exc} already exists") from exc
        return (await run(store.get, p.namespace, workflow_id)).as_dict()

    @app.get("/v1/workflows/{workflow_id:path}/events")
    async def workflow_events(workflow_id: str, p: Principal = viewer, after: int = -1) -> dict:
        await row_or_404(p.namespace, workflow_id)
        events = await run(store.read, p.namespace, workflow_id, after)
        return {"items": [e.as_dict() for e in events]}

    @app.get("/v1/workflows/{workflow_id:path}/timeline")
    async def workflow_timeline(workflow_id: str, p: Principal = viewer) -> dict:
        row = await row_or_404(p.namespace, workflow_id)
        events = await run(store.read, p.namespace, workflow_id)
        end = row.updated_at if row.status not in ACTIVE else time.time()
        return {"workflow": row.as_dict(), "spans": timeline(events, end)}

    @app.get("/v1/workflows/{workflow_id:path}/stream")
    async def workflow_stream(workflow_id: str, request: Request, p: Principal = viewer,
                              after: int = -1):
        """Server-sent events: every new event, then the run's row after each
        batch. Ends when the run finishes."""
        await row_or_404(p.namespace, workflow_id)

        async def frames() -> AsyncIterator[dict]:
            cursor = after
            while not await request.is_disconnected():
                events = await run(store.read, p.namespace, workflow_id, cursor)
                for e in events:
                    cursor = e.seq
                    yield {"event": "event", "data": json.dumps(e.as_dict())}
                row = await run(store.get, p.namespace, workflow_id)
                if events or row is None or row.status not in ACTIVE:
                    yield {"event": "workflow", "data": json.dumps(row.as_dict() if row else None)}
                if row is None or row.status not in (*ACTIVE, "blocked"):
                    return
                await asyncio.sleep(0.5)

        return EventSourceResponse(frames(), ping=15)

    @app.post("/v1/workflows/{workflow_id:path}/signals", status_code=202)
    async def signal_workflow(workflow_id: str, body: SignalRequest,
                              p: Principal = operator) -> dict:
        if body.name.startswith("__"):
            raise HTTPException(400, "signal names starting with __ are reserved")
        ok = await run(store.signal, p.namespace, workflow_id, body.name, body.payload,
                       body.dedup_key)
        if not ok:
            raise HTTPException(409, f"{workflow_id!r} doesn't exist or has finished")
        return {"ok": True}

    @app.post("/v1/workflows/{workflow_id:path}/cancel", status_code=202)
    async def cancel_workflow(workflow_id: str, p: Principal = operator) -> dict:
        await row_or_404(p.namespace, workflow_id)
        if not await run(store.request_cancel, p.namespace, workflow_id):
            raise HTTPException(409, "already finished")
        return {"ok": True}

    @app.post("/v1/workflows/{workflow_id:path}/retry", status_code=202)
    async def retry_workflow(workflow_id: str, p: Principal = operator) -> dict:
        await row_or_404(p.namespace, workflow_id)
        if not await run(store.retry, p.namespace, workflow_id):
            raise HTTPException(409, "only blocked runs can be retried")
        return {"ok": True}

    @app.get("/v1/workflows/{workflow_id:path}")
    async def get_workflow(workflow_id: str, p: Principal = viewer) -> dict:
        row = await row_or_404(p.namespace, workflow_id)
        waits = [w for w in await run(store.open_waits, p.namespace) if w["workflow_id"] == row.id]
        children = await run(store.list, p.namespace, parent_id=row.id, limit=200)
        return {**row.as_dict(), "waits": waits, "children": [c.as_dict() for c in children]}

    # -- approvals -------------------------------------------------------

    @app.get("/v1/approvals")
    async def list_approvals(p: Principal = viewer) -> dict:
        return {"items": await run(store.open_waits, p.namespace, "approval", 500)}

    @app.post("/v1/approvals/{workflow_id:path}/{name}")
    async def decide(workflow_id: str, name: str, body: DecisionRequest,
                     p: Principal = operator) -> dict:
        open_ = await run(store.open_waits, p.namespace, "approval", 1000)
        if not any(w["workflow_id"] == workflow_id and w["name"] == name for w in open_):
            raise HTTPException(404, "no open approval with that name on that workflow")
        payload = {"approved": body.approved, "by": p.name, "comment": body.comment}
        await run(store.signal, p.namespace, workflow_id, name, payload, f"decision:{name}")
        return {"ok": True, "by": p.name}

    # -- agents and A2A traffic ------------------------------------------

    @app.get("/v1/agents")
    async def list_agents(p: Principal = viewer) -> dict:
        return {"items": await run(store.agents, p.namespace)}

    @app.post("/v1/agents", status_code=201)
    async def add_agent(body: AgentRequest, p: Principal = operator) -> dict:
        try:
            card = await AgentRegistry(store, p.namespace).register(body.url)
        except Exception as exc:  # noqa: BLE001 - report why discovery failed
            raise HTTPException(422, f"couldn't read an Agent Card at {body.url}: {exc}") from exc
        return card.model_dump(mode="json", by_alias=True, exclude_none=True)

    @app.post("/v1/agents/refresh")
    async def refresh_agents(p: Principal = operator) -> dict:
        return {"items": await AgentRegistry(store, p.namespace).refresh()}

    @app.delete("/v1/agents")
    async def remove_agent(url: str, p: Principal = operator) -> dict:
        if not await run(store.remove_agent, p.namespace, url.rstrip("/")):
            raise HTTPException(404, "no such agent")
        return {"ok": True}

    @app.get("/v1/calls")
    async def list_calls(p: Principal = viewer, workflow_id: str | None = None,
                         agent_url: str | None = None,
                         limit: int = Query(default=100, ge=1, le=500)) -> dict:
        return {"items": await run(store.calls, p.namespace, workflow_id=workflow_id,
                                   agent_url=agent_url, limit=limit)}

    @app.get("/v1/topology")
    async def topology(p: Principal = viewer, window: int = Query(default=86400, ge=300,
                                                                   le=30 * 86400)) -> dict:
        return await run(store.topology, p.namespace, window)

    # -- operations ------------------------------------------------------

    @app.get("/v1/overview")
    async def overview(p: Principal = viewer, window: int = Query(default=3600, ge=300,
                                                                   le=7 * 86400)) -> dict:
        bucket = max(60, window // 60)
        counts, stats, depth, workers, approvals = await asyncio.gather(
            run(store.counts, p.namespace),
            run(store.stats, p.namespace, window, bucket),
            run(store.queue_depth, p.namespace),
            run(store.workers, 120),
            run(store.open_waits, p.namespace, "approval", 500),
        )
        return {"counts": counts, "stats": stats, "queues": depth, "workers": workers,
                "open_approvals": len(approvals)}

    @app.get("/v1/workers")
    async def list_workers(p: Principal = viewer) -> dict:
        now = time.time()
        items = await run(store.workers, 3600)
        for w in items:
            w["healthy"] = now - w["heartbeat_at"] < 60
        return {"items": items, "queues": await run(store.queue_depth, p.namespace)}

    # -- keys and namespaces ---------------------------------------------

    @app.get("/v1/keys")
    async def list_keys(p: Principal = admin) -> dict:
        return {"items": await run(store.keys, p.namespace)}

    @app.post("/v1/keys", status_code=201)
    async def add_key(body: KeyRequest, p: Principal = admin) -> dict:
        key = await run(create_key, store, p.namespace, body.name, body.role)
        return {"key": key, "id": key.split("_")[1], "namespace": p.namespace,
                "role": body.role, "name": body.name}

    @app.delete("/v1/keys/{key_id}")
    async def revoke_key(key_id: str, p: Principal = admin) -> dict:
        if key_id == p.key_id:
            raise HTTPException(400, "you can't revoke the key you're using")
        scope = None if p.role == "owner" else p.namespace
        if not await run(store.revoke_key, key_id, scope):
            raise HTTPException(404, "no such key")
        return {"ok": True}

    @app.get("/v1/namespaces")
    async def list_namespaces(p: Principal = viewer) -> dict:
        items = await run(store.namespaces)
        if p.role != "owner":
            items = [n for n in items if n["name"] == p.namespace]
        return {"items": items}

    @app.post("/v1/namespaces", status_code=201)
    async def add_namespace(body: NamespaceRequest, p: Principal = owner) -> dict:
        if not await run(store.add_namespace, body.name):
            raise HTTPException(409, "namespace exists")
        return {"name": body.name}

    # -- prometheus --------------------------------------------------------

    @app.get("/metrics", include_in_schema=False)
    async def metrics(request: Request) -> PlainTextResponse:
        if metrics_token is not None:
            given = request.headers.get("authorization", "").removeprefix("Bearer ")
            if not hmac.compare_digest(given, metrics_token):
                raise HTTPException(401, "metrics token required")
        lines = [
            "# HELP conclave_workflows Runs by namespace and status.",
            "# TYPE conclave_workflows gauge",
        ]
        for ns in await run(store.namespaces):
            for status, n in (await run(store.counts, ns["name"])).items():
                labels = f'namespace="{ns["name"]}",status="{status}"'
                lines.append(f"conclave_workflows{{{labels}}} {n}")
        lines += ["# HELP conclave_backlog Runnable runs no worker has claimed yet.",
                  "# TYPE conclave_backlog gauge"]
        for name, n in (await run(store.queue_depth)).items():
            lines.append(f'conclave_backlog{{workflow="{name}"}} {n}')
        workers = await run(store.workers, 60)
        lines += ["# HELP conclave_workers Workers that heartbeated in the last minute.",
                  "# TYPE conclave_workers gauge", f"conclave_workers {len(workers)}",
                  "# HELP conclave_worker_active Runs in flight per worker.",
                  "# TYPE conclave_worker_active gauge"]
        for w in workers:
            lines.append(f'conclave_worker_active{{worker="{w["id"]}"}} {w["active"]}')
        return PlainTextResponse("\n".join(lines) + "\n")

    return app


def app_from_env() -> FastAPI:
    """For `uvicorn conclave.server:app_from_env --factory`."""
    store = Store.open(os.environ.get("CONCLAVE_DATABASE_URL", "conclave.db"))
    return build_app(
        store,
        bootstrap_key=os.environ.get("CONCLAVE_BOOTSTRAP_KEY"),
        max_backlog=int(os.environ.get("CONCLAVE_MAX_BACKLOG", "100000")),
        metrics_token=os.environ.get("CONCLAVE_METRICS_TOKEN"),
    )

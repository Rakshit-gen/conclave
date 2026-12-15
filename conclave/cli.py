"""The `conclave` command.

Three commands touch the database directly, because they run before there's
an API to talk to: `server`, `worker`, and `keys create`. Everything else
goes through the HTTP API, configured by CONCLAVE_URL (default
http://127.0.0.1:8233) and CONCLAVE_API_KEY.
"""

from __future__ import annotations

import asyncio
import importlib
import json
import os
import signal
import sys
import time
from datetime import UTC, datetime
from typing import Any

import httpx
import typer

app = typer.Typer(help="Run and inspect Conclave workflows.", no_args_is_help=True,
                  add_completion=False)
keys_app = typer.Typer(help="Manage API keys.", no_args_is_help=True)
agents_app = typer.Typer(help="Register and inspect A2A agents.", no_args_is_help=True)
app.add_typer(keys_app, name="keys")
app.add_typer(agents_app, name="agents")

DB_HELP = "Database URL: postgresql://... or a SQLite file path. Env: CONCLAVE_DATABASE_URL."


def _db(db: str | None) -> str:
    return db or os.environ.get("CONCLAVE_DATABASE_URL") or "conclave.db"


KEY_FILE = os.path.join(os.environ.get("XDG_CONFIG_HOME") or os.path.expanduser("~/.config"),
                        "conclave", "dev-key")


def _saved_key() -> str | None:
    try:
        with open(KEY_FILE) as f:
            return f.read().strip() or None
    except OSError:
        return None


def _api() -> httpx.Client:
    url = os.environ.get("CONCLAVE_URL", "http://127.0.0.1:8233")
    key = os.environ.get("CONCLAVE_API_KEY")
    if not key and url.startswith(("http://127.0.0.1", "http://localhost")):
        key = _saved_key()  # written by `conclave dev`
    if not key:
        typer.echo("set CONCLAVE_API_KEY (create one with `conclave keys create`)", err=True)
        raise typer.Exit(2)
    return httpx.Client(base_url=url, headers={"Authorization": f"Bearer {key}"}, timeout=30)


def _call(method: str, path: str, **kwargs: Any) -> Any:
    with _api() as client:
        try:
            response = client.request(method, path, **kwargs)
        except httpx.TransportError as exc:
            typer.echo(f"can't reach {client.base_url}: {exc}", err=True)
            raise typer.Exit(1) from exc
    if response.status_code >= 400:
        try:
            detail = response.json().get("detail", response.text)
        except ValueError:
            detail = response.text
        typer.echo(f"error {response.status_code}: {detail}", err=True)
        raise typer.Exit(1)
    return response.json()


def _ago(ts: float | None) -> str:
    if ts is None:
        return "-"
    delta = time.time() - ts
    if delta < 0:
        return f"in {_dur(-delta)}"
    return f"{_dur(delta)} ago"


def _dur(seconds: float) -> str:
    if seconds < 1:
        return f"{seconds * 1000:.0f}ms"
    if seconds < 120:
        return f"{seconds:.1f}s"
    if seconds < 7200:
        return f"{seconds / 60:.0f}m"
    return f"{seconds / 3600:.1f}h"


def _table(rows: list[list[str]], header: list[str]) -> None:
    widths = [max(len(str(r[i])) for r in [header, *rows]) for i in range(len(header))]
    for row in [header, *rows]:
        typer.echo("  ".join(str(c).ljust(w) for c, w in zip(row, widths, strict=True)).rstrip())


def _parse(text: str | None) -> Any:
    if text is None:
        return None
    try:
        return json.loads(text)
    except json.JSONDecodeError:
        return text


# -- processes ---------------------------------------------------------------


@app.command()
def server(
    db: str = typer.Option(None, help=DB_HELP),
    host: str = typer.Option("127.0.0.1", envvar="CONCLAVE_HOST"),
    port: int = typer.Option(8233, envvar="PORT"),
) -> None:
    """Run the HTTP API."""
    import uvicorn

    from .core.store import Store
    from .server import build_app

    api = build_app(
        Store.open(_db(db)),
        bootstrap_key=os.environ.get("CONCLAVE_BOOTSTRAP_KEY"),
        max_backlog=int(os.environ.get("CONCLAVE_MAX_BACKLOG", "100000")),
        metrics_token=os.environ.get("CONCLAVE_METRICS_TOKEN"),
    )
    uvicorn.run(api, host=host, port=port, log_level="info", proxy_headers=True)


@app.command()
def worker(
    target: str = typer.Argument(..., help="module:attribute of your Engine (app.flows:engine)"),
    db: str = typer.Option(None, help=DB_HELP),
    concurrency: int = typer.Option(32, help="Runs in flight at once."),
    lease: float = typer.Option(30.0, help="Seconds a run stays owned without a heartbeat."),
) -> None:
    """Run a worker for the workflows registered on an Engine."""
    from .core.engine import Worker

    engine = _load_engine(target)
    if db:
        from .core.store import Store

        engine.store = Store.open(db)
    w = Worker(engine, concurrency=concurrency, lease=lease)
    typer.echo(f"worker {w.id}: {', '.join(w.names) or '(no workflows registered)'}")

    async def main() -> None:
        loop = asyncio.get_running_loop()
        for sig in (signal.SIGINT, signal.SIGTERM):
            loop.add_signal_handler(sig, w.stop)
        await w.run()

    asyncio.run(main())


def _load_engine(target: str):
    from .core.engine import Engine

    sys.path.insert(0, os.getcwd())
    module_name, _, attr = target.partition(":")
    engine = getattr(importlib.import_module(module_name), attr or "engine")
    if not isinstance(engine, Engine):
        typer.echo(f"{target} is a {type(engine).__name__}, not an Engine", err=True)
        raise typer.Exit(2)
    return engine


@app.command()
def dev(
    target: str = typer.Argument("conclave.demo:engine",
                                 help="module:attribute of your Engine. Default: a demo workflow."),
    db: str = typer.Option(None, help=DB_HELP),
    port: int = typer.Option(8233, envvar="PORT"),
) -> None:
    """Run the API and a worker in one process, on SQLite unless you say otherwise.

    Creates an owner key the first time and saves it where the other
    commands find it, so `conclave start` and `conclave approvals` work
    straight away in another terminal."""
    import uvicorn

    from .core.engine import Worker
    from .core.store import Store
    from .server import build_app, create_key, hash_secret

    url = _db(db)
    os.environ.setdefault("CONCLAVE_DATABASE_URL", url)
    store = Store.open(url)

    key = _saved_key()
    parts = key.split("_", 2) if key else []
    row = store.key(parts[1]) if len(parts) == 3 else None
    if row is None or row["secret_hash"] != hash_secret(parts[2]):
        key = create_key(store, "default", "dev", "owner")
        os.makedirs(os.path.dirname(KEY_FILE), exist_ok=True)
        fd = os.open(KEY_FILE, os.O_WRONLY | os.O_CREAT | os.O_TRUNC, 0o600)
        with os.fdopen(fd, "w") as f:
            f.write(key)

    engine = _load_engine(target)
    engine.store = Store.open(url)  # its own connection, as a separate worker would have
    w = Worker(engine, concurrency=16, lease=10)
    server = uvicorn.Server(uvicorn.Config(build_app(store), host="127.0.0.1", port=port,
                                           log_level="warning"))
    typer.echo(f"""conclave dev: API on http://127.0.0.1:{port}, database {url}
workflows: {', '.join(w.names) or '(none registered)'}
key (also saved to {KEY_FILE}): {key}

in another terminal:
  conclave start greet --input '"Ada"'    then: conclave approvals
""")

    async def main() -> None:
        work = asyncio.create_task(w.run())
        try:
            await server.serve()
        finally:
            w.stop()
            await work

    asyncio.run(main())


@keys_app.command("create")
def keys_create(
    name: str = typer.Option(..., help="Who or what uses this key."),
    role: str = typer.Option("operator", help="viewer, operator, admin or owner"),
    namespace: str = typer.Option("default"),
    db: str = typer.Option(None, help=DB_HELP),
) -> None:
    """Create an API key directly in the database and print it once."""
    from .core.store import Store
    from .server import create_key

    typer.echo(create_key(Store.open(_db(db)), namespace, name, role))


@keys_app.command("ls")
def keys_ls() -> None:
    items = _call("GET", "/v1/keys")["items"]
    _table([[k["id"], k["name"], k["role"], _ago(k["last_used_at"])] for k in items],
           ["ID", "NAME", "ROLE", "LAST USED"])


@keys_app.command("revoke")
def keys_revoke(key_id: str) -> None:
    _call("DELETE", f"/v1/keys/{key_id}")
    typer.echo(f"revoked {key_id}")


# -- workflows ---------------------------------------------------------------


@app.command("ls")
def list_runs(
    status: str = typer.Option(None, help="pending, running, suspended, blocked, completed, ..."),
    name: str = typer.Option(None, help="Only this workflow type."),
    limit: int = 30,
) -> None:
    """Recent runs, newest first."""
    params = {k: v for k, v in {"status": status, "name": name, "limit": limit}.items() if v}
    items = _call("GET", "/v1/workflows", params=params)["items"]
    _table([[w["id"], w["name"], w["status"], _ago(w["updated_at"])] for w in items],
           ["ID", "WORKFLOW", "STATUS", "UPDATED"])


@app.command()
def start(
    name: str,
    input_: str = typer.Option(None, "--input", help="JSON input (or a plain string)."),
    id_: str = typer.Option(None, "--id", help="Run id. Defaults to a UUID."),
) -> None:
    """Start a run."""
    body = {"name": name, "input": _parse(input_)}
    if id_:
        body["id"] = id_
    typer.echo(_call("POST", "/v1/workflows", json=body)["id"])


@app.command()
def show(workflow_id: str) -> None:
    """A run's status and its timeline of durable calls."""
    data = _call("GET", f"/v1/workflows/{workflow_id}/timeline")
    w = data["workflow"]
    typer.echo(f"{w['id']}  {w['name']}  {w['status']}")
    created = datetime.fromtimestamp(w["created_at"], UTC).isoformat(timespec="seconds")
    typer.echo(f"started {created}, updated {_ago(w['updated_at'])}")
    if w["error"]:
        typer.echo(f"error: {w['error']}")
    typer.echo("")
    rows = []
    for s in data["spans"]:
        extra = f"{s['attempts']} attempts" if s["attempts"] > 1 else ""
        if s["errors"] and s["status"] != "completed":
            extra = s["errors"][-1][:60]
        rows.append([s["cid"], s["kind"], s["name"], s["status"], _dur(s["duration"]), extra])
    if rows:
        _table(rows, ["CID", "KIND", "NAME", "STATUS", "TOOK", ""])
    if w["status"] == "completed":
        typer.echo("\nresult: " + json.dumps(w["result"], indent=2))


@app.command()
def events(workflow_id: str) -> None:
    """Every event in a run's log, in order."""
    for e in _call("GET", f"/v1/workflows/{workflow_id}/events")["items"]:
        at = datetime.fromtimestamp(e["recorded_at"], UTC).isoformat(timespec="milliseconds")
        typer.echo(f"{e['seq']:>4}  {at}  {e['type']:<20} {e['cid'] or '-':<8} "
                   f"{json.dumps(e['data'])}")


@app.command("signal")
def signal_cmd(workflow_id: str, name: str,
               payload: str = typer.Option(None, help="JSON payload (or a plain string).")) -> None:
    """Send a signal to a run."""
    _call("POST", f"/v1/workflows/{workflow_id}/signals",
          json={"name": name, "payload": _parse(payload)})
    typer.echo("sent")


@app.command()
def approve(workflow_id: str, name: str, reject: bool = False,
            comment: str = typer.Option(None)) -> None:
    """Approve (or --reject) an open approval."""
    _call("POST", f"/v1/approvals/{workflow_id}/{name}",
          json={"approved": not reject, "comment": comment})
    typer.echo("rejected" if reject else "approved")


@app.command()
def approvals() -> None:
    """Open approvals, oldest first."""
    items = _call("GET", "/v1/approvals")["items"]
    _table([[a["workflow_id"], a["name"], (a["meta"] or {}).get("prompt", ""),
             _ago(a["created_at"])] for a in items],
           ["WORKFLOW", "NAME", "PROMPT", "OPENED"])


@app.command()
def cancel(workflow_id: str) -> None:
    _call("POST", f"/v1/workflows/{workflow_id}/cancel")
    typer.echo("cancel requested")


@app.command()
def retry(workflow_id: str) -> None:
    """Re-queue a blocked run after deploying a fix."""
    _call("POST", f"/v1/workflows/{workflow_id}/retry")
    typer.echo("re-queued")


@app.command()
def workers() -> None:
    """Workers and their load."""
    data = _call("GET", "/v1/workers")
    _table([[w["id"], f"{w['active']}/{w['concurrency']}", "ok" if w["healthy"] else "stale",
             _ago(w["heartbeat_at"]), ",".join(w["workflows"])] for w in data["items"]],
           ["WORKER", "LOAD", "HEALTH", "HEARTBEAT", "WORKFLOWS"])
    if data["queues"]:
        typer.echo("\nbacklog: " + ", ".join(f"{k}={v}" for k, v in data["queues"].items()))


# -- agents ------------------------------------------------------------------


@agents_app.command("ls")
def agents_ls() -> None:
    items = _call("GET", "/v1/agents")["items"]
    _table([[a["name"], a["url"], "up" if a["healthy"] else "down", ",".join(a["tags"])]
            for a in items], ["NAME", "URL", "HEALTH", "SKILLS"])


@agents_app.command("add")
def agents_add(url: str) -> None:
    card = _call("POST", "/v1/agents", json={"url": url})
    typer.echo(f"registered {card['name']}")


@agents_app.command("card")
def agents_card(url: str) -> None:
    """Fetch and print an agent's card directly from the agent."""
    response = httpx.get(f"{url.rstrip('/')}/.well-known/agent-card.json", timeout=10)
    response.raise_for_status()
    typer.echo(json.dumps(response.json(), indent=2))


if __name__ == "__main__":
    app()

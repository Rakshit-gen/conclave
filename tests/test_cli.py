"""The CLI against a real server on a real port."""

import asyncio
import socket
import threading
import time

import pytest
import uvicorn
from typer.testing import CliRunner

from conclave import Engine, Store, Worker, approval, step
from conclave.cli import app
from conclave.server import build_app, create_key

runner = CliRunner()


def _port() -> int:
    with socket.socket() as s:
        s.bind(("127.0.0.1", 0))
        return s.getsockname()[1]


@pytest.fixture
def env(tmp_path):
    db = tmp_path / "c.db"
    store = Store.open(db)
    key = create_key(store, "default", "tester", "owner")
    port = _port()
    server = uvicorn.Server(uvicorn.Config(build_app(store), port=port, log_level="warning"))
    thread = threading.Thread(target=server.run, daemon=True)
    thread.start()
    while not server.started:
        time.sleep(0.01)
    yield {"CONCLAVE_URL": f"http://127.0.0.1:{port}", "CONCLAVE_API_KEY": key, "db": db,
           "store": store}
    server.should_exit = True
    thread.join()


def cli(env, *args):
    result = runner.invoke(app, list(args), env={k: v for k, v in env.items()
                                                 if k.startswith("CONCLAVE")})
    return result


def test_start_show_approve_round_trip(env):
    engine = Engine(env["store"])

    @engine.workflow()
    async def release(inp):
        await step(lambda: "built", name="build")
        d = await approval("prod", prompt=f"Release {inp}?")
        return d.approved

    started = cli(env, "start", "release", "--input", '"v2"', "--id", "r1")
    assert started.exit_code == 0, started.output
    assert started.output.strip() == "r1"
    asyncio.run(Worker(engine).drain())

    shown = cli(env, "show", "r1")
    assert "suspended" in shown.output and "build" in shown.output and "prod" in shown.output
    assert "Release v2?" in cli(env, "approvals").output
    assert cli(env, "approve", "r1", "prod", "--comment", "ok").output.strip() == "approved"
    asyncio.run(Worker(engine).drain())

    listed = cli(env, "ls")
    assert "r1" in listed.output and "completed" in listed.output
    assert "WORKFLOW_COMPLETED" in cli(env, "events", "r1").output


def test_errors_are_readable(env):
    missing = cli(env, "show", "nope")
    assert missing.exit_code == 1 and "404" in missing.output
    bad_key = runner.invoke(app, ["ls"], env={"CONCLAVE_URL": env["CONCLAVE_URL"],
                                              "CONCLAVE_API_KEY": "ck_x_y"})
    assert bad_key.exit_code == 1 and "401" in bad_key.output


def test_keys_create_writes_to_the_database(env):
    out = runner.invoke(app, ["keys", "create", "--name", "ci", "--role", "viewer",
                              "--db", str(env["db"])])
    assert out.exit_code == 0 and out.output.startswith("ck_")
    assert "ci" in cli(env, "keys", "ls").output


def test_local_commands_fall_back_to_the_key_conclave_dev_saved(env, tmp_path, monkeypatch):
    import conclave.cli as cli

    saved = tmp_path / "dev-key"
    saved.write_text(env["CONCLAVE_API_KEY"])
    monkeypatch.setattr(cli, "KEY_FILE", str(saved))
    result = runner.invoke(app, ["ls"], env={"CONCLAVE_URL": env["CONCLAVE_URL"],
                                             "CONCLAVE_API_KEY": ""})
    assert result.exit_code == 0, result.output

    # never sent to a remote server
    result = runner.invoke(app, ["ls"], env={"CONCLAVE_URL": "https://example.invalid",
                                             "CONCLAVE_API_KEY": ""})
    assert result.exit_code == 2
    assert "CONCLAVE_API_KEY" in result.output

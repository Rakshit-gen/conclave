"""Drives the three-agent pipeline demo end to end.

    python -m examples.pipeline.run start "distributed consensus"
    python -m examples.pipeline.run status
    python -m examples.pipeline.run approve
    python -m examples.pipeline.run stop

To watch crash recovery:

    python -m examples.pipeline.run start "distributed consensus" --crash-after write
    # the worker dies with exit code 137 right after "write" is recorded
    python -m examples.pipeline.run resume
    # a new worker waits out the dead one's lease, replays research and write
    # from the log without calling those agents again, and stops at the approval
    python -m examples.pipeline.run approve
"""

from __future__ import annotations

import argparse
import asyncio
import json
import os
import shutil
import signal
import subprocess
import sys
import time
from pathlib import Path

import httpx

from conclave import Worker

from .config import PORTS
from .workflow import RESEARCHER_URL, REVIEWER_URL, WRITER_URL, engine

REPO_ROOT = Path(__file__).resolve().parents[2]
RUN_DIR = Path(__file__).parent / ".run"
PIDS_PATH = RUN_DIR / "agents.json"
WORKFLOW_ID = "pipeline-demo"
LEASE = 2.0  # short, so `resume` after a crash doesn't sit around for long


async def _wait_ready(url: str, timeout: float = 10.0) -> None:
    deadline = time.monotonic() + timeout
    async with httpx.AsyncClient() as client:
        while time.monotonic() < deadline:
            try:
                response = await client.get(f"{url}/.well-known/agent-card.json")
                if response.status_code == 200:
                    return
            except httpx.TransportError:
                pass
            await asyncio.sleep(0.1)
    raise RuntimeError(f"agent at {url} did not become ready within {timeout}s")


def _spawn_agents() -> None:
    RUN_DIR.mkdir(exist_ok=True)
    pids = {}
    for name, port in PORTS.items():
        with (RUN_DIR / f"{name}.log").open("w") as log_file:
            proc = subprocess.Popen(  # noqa: S603 - fixed argv, no shell
                [sys.executable, "-m", "examples.pipeline.serve", name, str(port)],
                cwd=REPO_ROOT,
                stdout=log_file,
                stderr=log_file,
                stdin=subprocess.DEVNULL,
                start_new_session=True,
            )
        pids[name] = proc.pid
    PIDS_PATH.write_text(json.dumps(pids))


async def _report() -> None:
    row = await engine.get(WORKFLOW_ID)
    print(f"status: {row.status}")
    if row.status == "suspended":
        waits = engine.store.open_waits("default")
        for w in waits:
            print(f"waiting on: {w['name']} ({w['kind']})")
    elif row.status == "completed":
        print(json.dumps(row.result, indent=2))
    elif row.error:
        print(f"error: {row.error}")


async def _work() -> None:
    """Drive the run until it settles, waiting out a dead worker's lease."""
    worker = Worker(engine, lease=LEASE)
    deadline = time.monotonic() + LEASE + 20
    while time.monotonic() < deadline:
        await worker.drain()
        row = await engine.get(WORKFLOW_ID)
        if row.status != "running":
            return
        print(f"run is leased by a worker that's gone; waiting for its {LEASE}s lease to lapse")
        await asyncio.sleep(row.lease_expires - time.time() + 0.05)


async def _cmd_start(topic: str, crash_after: str | None) -> None:
    _cmd_reset()
    RUN_DIR.mkdir(exist_ok=True)
    _spawn_agents()
    await asyncio.gather(*(_wait_ready(u) for u in (RESEARCHER_URL, WRITER_URL, REVIEWER_URL)))
    if crash_after:
        os.environ["CONCLAVE_CRASH_AFTER"] = crash_after
        print(f"starting {topic!r} (the worker will die right after {crash_after!r})", flush=True)
    else:
        print(f"starting {topic!r}")
    await engine.start("pipeline", {"topic": topic}, id=WORKFLOW_ID)
    await _work()
    await _report()


async def _cmd_resume() -> None:
    await _work()
    await _report()


async def _cmd_approve(reject: bool) -> None:
    await engine.decide(WORKFLOW_ID, "approve_draft", approved=not reject, by="demo-user")
    await _work()
    await _report()


def _cmd_stop() -> None:
    if not PIDS_PATH.exists():
        return
    for name, pid in json.loads(PIDS_PATH.read_text()).items():
        try:
            os.kill(pid, signal.SIGTERM)
            print(f"stopped {name} (pid {pid})")
        except ProcessLookupError:
            pass
    PIDS_PATH.unlink()


def _cmd_reset() -> None:
    _cmd_stop()
    if os.environ.get("CONCLAVE_DATABASE_URL"):
        return  # someone else's database: don't wipe it
    engine.store.close()
    if RUN_DIR.exists():
        shutil.rmtree(RUN_DIR)
    RUN_DIR.mkdir()
    engine.store = type(engine.store).open(RUN_DIR / "conclave.db")


def main() -> None:
    parser = argparse.ArgumentParser(prog="python -m examples.pipeline.run")
    sub = parser.add_subparsers(dest="command", required=True)
    start_p = sub.add_parser("start", help="spawn the three agents and start a run")
    start_p.add_argument("topic")
    start_p.add_argument("--crash-after", choices=["research", "write"], default=None,
                         help="kill the worker right after this step is recorded")
    sub.add_parser("status", help="print the run's status")
    sub.add_parser("resume", help="start a fresh worker on the run")
    approve_p = sub.add_parser("approve", help="approve the draft")
    approve_p.add_argument("--reject", action="store_true")
    sub.add_parser("stop", help="stop the three agent processes")
    sub.add_parser("reset", help="stop agents and delete all demo state")

    args = parser.parse_args()
    match args.command:
        case "start":
            asyncio.run(_cmd_start(args.topic, args.crash_after))
        case "status":
            asyncio.run(_report())
        case "resume":
            asyncio.run(_cmd_resume())
        case "approve":
            asyncio.run(_cmd_approve(args.reject))
        case "stop":
            _cmd_stop()
        case "reset":
            _cmd_reset()


if __name__ == "__main__":
    main()

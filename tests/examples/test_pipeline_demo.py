"""Runs `examples.pipeline.run` the way the README tells a person to: real
agent processes, a worker that dies with exit code 137 mid-run, and a fresh
process that finishes the job from the database."""

from __future__ import annotations

import subprocess
import sys
from pathlib import Path

import httpx

from examples.pipeline.config import PORTS

REPO_ROOT = Path(__file__).resolve().parents[2]


def _run(*args: str, timeout: float = 40.0) -> subprocess.CompletedProcess:
    return subprocess.run(
        [sys.executable, "-m", "examples.pipeline.run", *args],
        cwd=REPO_ROOT, capture_output=True, text=True, timeout=timeout,
    )


def test_pipeline_survives_a_worker_crash_between_two_delegations():
    try:
        crashed = _run("start", "durable execution", "--crash-after", "write")
        assert crashed.returncode == 137, crashed.stdout + crashed.stderr

        resumed = _run("resume")
        assert "status: suspended" in resumed.stdout, resumed.stdout + resumed.stderr
        assert "approve_draft (approval)" in resumed.stdout

        approved = _run("approve")
        assert "status: completed" in approved.stdout, approved.stdout + approved.stderr
        assert "Durable execution has a well-documented history" in approved.stdout

        # Each agent did its part exactly once, crash or not.
        for name, port in PORTS.items():
            tasks = httpx.get(f"http://127.0.0.1:{port}/tasks").json()["tasks"]
            assert len(tasks) == 1, (name, tasks)
    finally:
        _run("stop")

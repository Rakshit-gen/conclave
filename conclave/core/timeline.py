"""Turns a run's event log into spans: one per durable call, with when it
started, when it settled, how many attempts it took, and how it ended. The
dashboard's timeline and `conclave timeline` both read this."""

from __future__ import annotations

from typing import Any

from .events import Event, EventType


def timeline(events: list[Event], now: float) -> list[dict[str, Any]]:
    spans: dict[str, dict[str, Any]] = {}
    for e in events:
        if e.cid is None:
            continue
        span = spans.get(e.cid)
        if span is None:
            kind = "wait" if e.type == EventType.WAIT_STARTED else "step"
            if kind == "wait":
                kind = e.data.get("kind", "signal")
            start = e.data.get("started_at", e.recorded_at)
            span = spans[e.cid] = {
                "cid": e.cid, "name": e.data.get("name"), "kind": kind, "start": start,
                "end": None, "status": "open", "attempts": 0, "errors": [], "first_seq": e.seq,
            }
        match e.type:
            case EventType.STEP_COMPLETED:
                span.update(end=e.recorded_at, status="completed", attempts=e.data["attempt"])
            case EventType.STEP_FAILED:
                span.update(end=e.recorded_at, status="failed", attempts=e.data["attempt"])
                span["errors"].append(e.data["error"])
            case EventType.STEP_ATTEMPT_FAILED:
                span.update(status="retrying", attempts=e.data["attempt"],
                            retry_at=e.data["retry_at"])
                span["errors"].append(e.data["error"])
            case EventType.WAIT_STARTED:
                span.update(timeout_at=e.data.get("timeout_at"), meta=e.data.get("meta"))
            case EventType.SIGNAL_RECEIVED:
                span.update(end=e.recorded_at, status="completed", payload=e.data.get("payload"))
            case EventType.WAIT_TIMED_OUT:
                span.update(end=e.recorded_at, status="timed_out")
    out = sorted(spans.values(), key=lambda s: (s["start"], s["first_seq"]))
    for span in out:
        span["duration"] = (span["end"] or now) - span["start"]
        if span["kind"] == "timer" and span["status"] == "timed_out":
            span["status"] = "completed"  # a sleep that ran out finished normally
    return out

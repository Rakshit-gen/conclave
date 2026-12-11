"""What a workflow's history is made of.

Every durable call a workflow makes gets a command id (`cid`) when it is
called, derived from where it sits in the code, not from when it finished.
Events about that call carry the cid, and replay looks them up by cid. That
is what lets parallel branches finish in any order on the first run and still
replay correctly.
"""

from __future__ import annotations

from dataclasses import dataclass
from enum import StrEnum
from typing import Any


class EventType(StrEnum):
    WORKFLOW_STARTED = "WORKFLOW_STARTED"
    STEP_COMPLETED = "STEP_COMPLETED"
    STEP_ATTEMPT_FAILED = "STEP_ATTEMPT_FAILED"
    STEP_FAILED = "STEP_FAILED"
    WAIT_STARTED = "WAIT_STARTED"
    SIGNAL_RECEIVED = "SIGNAL_RECEIVED"
    WAIT_TIMED_OUT = "WAIT_TIMED_OUT"
    WORKFLOW_COMPLETED = "WORKFLOW_COMPLETED"
    WORKFLOW_FAILED = "WORKFLOW_FAILED"
    WORKFLOW_CANCELED = "WORKFLOW_CANCELED"


@dataclass(frozen=True, slots=True)
class Event:
    workflow_id: str
    seq: int
    type: EventType
    data: dict[str, Any]
    recorded_at: float
    cid: str | None = None

    def as_dict(self) -> dict[str, Any]:
        return {
            "seq": self.seq,
            "type": self.type.value,
            "cid": self.cid,
            "data": self.data,
            "recorded_at": self.recorded_at,
        }

"""Research, write, wait for a human, review.

Each delegation is one durable step and the approval is a durable wait. Kill
the worker at any point and the next one carries on from the last recorded
step without sending any agent the same work twice.
"""

from __future__ import annotations

import os
from pathlib import Path

from conclave import Engine, approval
from conclave.orchestrator import delegate, text_of

from .config import PORTS

RESEARCHER_URL = f"http://127.0.0.1:{PORTS['researcher']}"
WRITER_URL = f"http://127.0.0.1:{PORTS['writer']}"
REVIEWER_URL = f"http://127.0.0.1:{PORTS['reviewer']}"

_default_db = Path(__file__).parent / ".run" / "conclave.db"
_default_db.parent.mkdir(exist_ok=True)
engine = Engine(os.environ.get("CONCLAVE_DATABASE_URL", str(_default_db)))


def _maybe_crash_after(step_name: str) -> None:
    """Demo hook: with CONCLAVE_CRASH_AFTER=<step>, the process dies right
    after that step is recorded, the same way `kill -9` would end it."""
    if os.environ.get("CONCLAVE_CRASH_AFTER") == step_name:
        os._exit(137)


@engine.workflow("pipeline")
async def pipeline(input_: dict) -> dict:
    topic = input_["topic"]

    bullets = text_of(await delegate(RESEARCHER_URL, topic, name="research", poll=0.05))
    _maybe_crash_after("research")

    draft = text_of(await delegate(WRITER_URL, bullets, name="write", poll=0.05))
    _maybe_crash_after("write")

    decision = await approval("approve_draft", prompt="Publish this draft?",
                              context={"draft": draft})
    if not decision.approved:
        return {"topic": topic, "draft": draft, "published": False}

    final = text_of(await delegate(REVIEWER_URL, draft, name="review", poll=0.05))
    return {"topic": topic, "bullets": bullets, "draft": draft, "final": final,
            "published": True, "approved_by": decision.by}

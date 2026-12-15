"""The workflow `conclave dev` runs when you don't name your own: a step that
fails now and then and is retried, then a human approval.

    conclave start greet --input '"Ada"'
    conclave approvals
    conclave approve <id> send
"""

import os
import random

from conclave import Engine, RetryPolicy, approval, step

engine = Engine(os.environ.get("CONCLAVE_DATABASE_URL", "conclave.db"))


def compose(name: str) -> str:
    if random.random() < 0.3:
        raise ConnectionError("the model API timed out")  # retried with backoff
    return f"Hello, {name}. Your workflow survived."


@engine.workflow()
async def greet(name: str) -> dict:
    text = await step(compose, name, retry=RetryPolicy(max_attempts=5, initial_interval=0.5))
    decision = await approval("send", prompt=f"Send this greeting? {text!r}")
    if decision.approved:
        await step(print, text, name="send")
    return {"text": text, "sent": decision.approved}

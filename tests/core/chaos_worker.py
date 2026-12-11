"""A worker process for the chaos test. Each workflow runs three steps; each
step appends a line to an effects file before returning, so the test can
count how many times every side effect really ran."""

import asyncio
import os
import sys

from conclave import Engine, Worker, gather, step

url, effects_path = sys.argv[1], sys.argv[2]
engine = Engine(url)


def effect(tag: str) -> str:
    with open(effects_path, "a") as f:
        f.write(f"{tag}\n")
    return tag


async def slow_effect(tag: str) -> str:
    await asyncio.sleep(0.2)
    return effect(tag)


@engine.workflow()
async def chaos(n):
    a = await step(slow_effect, f"{n}:a", name="a")
    b, c = await gather(
        step(slow_effect, f"{n}:b", name="b"),
        step(slow_effect, f"{n}:c", name="c"),
    )
    return [a, b, c]


worker = Worker(engine, concurrency=8, lease=float(os.environ.get("LEASE", "1.0")), poll=0.02)
asyncio.run(worker.run())

"""Property tests: random workflow shapes, random timing, random flakiness.

Hypothesis builds a program out of sequential steps, `gather` branches
(nested), and signal waits. Each step sleeps a random few milliseconds, so
branches finish in a different order from drive to drive, and some steps fail
a random number of times before succeeding. Signals are sent at random points
between drives, sometimes before the workflow reaches the wait.

Whatever happens, the run must finish with the result the program describes,
and every step's effect must have succeeded exactly once.
"""

from __future__ import annotations

import asyncio
import collections
import random

from hypothesis import HealthCheck, given, settings
from hypothesis import strategies as st

from conclave import Engine, RetryPolicy, Store, Worker, gather, step, wait_for_signal

leaf = st.one_of(
    st.tuples(st.just("step"), st.integers(0, 2)),  # (kind, failures before success)
    st.tuples(st.just("wait"), st.integers(0, 0)),
)
program = st.recursive(
    st.lists(leaf, min_size=1, max_size=4),
    lambda inner: st.lists(
        st.one_of(leaf, st.tuples(st.just("gather"), st.lists(inner, min_size=2, max_size=3))),
        min_size=1, max_size=4,
    ),
    max_leaves=12,
)


def expected(prog, path="r"):
    out = []
    for i, (kind, arg) in enumerate(prog):
        here = f"{path}.{i}"
        if kind == "gather":
            out.append([expected(b, f"{here}.{j}") for j, b in enumerate(arg)])
        else:
            out.append(here)
    return out


def signals_in(prog, path="r"):
    for i, (kind, arg) in enumerate(prog):
        here = f"{path}.{i}"
        if kind == "wait":
            yield here
        elif kind == "gather":
            for j, b in enumerate(arg):
                yield from signals_in(b, f"{here}.{j}")


@settings(max_examples=60, deadline=None,
          suppress_health_check=[HealthCheck.function_scoped_fixture])
@given(prog=program, seed=st.integers(0, 2**32))
def test_random_programs_replay_correctly(tmp_path_factory, prog, seed):
    asyncio.run(_check(tmp_path_factory.mktemp("p") / "c.db", prog, seed))


async def _check(db, prog, seed):
    rng = random.Random(seed)
    store = Store.open(db)
    engine = Engine(store)
    successes = collections.Counter()
    failures_left = {}

    async def effect(tag, failures):
        await asyncio.sleep(rng.random() * 0.003)
        left = failures_left.setdefault(tag, failures)
        if left:
            failures_left[tag] = left - 1
            raise ConnectionError(f"{tag} flaked")
        successes[tag] += 1
        return tag

    async def interpret(p, path):
        out = []
        for i, (kind, arg) in enumerate(p):
            here = f"{path}.{i}"
            if kind == "step":
                out.append(await step(effect, here, arg, name=here,
                                      retry=RetryPolicy(max_attempts=3, initial_interval=0.001)))
            elif kind == "wait":
                out.append(await wait_for_signal(here))
            else:
                out.append(await gather(*(interpret(b, f"{here}.{j}")
                                          for j, b in enumerate(arg))))
        return out

    @engine.workflow()
    async def prop(_):
        return await interpret(prog, "r")

    wid = await engine.start("prop")
    pending = list(signals_in(prog))
    rng.shuffle(pending)
    for _ in range(200):
        await Worker(engine).drain()
        row = await engine.get(wid)
        if row.status != "suspended" and row.status != "pending":
            break
        if pending:
            await engine.signal(wid, pending[0], pending[0])
            pending.pop(0)
    store.close()
    assert row.status == "completed", (row.status, row.error)
    assert row.result == expected(prog)
    assert set(successes.values()) <= {1}

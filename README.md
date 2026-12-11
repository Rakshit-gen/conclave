# Conclave

Conclave runs long-lived AI agent workflows durably on Postgres. A workflow
is an ordinary async Python function. Conclave records the outcome of every
step it takes, so when a worker crashes, gets redeployed or is killed, another
worker picks the run up at the last recorded step instead of starting over or
calling your agents twice.

It is built for the things agent pipelines actually do: call other agents over
the [A2A protocol](https://github.com/a2aproject/A2A), wait hours for a person
to approve something, retry a flaky model API, and fan work out in parallel.
There is no separate orchestration server to run. You need Postgres and the
`conclave` package.

```python
from conclave import Engine, approval, gather, step
from conclave.orchestrator import delegate, text_of

engine = Engine("postgresql://localhost/app")

@engine.workflow()
async def launch_post(topic: str) -> dict:
    notes = text_of(await delegate(skill="research", message=topic))
    draft, image = await gather(
        delegate(skill="writing", message=notes),
        step(render_cover_image, topic),
    )
    decision = await approval("publish", prompt="Publish this post?",
                              context={"draft": text_of(draft)}, timeout=86400)
    if decision.approved:
        await step(publish, text_of(draft), image)
    return {"published": decision.approved, "by": decision.by}
```

Start it from anywhere that can reach the database or the API:

```python
await engine.start("launch_post", "durable execution", id="post-42")
```

and run workers wherever you like:

```bash
conclave worker myapp.flows:engine --concurrency 64
```

## Getting started

```bash
pip install "conclave[postgres] @ git+https://github.com/Rakshit-gen/conclave"
createdb conclave

export CONCLAVE_DATABASE_URL=postgresql://localhost/conclave
conclave keys create --name me --role owner   # prints ck_..., shown once
conclave server                                # API on :8233, docs at /docs
conclave worker examples.quickstart:engine     # in another terminal
```

It isn't on PyPI: the `conclave` name there belongs to an unrelated
project, so install from GitHub as above, or `pip install -e ".[dev]"` from a
checkout.

SQLite works too (`CONCLAVE_DATABASE_URL=conclave.db`) for local development
and tests. It's the same schema and the same code paths, but with one writer
at a time.

With the server running, point the CLI at it:

```bash
export CONCLAVE_API_KEY=ck_...
conclave start greet --input '"Ada"'
conclave ls
conclave show <id>          # status plus a timeline of every step and wait
conclave approvals          # open human decisions
conclave approve <id> publish --comment "looks good"
```

## The demo: three agents, one crash

`examples/pipeline/` runs Researcher, then Writer, then a human approval,
then Reviewer. Each agent is its own OS process serving A2A on a localhost
port.

```bash
python -m examples.pipeline.run start "distributed consensus"
python -m examples.pipeline.run status    # suspended, waiting on approve_draft
python -m examples.pipeline.run approve   # completed, prints the final draft
python -m examples.pipeline.run stop      # stops the three agent processes
```

To watch it recover from a crash:

```bash
python -m examples.pipeline.run start "distributed consensus" --crash-after write
echo $?    # 137: the worker died right after "write" was saved, like kill -9

python -m examples.pipeline.run resume
# The new worker waits out the dead one's 2s lease, replays "research" and
# "write" from the log without calling either agent again, and stops at the
# approval.

python -m examples.pipeline.run approve
```

`tests/examples/test_pipeline_demo.py` runs this sequence as a subprocess test
and checks that each agent received exactly one task.

The demo agents transform strings instead of calling a model. The demo is
there to prove the orchestration layer, and a real LLM would only add cost and
flaky tests. Swap a handler in `examples/pipeline/agents.py` for a model call
and nothing else changes.

## How it works

**Replay.** Each time a worker drives a run, it calls your function from the
top. Every durable call (`step`, `wait_for_signal`, `approval`, `sleep`,
`child`, `delegate`) first checks the run's event log. If the call already
completed, it returns the recorded result immediately. The first call without
a record is where the run actually is: it executes, and its result is written
before the function continues. Temporal, Restate and DBOS work the same way,
and the same rule follows: workflow code must make the same durable calls in
the same order every time. Read the clock with `conclave.now()`, generate ids
with `conclave.uuid()`, and keep I/O inside steps.

**Command ids, not log positions.** Each durable call gets an id from where
it sits in the code (`3`, or `4.1/0` for the first call in the second branch
of the fifth call's `gather`), and replay looks records up by that id. That
is what lets `gather` branches finish in a different order on every run. If
you use plain `asyncio.gather` around durable calls, Conclave blocks the run
with an error that points you at `conclave.gather`. In 0.1, that same pattern
failed runs on their next replay.

**Leases and fencing.** Workers claim runnable runs with
`SELECT ... FOR UPDATE SKIP LOCKED`, take a lease (30s by default, renewed
every 10s), and bump a fence token. Every write a worker makes checks that
token under a row lock. If a worker stalls past its lease and another worker
takes the run, the stale one's next write fails with `LeaseLost` instead of
interleaving with the new owner. `tests/core/test_concurrency.py` kills worker
processes with SIGKILL every 100ms while they run 150 workflows. Every run
still completes once, and every step has exactly one recorded result.

**At-least-once steps.** If a process dies after a step's side effect but
before its result is written, the step runs again. That window can't be
closed from the inside, so Conclave gives you a key to close it from the
outside: `idempotency_key()` inside a step returns an id that stays the same
across retries and replays. Pass it to your payment API, or anything else
that deduplicates. `delegate()` uses it as the A2A `messageId`, and Conclave's
own A2A server returns the existing task when a message id repeats, so a
retried delegation doesn't make an agent do the work twice.

**Signals, approvals and timers.** Signals are buffered in a table, so one
sent before the workflow reaches `wait_for_signal` is kept for it instead of
lost. A run waiting on a signal holds no worker slot. Sending the signal
wakes it, but only if it's waiting on that name. `approval()` is a signal with
a prompt, assignees and an optional timeout, listed in `GET /v1/approvals`
and in the dashboard inbox. `sleep()` is a timer stored as a row, which
survives restarts.

**Retries.** Steps retry with exponential backoff and jitter (3 attempts by
default; configure it with `RetryPolicy`). Every failed attempt is recorded,
so the timeline shows what went wrong on each try. A backoff longer than 5
seconds releases the worker and comes back through the queue.

**Code changes under running workflows.** If the code no longer matches a
run's history, the run moves to `blocked` rather than `failed`, because its
history is still valid. Fix the code (or gate the change with
`get_version`), deploy, and `conclave retry <id>`.

**Cancellation** reaches a step that's running (its task is cancelled), any
agent task it delegated (Conclave sends `tasks/{id}:cancel`), and child
workflows.

## Agents and A2A

`conclave.a2a` is a from-scratch implementation of A2A v1.0 with all three
bindings (HTTP+JSON, JSON-RPC 2.0, gRPC) sharing one task runner. Use it to
expose your own agents:

```python
from conclave.a2a import AgentServer
server = AgentServer(card, handler)   # handler: Message -> list[Part]
# server.app is a FastAPI app
```

and `delegate()` to call any A2A agent from a workflow, by URL or by skill
from the registry (`conclave agents add <url>`). Push notification webhooks
are delivered off the task's critical path, retried, and refused if they
resolve to private or link-local addresses. `docs/a2a-spec-notes.md` maps the
spec to the code field by field.

## Benchmarks

Conclave and DBOS Transact on the same local Postgres 14 (Apple M4, default
Postgres settings), with no-op steps so the numbers measure engine overhead
only. Each figure is the median of 3 runs, and every run completed all of
its workflows. Measured 2026-12-11.

| Workload (4 worker processes) | Conclave steady steps/s | DBOS steady steps/s | Conclave p99 run latency | DBOS p99 run latency |
|---|---:|---:|---:|---:|
| 5000 runs × 5 steps, 64 in flight each | 6,515 | 1,685 | 4.0s | 15.5s |
| 5000 runs × 5 steps, 128 in flight each | 6,455 | 1,758 | 3.9s | 15.2s |
| 2000 runs × 20 steps, 128 in flight each | 10,019 | 1,653 | 4.5s | 25.3s |

```bash
CONCLAVE_BENCH_PG=postgresql://localhost sh bench/run.sh
```

These are local, synthetic numbers, not production figures.
[`bench/README.md`](bench/README.md) covers the setup, the DBOS tuning I
tried, the run-to-run spread, and what isn't covered (Temporal and Restate
weren't benchmarked).

## What it doesn't do (yet)

- The SDK is Python only.
- Throughput is bounded by Postgres. Every step is one small transaction, so
  plan on thousands of steps per second on one primary, not millions.
  Agent steps usually take seconds, so this rarely matters, but it's the
  ceiling.
- Each drive replays the run's history from the top. That's cheap at
  agent-sized histories (hundreds of steps); a run with 100k steps should
  split itself into child workflows.
- Dashboard login is by API key. There's no SSO or user accounts.
- OAuth2, OIDC and mTLS security schemes on A2A agents are modeled but not
  enforced; API key and Bearer are.

## Development

```bash
python -m venv .venv && . .venv/bin/activate
pip install -e ".[dev]"
createdb conclave_test
CONCLAVE_TEST_POSTGRES=postgresql://localhost/conclave_test pytest -q
ruff check .
```

The engine tests run against both SQLite and Postgres. Without
`CONCLAVE_TEST_POSTGRES` set, the Postgres half is skipped. The suite includes
a SIGKILL chaos test, a Hypothesis property test that generates random
workflow shapes with random timing and failures, and an end-to-end test of
`examples/pipeline` with real agent processes and a worker that dies mid-run.

`docs/audit-2026-12.md` is the audit that started the 0.2 rewrite: what was
broken in 0.1, with reproductions.

## Layout

```
conclave/
  core/          engine, worker, replay, SQL store (Postgres + SQLite)
  a2a/           A2A protocol: models, REST/JSON-RPC/gRPC servers and clients
  orchestrator/  delegate() and the agent registry
  server.py      HTTP API for the dashboard, CLI and your services
  cli.py         the `conclave` command
examples/        runnable workflows, including the three-agent pipeline
```

## License

MIT

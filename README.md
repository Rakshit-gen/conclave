# Conclave

[![CI](https://github.com/Rakshit-gen/conclave/actions/workflows/ci.yml/badge.svg)](https://github.com/Rakshit-gen/conclave/actions/workflows/ci.yml)
[![License: MIT](https://img.shields.io/badge/license-MIT-blue.svg)](LICENSE)
![Python 3.11+](https://img.shields.io/badge/python-3.11%2B-blue.svg)

Durable workflows for AI agents, on Postgres.

**[Website](https://conclave-bice-tau.vercel.app)** · [Docs](https://conclave-bice-tau.vercel.app/docs) · [How it works](https://conclave-bice-tau.vercel.app/docs/how-it-works) · [Benchmarks](#benchmarks)

You write a workflow as a normal async Python function. Conclave saves the result of every step. If a worker crashes, is redeployed or gets killed, another worker continues the run from the last saved step. Nothing starts over, and no agent gets called twice.

There is no orchestration server to run. All you need is Postgres and the `conclave` package.

## Benchmarks

Conclave against [DBOS Transact](https://github.com/dbos-inc/dbos-transact-py), the other durable-execution library that keeps everything in Postgres. Same machine, same Postgres server, same workload: a backlog of workflows made of no-op steps, drained by 4 worker processes. Because the steps do nothing, this measures engine overhead only: claiming runs, recording each step and replaying.

<p align="center"><img src="bench/chart.svg" alt="Steady steps per second. 5,000 runs of 5 steps at 64 in flight: Conclave 6,515, DBOS 1,685. At 128 in flight: Conclave 6,455, DBOS 1,758. 2,000 runs of 20 steps: Conclave 10,019, DBOS 1,653." width="860"></p>

| Workload (4 workers) | Conclave steps/s | DBOS steps/s | Conclave p50 / p99 run time | DBOS p50 / p99 run time |
|---|---:|---:|---:|---:|
| 5000 runs × 5 steps, 64 in flight each | **6,515** | 1,685 | 2.2s / 4.0s | 8.1s / 15.5s |
| 5000 runs × 5 steps, 128 in flight each | **6,455** | 1,758 | 2.2s / 3.9s | 8.6s / 15.2s |
| 2000 runs × 20 steps, 128 in flight each | **10,019** | 1,653 | 2.4s / 4.5s | 14.6s / 25.3s |

With steps that wait like a model or API call (2000 runs × 5 steps, 4 workers × 128 in flight, so at most 512 steps run at once):

| Each step waits | Conclave steps/s | DBOS steps/s | Most possible (512 ÷ wait) | Conclave p99 | DBOS p99 |
|---|---:|---:|---:|---:|---:|
| 20 ms | **4,796** | 1,139 | 25,600 | 2.5s | 10.6s |
| 100 ms | **4,029** | 1,108 | 5,120 | 2.9s | 10.9s |

At 100 ms a step, Conclave kept 79% of the possible rate busy and DBOS 22%. At 20 ms neither comes close, so both are limited by the engine there.

**Recovering from a crash.** One worker holds 100 runs and is SIGKILLed at a random moment between lease renewals. A second worker is already running. The table shows how long each run waited before its next step started on the new worker:

| Lease | Wait after the kill (all runs, 3 kills) | Steps that ran twice |
|---|---:|---:|
| 30 s (default) | 25.4s to 27.5s | 1 per run at most |
| 10 s | 7.9s to 8.4s | 1 per run at most |
| 3 s | 2.3s to 3.1s | 1 per run at most |

All 900 runs finished. The only step that ran twice was the one in flight when the worker died, whose result was never saved; no saved step ran again. The wait is the lease minus the time since the last renewal, so a shorter lease means faster recovery at the cost of more renewal writes (one per run every lease ÷ 3). [`bench/recovery_bench.py`](bench/recovery_bench.py) has the method.

What the numbers say:

- On no-op steps Conclave finished 3.7× to 6.1× more steps per second, and the gap grows with longer workflows. With 20 or 100 ms steps it was 3.6× to 4.2×.
- A typical run (p50) finished in 16.5% to 27% of the time it took on DBOS.
- Every run of both engines completed all of its workflows.

What they don't say:

- They are local and synthetic: Apple M4, Postgres 14 with default settings, medians of 3 runs, with up to 19% spread between runs for Conclave and 23% for DBOS.
- Steps that take a second or more cap both engines at about (workers × in flight) steps per second, so the engine stops mattering. These numbers show the ceiling, not production throughput.
- DBOS was tuned (pool of 20, 10 ms queue polling instead of its 1 s default). Temporal and Restate run as separate servers and weren't benchmarked.

[`bench/README.md`](bench/README.md) has the setup, every metric's definition, the DBOS tuning and why Conclave is faster here. Every individual run is in [`bench/results.jsonl`](bench/results.jsonl) and [`bench/recovery.jsonl`](bench/recovery.jsonl), and the chart is drawn from that file by [`bench/chart.py`](bench/chart.py). To reproduce (about 30 minutes, all cores busy):

```bash
CONCLAVE_BENCH_PG=postgresql://localhost sh bench/run.sh
```

## Features

- **Crash-safe runs.** Every step's result is stored. A restarted run replays from the log instead of redoing work.
- **Agent-to-agent calls.** Call other agents over the [A2A protocol](https://github.com/a2aproject/A2A) with `delegate()`, by URL or by skill.
- **Human approvals.** A run can wait hours or days for a person to approve, without holding a worker.
- **Retries.** Flaky model APIs are retried with exponential backoff and jitter, and every failed attempt is recorded.
- **Parallel work.** Fan out with `conclave.gather` and branches may finish in any order.
- **Timers and signals.** `sleep()` and `wait_for_signal()` survive restarts.
- **One dependency.** Postgres in production, SQLite for local development, same code paths.
- **HTTP API, CLI and dashboard** for starting runs, inspecting timelines and answering approvals.

![A suspended run in the console, waiting on an approval, with its step timeline](docs/console.png)

## Quick start

Install the `conclave` command (server, worker and CLI) with one line:

```bash
curl -fsSL https://conclave-bice-tau.vercel.app/install | sh
```

It uses uv, pipx or a Python 3.11+ virtualenv, whichever you have, and puts `conclave` in `~/.local/bin`. The site and operator console install the same way, as `conclave-web` (needs Node 20.9+):

```bash
curl -fsSL https://conclave-bice-tau.vercel.app/install | sh -s web
```

Set `CONCLAVE_REF` to pin a branch, tag or commit. To use pip directly instead (the `conclave` name on PyPI belongs to an unrelated project, so it comes from GitHub):

```bash
pip install "conclave[postgres] @ git+https://github.com/Rakshit-gen/conclave"
```

Then run it:

```bash
conclave dev
```

That starts the API and a worker in one process on a local SQLite file, with a demo workflow, and saves an owner key where the other commands find it. In another terminal:

```bash
conclave start greet --input '"Ada"'
conclave approvals
conclave approve <id> send
```

For Postgres and your own workflows, run the server and workers separately:

```bash
createdb conclave
export CONCLAVE_DATABASE_URL=postgresql://localhost/conclave
conclave keys create --name me --role owner   # prints ck_..., shown once
conclave server                               # API on :8233, docs at /docs
conclave worker app.flows:engine              # in another terminal: your Engine
```

SQLite uses the same schema and code paths as Postgres, with one writer at a time.

## Example

A workflow that asks a research agent for notes, writes a draft and renders a cover image in parallel, waits for a human to approve, then publishes:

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

Run workers wherever you like:

```bash
conclave worker myapp.flows:engine --concurrency 64
```

## CLI

| Command | What it does |
|---|---|
| `conclave server` | Start the HTTP API (port 8233, docs at `/docs`) |
| `conclave worker <module>:<engine>` | Start a worker for the workflows on that engine |
| `conclave workers` | List connected workers |
| `conclave start <workflow> --input <json>` | Start a run |
| `conclave ls` | List runs |
| `conclave show <id>` | Status plus a timeline of every step and wait |
| `conclave events <id>` | The run's raw event log |
| `conclave signal <id> <name> --payload <json>` | Send a signal to a run |
| `conclave approvals` | List open human decisions |
| `conclave approve <id> <name> [--reject] [--comment <text>]` | Approve or reject a pending decision |
| `conclave cancel <id>` | Cancel a run, its running step, delegated agent tasks and child runs |
| `conclave retry <id>` | Retry a blocked run after a code fix |
| `conclave keys create\|ls\|revoke` | Manage API keys |
| `conclave agents add\|ls\|card` | Register, list or inspect A2A agents |

## Demo: three agents, one crash

`examples/pipeline/` runs a Researcher, then a Writer, then a human approval, then a Reviewer. Each agent is its own OS process serving A2A on a localhost port.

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
python -m examples.pipeline.run approve
```

On `resume`, the new worker waits out the dead worker's 2-second lease. It then replays `research` and `write` from the log without calling either agent again, and stops at the approval.

`tests/examples/test_pipeline_demo.py` runs this sequence as a subprocess test and checks that each agent received exactly one task.

The demo agents transform strings instead of calling a model. The point is to prove the orchestration layer, and a real LLM would only add cost and flaky tests. To use a model, swap a handler in `examples/pipeline/agents.py`; nothing else changes.

## How it works

### Replay

Each time a worker drives a run, it calls your function from the top. Every durable call (`step`, `wait_for_signal`, `approval`, `sleep`, `child`, `delegate`) first checks the run's event log:

- If the call already completed, it returns the recorded result immediately.
- The first call without a record is where the run actually is. It executes, and its result is saved before the function continues.

Temporal, Restate and DBOS work the same way, and the same rule applies: **workflow code must make the same durable calls in the same order every time.** In practice:

- read the clock with `conclave.now()`
- generate ids with `conclave.uuid()`
- keep I/O inside steps

### Command ids

Each durable call gets an id from where it sits in the code, such as `3`, or `4.1/0` for the first call in the second branch of the fifth call's `gather`. Replay looks records up by that id, which is what lets `gather` branches finish in a different order on every run.

If you wrap durable calls in plain `asyncio.gather`, Conclave blocks the run with an error pointing you to `conclave.gather`. (In 0.1, that pattern failed runs on their next replay.)

### Leases and fencing

Workers claim runnable runs with `SELECT ... FOR UPDATE SKIP LOCKED`, take a lease (30 s by default, renewed every 10 s), and bump a fence token. Every write checks that token under a row lock. If a worker stalls past its lease and another worker takes the run, the stale worker's next write fails with `LeaseLost` instead of interleaving with the new owner.

`tests/core/test_concurrency.py` SIGKILLs worker processes every 100 ms while they run 150 workflows. Every run still completes once, and every step has exactly one recorded result.

### At-least-once steps

If a process dies after a step's side effect but before its result is saved, the step runs again. That gap can't be closed from inside Conclave, so it gives you a key to close it from outside: `idempotency_key()` inside a step returns an id that stays the same across retries and replays. Pass it to your payment API, or anything else that deduplicates.

`delegate()` uses this key as the A2A `messageId`. Conclave's own A2A server returns the existing task when a message id repeats, so a retried delegation doesn't make an agent do the work twice.

### Signals, approvals and timers

- **Signals** are buffered in a table, so a signal sent before the workflow reaches `wait_for_signal` is kept for it. A run waiting on a signal holds no worker slot, and the signal wakes it only if it's waiting on that name.
- **Approvals** are signals with a prompt, assignees and an optional timeout. They're listed in `GET /v1/approvals` and in the dashboard inbox.
- **Timers** from `sleep()` are stored as rows and survive restarts.

### Retries

Steps retry with exponential backoff and jitter: 3 attempts by default, configurable with `RetryPolicy`. Every failed attempt is recorded, so the timeline shows what went wrong on each try. A backoff longer than 5 seconds releases the worker and comes back through the queue.

### Code changes under running workflows

If the code no longer matches a run's history, the run moves to `blocked` rather than `failed`, because its history is still valid. Fix the code (or gate the change with `get_version`), deploy, and run `conclave retry <id>`.

### Cancellation

Cancelling a run reaches a step that's running (its task is cancelled), any agent task it delegated (Conclave sends `tasks/{id}:cancel`), and child workflows.

## Agents and A2A

`conclave.a2a` is a from-scratch implementation of A2A v1.0 with all three bindings (HTTP+JSON, JSON-RPC 2.0 and gRPC) sharing one task runner.

Expose your own agent:

```python
from conclave.a2a import AgentServer
server = AgentServer(card, handler)   # handler: Message -> list[Part]
# server.app is a FastAPI app
```

Call any A2A agent from a workflow with `delegate()`, by URL or by skill from the registry (`conclave agents add <url>`).

Push-notification webhooks are delivered off the task's critical path, retried, and refused if they resolve to private or link-local addresses. [`docs/a2a-spec-notes.md`](docs/a2a-spec-notes.md) maps the spec to the code field by field.

## Limitations

- The SDK is Python only.
- Throughput is bounded by Postgres. Every step is one small transaction, so plan on thousands of steps per second on one primary, not millions. Agent steps usually take seconds, so this rarely matters, but it's the ceiling.
- Each drive replays the run's history from the top. That's cheap for agent-sized histories (hundreds of steps); a run with 100k steps should split itself into child workflows.
- Dashboard login is by API key. There's no SSO and there are no user accounts.
- OAuth2, OIDC and mTLS security schemes on A2A agents are modeled but not enforced; API key and Bearer are.

## Development

```bash
git clone https://github.com/Rakshit-gen/conclave && cd conclave
python -m venv .venv && . .venv/bin/activate
pip install -e ".[dev]"

createdb conclave_test
CONCLAVE_TEST_POSTGRES=postgresql://localhost/conclave_test pytest -q
ruff check .
```

The engine tests run against both SQLite and Postgres; without `CONCLAVE_TEST_POSTGRES` set, the Postgres half is skipped. The suite includes:

- a SIGKILL chaos test
- a Hypothesis property test that generates random workflow shapes with random timing and failures
- an end-to-end test of `examples/pipeline` with real agent processes and a worker that dies mid-run

CI runs ruff and the full suite against Postgres 16 on Python 3.11, 3.12 and 3.13.

[`docs/audit-2026-12.md`](docs/audit-2026-12.md) is the audit that started the 0.2 rewrite: what was broken in 0.1, with reproductions.

## Project layout

```
conclave/
  core/          engine, worker, replay, SQL store (Postgres + SQLite)
  a2a/           A2A protocol: models, REST/JSON-RPC/gRPC servers and clients
  orchestrator/  delegate() and the agent registry
  server.py      HTTP API for the dashboard, CLI and your services
  cli.py         the `conclave` command
examples/        runnable workflows, including the three-agent pipeline
bench/           Conclave vs DBOS benchmark scripts and results
web/             site, docs and operator console
docs/            A2A spec notes and the 0.2 audit
```

## License

[MIT](LICENSE)

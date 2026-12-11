---
title: Writing workflows
order: 3
---

# Writing workflows

A workflow is an async function registered on an `Engine`. Its input and
return value must be JSON-serializable.

```python
from conclave import Engine

engine = Engine("postgresql://localhost/app")   # or a path to a SQLite file

@engine.workflow()                 # registered as "fn_name"
async def onboard(user: dict) -> dict: ...

@engine.workflow("billing.close")  # or under an explicit name
async def close_month(month: str) -> None: ...
```

Workers run every workflow registered on the engine they're given:
`conclave worker app.flows:engine --concurrency 64`.

## Durable calls

All of these are `await`ed inside a workflow. Each one is recorded, and on
replay it returns its recorded result without running again.

| Call | What it does |
|---|---|
| `step(fn, *args, name=None, retry=None, timeout=None, **kwargs)` | Runs `fn` (sync or async) once and records its return value. Retries per `retry`. Use `name` when the function is a lambda. |
| `gather(*calls)` | Runs durable calls concurrently. Returns results in argument order. Raises the first failure in argument order after every branch settles. |
| `wait_for_signal(name, timeout=None)` | Suspends until a signal with that name arrives, then returns its payload. Raises `WaitTimeout` on timeout. |
| `approval(name, prompt=..., assignees=None, timeout=None, context=None)` | Suspends until someone decides. Returns a `Decision(approved, by, comment, timed_out)`. On timeout: `approved=False, timed_out=True`. |
| `sleep(seconds_or_timedelta)` | A durable timer. Releases the worker while it runs down. |
| `child(workflow_name, input, id=None)` | Starts another workflow and waits for its result. Raises `ChildFailed` if it fails or is canceled. |
| `delegate(agent=None, message, skill=None, ...)` | Sends a message to an A2A agent and waits for the task. See [Agents and A2A](/docs/agents). |
| `now()`, `uuid()` | The current time and a random id, recorded once and replayed as constants. |
| `get_version(change_id, max_supported=N)` | Records `N` the first time a run reaches it, and returns the recorded value after that. |

`idempotency_key()` is not awaited and only works inside a step. It returns
`namespace:run_id:call_id`, which stays the same across retries and replays.

## Retries

```python
from conclave import NonRetryable, RetryPolicy, step

policy = RetryPolicy(max_attempts=5, initial_interval=1.0, backoff=2.0,
                     max_interval=60.0, non_retryable=(ValueError,))
await step(charge_card, order, retry=policy)
```

The defaults are 3 attempts starting at 1 second. `NO_RETRY` is one attempt.
Raise `NonRetryable` from a step to fail it immediately. Once retries run out,
the workflow sees a `StepError` with `.type` and `.attempts`. Catch it to
compensate, or let it fail the run.

## Starting, signaling, canceling

From any Python process that can reach the database:

```python
run_id = await engine.start("onboard", {"email": "a@b.c"}, id="onboard-42")
await engine.signal(run_id, "documents_uploaded", {"count": 3})
await engine.decide(run_id, "manager_ok", approved=True, by="lee")
await engine.cancel(run_id)
await engine.retry(run_id)              # a blocked run, after a fix
result = await engine.result(run_id, timeout=60)
```

`start` raises `WorkflowExists` for an id that's already taken. Pass
`reuse=True` to get the existing id back instead, which makes HTTP handlers
idempotent. `delay=seconds` schedules the run for later.

Everything here is also available over the [HTTP API](/docs/api) and the CLI.

## Rules for workflow code

- Make the same durable calls in the same order for the same history. Branch
  on recorded values, not on the clock, randomness or environment variables.
- Put I/O in steps: HTTP calls, database writes, model calls, file reads.
- Use `conclave.gather`, not `asyncio.gather`, around durable calls.
- Steps can run more than once. Use `idempotency_key()` with APIs that
  deduplicate.

Breaking the first rule moves the run to `blocked`, with the call id where
replay diverged. Its history is kept, so it can resume once the code matches
again.

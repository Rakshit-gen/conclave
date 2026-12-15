---
title: How it works
order: 2
---

# How it works

A Conclave workflow is an ordinary async Python function. What makes it
durable is that every call that matters (a step, an agent call, an approval,
a timer) is written to Postgres before the function moves past it. If the
process dies, the next worker reads those rows back and carries on from the
first call that has no row. This page walks through how that works and where
its edges are.

## Following one run

Take a workflow that calls a research agent, writes a draft, then waits for
someone to approve publishing it:

```python
@engine.workflow()
async def launch_post(topic: str) -> dict:
    notes = await delegate(skill="research", message=topic)      # call 0
    draft = await step(write_draft, notes)                       # call 1
    decision = await approval("publish", prompt="Publish this?") # call 2
    if decision.approved:
        await step(publish, draft)                               # call 3
    return {"published": decision.approved}
```

Starting it inserts one row in `workflows` with status `pending` and a
`WORKFLOW_STARTED` event. Nothing runs yet.

A worker claims the run, calls `launch_post` and reaches call 0. There's no
record for it, so the worker sends the message to the agent and writes the
answer as `STEP_COMPLETED` for call 0. Call 1 goes the same way.

At call 2 the worker writes `WAIT_STARTED`, sets the run to `suspended`,
releases it and moves on to other work. The run now costs nothing: it's a
row in a table, and it can stay like that for three days.

When someone approves, from the console, the CLI or the HTTP API, the
decision is written as `SIGNAL_RECEIVED` and the run goes back to `pending`.
Whichever worker claims it next calls `launch_post` from the top again. Calls
0 and 1 find their records and return the saved values straight away, so the
agent isn't asked twice and the draft isn't rewritten. Call 2 finds the
decision. Call 3 has no record, so it actually runs. Then the run is
`completed`.

That's the whole model: the function is rerun from the top every time a
worker picks up the run, and the event log decides which calls are real and
which are replayed.

## Replay

Every durable call (`step`, `delegate`, `approval`, `wait_for_signal`,
`sleep`, `child`) first looks for its own record in the run's event log. If
it finds one, it returns the recorded result without doing anything. The
first call without a record is where the run really is: it runs, its result
is written, and only then does the function continue.

Temporal, Restate and DBOS work the same way, and the same rule comes with
it: workflow code has to make the same durable calls in the same order every
time it runs. In practice that means:

- Read the clock with `await conclave.now()` and make ids with
  `await conclave.uuid()`. Both are recorded, so a replay sees the same value.
- Put network calls, file writes and anything random inside a `step`.
- Plain Python in between (string building, `if`, loops over recorded
  values) is fine. It runs again on every replay, so keep it cheap.

## Call ids

Each durable call gets an id from where it sits in the code: `3` for the
fourth call, or `4.1/0` for the first call inside the second branch of the
fifth call's `gather`. Replay finds records by this id, not by their position
in the log.

That's what lets `gather` branches finish in any order. If branch 2 finishes
before branch 0 on the first run, the log has them in that order. On replay
each branch still finds its own record.

Plain `asyncio.gather` around durable calls would hand out ids in whatever
order the tasks happened to start, so Conclave stops the run with an error
that points you to `conclave.gather` instead of guessing.

## Leases and fencing

Workers find work with `SELECT ... FOR UPDATE SKIP LOCKED`, so two workers
polling at the same moment never pick the same run. Claiming a run does
three things: it sets the worker as owner, starts a lease (30 seconds by
default, renewed every 10 by a heartbeat) and adds one to the run's fence
token.

On Postgres every event is written by a single statement that checks the
fence token, advances the run's sequence number and inserts the event. That
matters when a worker stalls instead of dying. Say worker 1 holds fence 4,
then freezes for a minute in a long GC pause. Its lease runs out, worker 2
claims the run with fence 5 and carries on. When worker 1 wakes up and tries
to write, its statement matches no row because the fence moved. It stops with
`LeaseLost` and leaves the run alone, so the two never write over each other.

`tests/core/test_concurrency.py` checks this the blunt way: it kills worker
processes with SIGKILL every 100ms while they run 150 workflows. Every run
completes exactly once and every step has exactly one recorded result.

## Steps run at least once

There's one gap no engine can close on its own. If a process dies after a
step has done its work (charged a card, sent an email) but before the result
is written, the step runs again on the next worker. The engine can't tell
"didn't happen" from "happened, but we never heard back".

Conclave gives you a key to close the gap from the other side.
`idempotency_key()`, called inside a step, returns an id that stays the same
across retries and replays of that step. Pass it to anything that
deduplicates on a key: Stripe, most payment APIs, or your own table with a
unique index.

`delegate()` does this for you. The A2A `messageId` it sends is
`<run>:<call>`, and Conclave's A2A server returns the existing task when it
sees a message id it already has. A resent agent call gets the first task
back instead of starting the work again.

## Signals, approvals and timers

Signals go into their own table first, so a signal that arrives before the
workflow reaches `wait_for_signal` is kept and picked up later. A run that's
waiting holds no worker slot and no lease. A signal wakes it only if it's
waiting on that signal's name; anything else stays buffered.

`approval()` is a signal with a prompt, a list of assignees and an optional
timeout. It's what fills the console's inbox and `conclave approvals`. If the
timeout passes with no answer, `decision.timed_out` is true and the workflow
decides what to do, often escalating or taking a safe default.

`sleep()` stores a timer as a row. The run is suspended until the timer is
due, so a sleep of a week survives any number of deploys and restarts in
between. It finishes with a `WAIT_TIMED_OUT` event.

## Retries

A step that raises is retried with exponential backoff and ±20% jitter, so a
burst of failures doesn't come back at the same instant. The default is 3
attempts. `RetryPolicy` sets the count, the first delay, the growth factor, the
longest delay, and which exception types aren't worth retrying.

Every failed attempt is written as `STEP_ATTEMPT_FAILED` with its error, so
the run's timeline shows what went wrong on each try and not just the last
one. Short waits happen inside the worker. A wait longer than 5 seconds
releases the run, and it comes back through the queue when the backoff is
over, so a flaky API doesn't tie up worker slots.

When the attempts run out, or the step raises `NonRetryable`, it records
`STEP_FAILED` and raises `StepError` inside your workflow, carrying the
original error type and the number of attempts. Catch it like any other
exception, or let it fail the run.

## When the code changes under a running run

Runs can live for days, and code gets deployed in the meantime. If a worker
replays a run and the code now makes a different call where the history has
a record (say you inserted a step before the approval), the history no longer
fits the code.

The run moves to `blocked`, not `failed`, because nothing in its history is
wrong. You can see why in the console. Fix the code or put the change behind
`get_version()`, deploy, and retry the run with `conclave retry <id>` or the
Retry button. It replays against the new code and continues.

## Cancellation

Canceling a run reaches everything it started: a step that's running has
its asyncio task cancelled, an agent task it delegated gets an A2A cancel,
and its child workflows are canceled too. The run ends with
`WORKFLOW_CANCELED`.

## Run statuses

| Status | What it means |
|---|---|
| `pending` | Ready to run; the next free worker will claim it |
| `running` | A worker holds the lease and is driving it |
| `suspended` | Waiting on a signal, an approval, a timer or a long retry backoff; holds no worker |
| `blocked` | The code no longer matches the history; waiting for a fix and a retry |
| `completed` | Returned a value |
| `failed` | Raised an exception the workflow didn't catch |
| `canceled` | Canceled from the console, the CLI or the API |

## Limits

- **Python only.** The SDK is Python. Other languages can start runs and
  answer approvals over HTTP, but they can't define workflows.
- **Postgres sets the ceiling.** Every step is one small transaction. On an
  M4 laptop with default Postgres settings that came to 6,000 to 10,000
  no-op steps per second ([benchmarks](/benchmarks)). Real agent steps take
  seconds each, so you'll rarely get near it, but it's there.
- **Long histories get slower.** Each time a worker picks up a run it
  replays the history from the top. That's quick at the hundreds of steps an
  agent workflow usually has. A run that would reach 100k steps should split
  the work into child workflows.
- **No SSO.** You log in to the console with an API key. There are no user
  accounts yet.

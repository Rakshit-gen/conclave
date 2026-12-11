---
title: How it works
order: 2
---

# How it works

## Replay

Each time a worker drives a run, it calls your function from the top. Every
durable call (`step`, `wait_for_signal`, `approval`, `sleep`, `child`,
`delegate`) first checks the run's event log. If the call already completed,
it returns the recorded result immediately. The first call without a record
is where the run actually is: it executes, and its result is written before
the function continues.

Temporal, Restate and DBOS work the same way, and the same rule follows:
workflow code must make the same durable calls in the same order every time.
Read the clock with `await conclave.now()`, generate ids with
`await conclave.uuid()`, and keep I/O inside steps.

## Call ids

Each durable call gets an id from where it sits in the code: `3` for the
fourth call, or `4.1/0` for the first call in the second branch of the fifth
call's `gather`. Replay looks records up by that id, not by position in the
log. That is what lets `gather` branches finish in a different order on every
run.

If you use plain `asyncio.gather` around durable calls, Conclave blocks the
run with an error that points you at `conclave.gather`.

## Leases and fencing

Workers claim runnable runs with `SELECT ... FOR UPDATE SKIP LOCKED`, take a
lease (30 seconds by default, renewed every 10), and bump the run's fence
token. On Postgres, every event is written by one statement that checks the
token, advances the run's sequence number and inserts the event. If a worker
stalls past its lease and another worker takes the run, the stale worker's
next write matches no row, and it stops with `LeaseLost` instead of
interleaving with the new owner.

`tests/core/test_concurrency.py` kills worker processes with SIGKILL every
100ms while they run 150 workflows. Every run completes once and every step
has exactly one recorded result.

## Steps are at-least-once

If a process dies after a step's side effect but before its result is
written, the step runs again. That gap can't be closed from inside the
engine, so Conclave gives you a key to close it from outside:
`idempotency_key()` inside a step returns an id that stays the same across
retries and replays. Pass it to your payment API, or anything else that
deduplicates. `delegate()` uses it as the A2A `messageId`, and Conclave's A2A
server returns the existing task when a message id repeats.

## Signals, approvals and timers

Signals are buffered in a table, so a signal sent before the workflow reaches
`wait_for_signal` is kept, not lost. A run waiting on a signal holds no worker
slot. Sending the signal wakes it, but only if it's waiting on that name.

`approval()` is a signal with a prompt, assignees and an optional timeout.
`sleep()` is a timer stored as a row, so it survives restarts.

## Retries

Steps retry with exponential backoff and ±20% jitter: 3 attempts by default,
configurable with `RetryPolicy`. Every failed attempt is recorded, so the
timeline shows what went wrong on each try. A backoff longer than 5 seconds
releases the worker and comes back through the queue.

## Code that changed under a running run

If the code no longer matches a run's history, the run moves to `blocked`
rather than `failed`, because its history is still valid. Fix the code,
deploy, and retry it (`conclave retry <id>` or the Retry button in the
console).

## Cancellation

Canceling a run reaches a step that's running (its asyncio task is
cancelled), any agent task it delegated (Conclave sends a cancel to the
agent), and its child workflows.

## Limits

- The SDK is Python only.
- Throughput is bounded by Postgres: every step is one small transaction. On
  an M4 laptop with default Postgres settings that was 6,000 to 10,000 no-op
  steps per second ([benchmarks](/benchmarks)).
- Each drive replays the run's history from the top. That's cheap at
  agent-sized histories (hundreds of steps). A run with 100k steps should
  split itself into child workflows.
- Console login is by API key. There's no SSO or user accounts.

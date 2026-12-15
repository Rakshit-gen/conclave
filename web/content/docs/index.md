---
title: Quickstart
order: 1
---

# Quickstart

You need Python 3.11 or newer. For anything beyond trying it out you also
need Postgres; SQLite works for local development.

## Install

```bash
curl -fsSL https://raw.githubusercontent.com/Rakshit-gen/conclave/main/install.sh | sh
```

That installs `conclave` into `~/.local/bin` using uv, pipx or a Python 3.11+ virtualenv. The console installs the same way as `conclave-web`, by adding `-s web` after `sh`. With pip instead:

```bash
pip install "conclave[postgres] @ git+https://github.com/Rakshit-gen/conclave"
```

Conclave isn't on PyPI. The `conclave` package there is an unrelated project.

## Try it in one command

```bash
conclave dev
```

This runs the API and a worker in one process on a local SQLite file, with a
demo workflow called `greet`, and saves an owner key where the other
commands find it. Try `conclave start greet --input '"Ada"'` and
`conclave approvals` in another terminal. Pass your own engine as
`conclave dev flows:engine`.

## Run the server and a worker

```bash
createdb conclave
export CONCLAVE_DATABASE_URL=postgresql://localhost/conclave

conclave keys create --name me --role owner   # prints ck_..., shown once
conclave server                                # HTTP API on :8233
```

The tables are created the first time anything opens the database.

Write a workflow in `flows.py`:

```python
import os
import random

from conclave import Engine, RetryPolicy, approval, step

engine = Engine(os.environ["CONCLAVE_DATABASE_URL"])


def compose(name: str) -> str:
    if random.random() < 0.3:
        raise ConnectionError("the model API timed out")  # retried with backoff
    return f"Hello, {name}."


@engine.workflow()
async def greet(name: str) -> dict:
    text = await step(compose, name, retry=RetryPolicy(max_attempts=5, initial_interval=0.5))
    decision = await approval("send", prompt=f"Send this greeting? {text!r}")
    if decision.approved:
        await step(print, text, name="send")
    return {"text": text, "sent": decision.approved}
```

and run a worker for it in another terminal:

```bash
conclave worker flows:engine
```

## Start a run and approve it

```bash
export CONCLAVE_API_KEY=ck_...      # the key from above
conclave start greet --input '"Ada"'
conclave show <id>                  # suspended, waiting on "send"
conclave approve <id> send
conclave show <id>                  # completed
```

Kill the worker at any point (Ctrl-C, or `kill -9`) and start it again. The
run picks up at the last recorded step.

## Use the console

Point the dashboard at your server by setting `CONCLAVE_API_URL` when you run
`web/` (see [Deploying](/docs/deploy)), log in with the key, and the run shows
up under Runs, with its approval in the Approvals inbox.

## Next

- [How it works](/docs/how-it-works): replay, leases, what "durable" means here
- [Writing workflows](/docs/workflows): every durable call and its options
- [Agents and A2A](/docs/agents): calling agents and exposing your own

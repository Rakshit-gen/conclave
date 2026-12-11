---
title: Deploying
order: 6
---

# Deploying

There are three parts: Postgres, the API server, and one or more workers that
import your workflow code. The repo's `Dockerfile` builds one image that runs
either.

## Environment

| Variable | Used by | Meaning |
|---|---|---|
| `CONCLAVE_DATABASE_URL` | server, worker | `postgresql://...` (or a SQLite path, for development) |
| `CONCLAVE_POOL_SIZE` | server, worker | Postgres connections per process, default 10 |
| `CONCLAVE_HOST`, `PORT` | server | bind address, default 127.0.0.1:8233 |
| `CONCLAVE_BOOTSTRAP_KEY` | server | `ck_<id>_<secret>` installed as an owner key if no keys exist |
| `CONCLAVE_MAX_BACKLOG` | server | refuse new runs with 429 past this many runnable runs, default 100000 |
| `CONCLAVE_METRICS_TOKEN` | server | require this bearer token on `/metrics` |

## Docker

```bash
docker build -t conclave .
docker run -e CONCLAVE_DATABASE_URL=... -p 8233:8233 conclave
docker run -e CONCLAVE_DATABASE_URL=... conclave conclave worker app.flows:engine
```

For your own workflows, build from this image and copy your code in, so the
worker can import it.

## Render

`render.yaml` in the repo defines Postgres, the API and a worker running the
quickstart workflow. Set `CONCLAVE_BOOTSTRAP_KEY` when Render asks. Health
checks use `/readyz`, which checks the database.

## The console

The console is the Next.js app in `web/`. It needs one variable:

```bash
CONCLAVE_API_URL=https://your-conclave-api.example.com
```

It proxies API calls through its own route handlers, so keys stay in an
httpOnly cookie and the browser never talks to the API directly. On Vercel,
set the project's root directory to `web`.

## Scaling

- Add workers for throughput. Each claims runs with `SKIP LOCKED`, so they
  never contend for the same run.
- Add API servers behind a load balancer; they share nothing but the
  database.
- Watch `conclave_backlog` in `/metrics`. If it keeps growing, add workers.
- Postgres is the ceiling. Each step is one small transaction.

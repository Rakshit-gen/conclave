---
title: HTTP API and CLI
order: 5
---

# HTTP API and CLI

Run the API with `conclave server`. It listens on 127.0.0.1:8233 by default;
set `CONCLAVE_HOST=0.0.0.0` and `PORT` in a container. The server keeps no
state of its own, so you can run several. Full OpenAPI docs are at `/docs`
on the server.

## Auth

Every request needs `Authorization: Bearer ck_<id>_<secret>`. Keys are stored
as SHA-256 hashes, and each belongs to one namespace.

| Role | Can |
|---|---|
| viewer | read runs, events, approvals, agents, workers, metrics |
| operator | also start, signal, cancel and retry runs, decide approvals, manage agents |
| admin | also create and revoke keys in its namespace |
| owner | also create namespaces, and act in any namespace via `X-Conclave-Namespace` |

The first owner key comes from `conclave keys create --role owner` (which
writes to the database directly), or from `CONCLAVE_BOOTSTRAP_KEY` when the
database has no keys yet.

## Endpoints

| Method and path | Role |
|---|---|
| `GET /v1/workflows?status=&name=&search=&before=&limit=` | viewer |
| `POST /v1/workflows` `{name, input, id?, delay?, reuse?}` (429 when the backlog is over `CONCLAVE_MAX_BACKLOG`) | operator |
| `GET /v1/workflows/{id}` (with open waits and children) | viewer |
| `GET /v1/workflows/{id}/events?after=` | viewer |
| `GET /v1/workflows/{id}/timeline` | viewer |
| `GET /v1/workflows/{id}/stream?after=` (server-sent events) | viewer |
| `POST /v1/workflows/{id}/signals` `{name, payload, dedup_key?}` | operator |
| `POST /v1/workflows/{id}/cancel`, `/retry` | operator |
| `GET /v1/approvals`; `POST /v1/approvals/{id}/{name}` `{approved, comment?}` | viewer; operator |
| `GET /v1/agents`; `POST /v1/agents` `{url}`; `POST /v1/agents/refresh`; `DELETE /v1/agents?url=` | viewer; operator |
| `GET /v1/calls?workflow_id=&agent_url=` | viewer |
| `GET /v1/topology?window=` | viewer |
| `GET /v1/overview?window=`, `GET /v1/workers` | viewer |
| `GET/POST /v1/keys`, `DELETE /v1/keys/{id}` | admin |
| `GET/POST /v1/namespaces` | viewer; owner |
| `GET /metrics` (Prometheus; set `CONCLAVE_METRICS_TOKEN` to require a bearer token) | none or token |

## CLI

The CLI talks to the API using `CONCLAVE_URL` (default
`http://127.0.0.1:8233`) and `CONCLAVE_API_KEY`:

```bash
conclave ls --status failed
conclave start greet --input '"Ada"' --id greet-1
conclave show greet-1        # status, waits and a timeline of every call
conclave events greet-1
conclave signal greet-1 documents_uploaded --payload '{"count": 3}'
conclave approvals
conclave approve greet-1 send --comment "ok"     # --reject to reject
conclave cancel greet-1
conclave retry greet-1
conclave workers
conclave agents ls | add <url> | card <url>
conclave keys ls | revoke <id>
```

`conclave server`, `conclave worker` and `conclave keys create` use the
database directly, through `CONCLAVE_DATABASE_URL` or `--db`.

"""Every engine test runs twice: once on SQLite and once on Postgres.

Postgres comes from CONCLAVE_TEST_POSTGRES (CI sets it). Locally, if that's
unset, the Postgres half is skipped rather than failing.
"""

from __future__ import annotations

import os

import pytest

from conclave import Engine, Store, Worker

PG_URL = os.environ.get("CONCLAVE_TEST_POSTGRES")
TABLES = (
    "workflows, events, signals, waits, workers, agents, a2a_calls, namespaces, api_keys"
)


@pytest.fixture(params=["sqlite", "postgres"])
def store(request, tmp_path):
    if request.param == "sqlite":
        s = Store.open(tmp_path / "conclave.db")
    else:
        if not PG_URL:
            pytest.skip("CONCLAVE_TEST_POSTGRES not set")
        s = Store.open(PG_URL)
        with s._tx() as cur:
            cur.execute(f"TRUNCATE {TABLES}")
    yield s
    s.close()


@pytest.fixture
def engine(store):
    return Engine(store)


@pytest.fixture
def worker(engine):
    return Worker(engine, lease=5.0)

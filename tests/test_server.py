import asyncio

import httpx
import pytest

from conclave import Engine, Store, Worker, approval, step
from conclave.server import build_app, create_key

BOOT = "ck_000000000000_bootstrapsecretbootstrapsecret"


@pytest.fixture
def store(tmp_path):
    s = Store.open(tmp_path / "c.db")
    yield s
    s.close()


@pytest.fixture
def app(store):
    return build_app(store, bootstrap_key=BOOT, max_backlog=5)


def client(app, key=BOOT, namespace=None):
    headers = {"Authorization": f"Bearer {key}"}
    if namespace:
        headers["X-Conclave-Namespace"] = namespace
    return httpx.AsyncClient(transport=httpx.ASGITransport(app=app), base_url="http://t",
                             headers=headers)


async def test_auth_is_required_and_checked(app):
    async with client(app, key="nope") as c:
        assert (await c.get("/v1/workflows")).status_code == 401
    async with client(app, key="ck_000000000000_wrongsecret") as c:
        assert (await c.get("/v1/workflows")).status_code == 401
    async with client(app) as c:
        me = (await c.get("/v1/me")).json()
        assert me["role"] == "owner" and me["namespace"] == "default"


async def test_roles_are_enforced(app, store):
    viewer = create_key(store, "default", "ci-dashboard", "viewer")
    async with client(app, viewer) as c:
        assert (await c.get("/v1/workflows")).status_code == 200
        r = await c.post("/v1/workflows", json={"name": "wf"})
        assert r.status_code == 403 and "operator" in r.json()["detail"]
        assert (await c.get("/v1/keys")).status_code == 403


async def test_namespaces_are_isolated(app, store):
    other = create_key(store, "team-b", "b-ops", "operator")
    async with client(app) as c:
        await c.post("/v1/workflows", json={"name": "wf", "id": "secret-run"})
    async with client(app, other) as c:
        assert (await c.get("/v1/workflows/secret-run")).status_code == 404
        assert (await c.get("/v1/workflows")).json()["items"] == []
        # a non-owner key can't hop namespaces with the header
        r = await c.get("/v1/workflows", headers={"X-Conclave-Namespace": "default"})
        assert r.json()["items"] == []
    async with client(app, namespace="team-b") as c:  # the owner can
        assert (await c.get("/v1/workflows")).json()["items"] == []


async def test_full_run_through_the_api(app, store):
    engine = Engine(store)

    @engine.workflow()
    async def deploy(inp):
        built = await step(lambda: f"build-{inp['sha']}", name="build")
        decision = await approval("prod", prompt=f"Ship {built}?")
        return {"built": built, "approved": decision.approved, "by": decision.by}

    worker = Worker(engine)
    async with client(app) as c:
        r = await c.post("/v1/workflows", json={"name": "deploy", "id": "d1",
                                                "input": {"sha": "abc"}})
        assert r.status_code == 201 and r.json()["status"] == "pending"
        again = await c.post("/v1/workflows", json={"name": "deploy", "id": "d1"})
        assert again.status_code == 409
        await worker.drain()

        approvals = (await c.get("/v1/approvals")).json()["items"]
        assert approvals[0]["meta"]["prompt"] == "Ship build-abc?"
        detail = (await c.get("/v1/workflows/d1")).json()
        assert detail["status"] == "suspended" and detail["waits"][0]["kind"] == "approval"

        r = await c.post("/v1/approvals/d1/prod", json={"approved": True, "comment": "go"})
        assert r.json()["by"] == "bootstrap"
        await worker.drain()

        assert (await c.get("/v1/workflows/d1")).json()["result"] == {
            "built": "build-abc", "approved": True, "by": "bootstrap"}
        spans = (await c.get("/v1/workflows/d1/timeline")).json()["spans"]
        assert [(s["name"], s["kind"], s["status"]) for s in spans] == [
            ("build", "step", "completed"), ("prod", "approval", "completed")]
        events = (await c.get("/v1/workflows/d1/events", params={"after": 2})).json()["items"]
        assert [e["seq"] for e in events] == [3, 4]
        overview = (await c.get("/v1/overview")).json()
        assert overview["counts"] == {"completed": 1}
        assert overview["stats"]["finished"] == 1
        assert (await c.post("/v1/approvals/d1/prod", json={"approved": True})).status_code == 404


async def test_signal_cancel_and_reserved_names(app, store):
    async with client(app) as c:
        await c.post("/v1/workflows", json={"name": "wf", "id": "w"})
        r = await c.post("/v1/workflows/w/signals", json={"name": "__child__:0"})
        assert r.status_code == 400
        assert (await c.post("/v1/workflows/w/signals", json={"name": "go"})).status_code == 202
        assert (await c.post("/v1/workflows/w/retry")).status_code == 409
        assert (await c.post("/v1/workflows/w/cancel")).status_code == 202
        assert (await c.post("/v1/workflows/nope/cancel")).status_code == 404


async def test_backlog_limit_pushes_back(app):
    async with client(app) as c:
        for _ in range(5):
            assert (await c.post("/v1/workflows", json={"name": "wf"})).status_code == 201
        await asyncio.sleep(1.1)  # let the backlog cache refresh
        r = await c.post("/v1/workflows", json={"name": "wf"})
        assert r.status_code == 429 and r.headers["retry-after"] == "5"


async def test_key_management(app, store):
    async with client(app) as c:
        made = (await c.post("/v1/keys", json={"name": "deployer", "role": "operator"})).json()
        assert made["key"].startswith("ck_")
        ids = [k["id"] for k in (await c.get("/v1/keys")).json()["items"]]
        assert made["id"] in ids
        assert "secret_hash" not in str((await c.get("/v1/keys")).json())
        assert (await c.delete(f"/v1/keys/{made['id']}")).status_code == 200
        assert (await c.delete("/v1/keys/000000000000")).status_code == 400
    async with client(app, made["key"]) as c:
        assert (await c.get("/v1/me")).status_code == 401


async def test_metrics(app, store):
    async with client(app) as c:
        await c.post("/v1/workflows", json={"name": "wf"})
    async with httpx.AsyncClient(transport=httpx.ASGITransport(app=app),
                                 base_url="http://t") as c:
        text = (await c.get("/metrics")).text
    assert 'conclave_workflows{namespace="default",status="pending"} 1' in text
    assert 'conclave_backlog{workflow="wf"} 1' in text


async def test_topology_counts_delegations_and_children(app, store):
    store.create("default", "p1", "research", None)
    store.create("default", "c1", "summarize", None, parent_id="p1", parent_cid="0")
    store.create("default", "c2", "summarize", None, parent_id="p1", parent_cid="1")
    store.record_call("default", "p1", "2", "http://writer", "m1", "completed")
    store.record_call("default", "p1", "3", "http://writer", "m2", "failed")
    async with client(app) as c:
        edges = (await c.get("/v1/topology")).json()["edges"]
    by_kind = {e["kind"]: e for e in edges}
    assert by_kind["starts"]["source"] == "research" and by_kind["starts"]["total"] == 2
    assert by_kind["delegates"]["target"] == "http://writer"
    assert by_kind["delegates"]["outcomes"] == {"completed": 1, "failed": 1}

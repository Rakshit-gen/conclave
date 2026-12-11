import asyncio

import pytest

from conclave import Engine, Store, Worker, step
from conclave.a2a import AgentClient, AgentServer
from conclave.a2a.models import (
    AgentCapabilities,
    AgentCard,
    AgentInterface,
    AgentSkill,
    Message,
    Part,
    Role,
)
from conclave.orchestrator import AgentRegistry, delegate, text_of

from ..conftest import run_agent_server


def card(name="Echo", skills=()):
    return AgentCard(
        name=name,
        description="test agent",
        supported_interfaces=[AgentInterface(url="http://127.0.0.1")],
        capabilities=AgentCapabilities(),
        skills=[AgentSkill(id=s, name=s, description=s, tags=[s]) for s in skills],
    )


@pytest.fixture
def engine(tmp_path):
    store = Store.open(tmp_path / "c.db")
    yield Engine(store)
    store.close()


def upper_agent(calls):
    async def handler(message: Message) -> list[Part]:
        calls.append(message.message_id)
        await asyncio.sleep(0.05)
        return [Part.of_text("".join(p.text or "" for p in message.parts).upper())]

    return AgentServer(card(skills=["shout"]), handler)


async def test_delegate_inside_a_workflow(engine):
    calls = []
    async with run_agent_server(upper_agent(calls)) as url:

        @engine.workflow()
        async def wf(text):
            task = await delegate(url, text, poll=0.01)
            return await step(lambda: text_of(task), name="extract")

        wid = await engine.start("wf", "hello agent")
        await Worker(engine).drain()
        assert await engine.result(wid) == "HELLO AGENT"

        # The call is visible for inspection, with the message that was sent.
        (call,) = engine.store.calls("default", workflow_id=wid)
        assert call["state"] == "TASK_STATE_COMPLETED" and call["agent_url"] == url
        assert call["request"]["parts"][0]["text"] == "hello agent"


async def test_resending_after_a_crash_reuses_the_agent_task(engine):
    """If a worker dies after the agent accepted the message but before the
    result was recorded, the step reruns and sends the same message id. The
    agent must hand back its existing task instead of doing the work again."""
    calls = []
    async with run_agent_server(upper_agent(calls)) as url:

        @engine.workflow()
        async def wf(_):
            return text_of(await delegate(url, "once", poll=0.01))

        wid = await engine.start("wf")
        await Worker(engine).drain()
        assert await engine.result(wid) == "ONCE"

        (call,) = engine.store.calls("default", workflow_id=wid)
        assert call["message_id"] == f"default:{wid}:0"
        client = AgentClient(url)
        again = await client.send_message(
            Message(message_id=call["message_id"], role=Role.USER, parts=[Part.of_text("once")])
        )
        await client.aclose()
        assert again.id == call["task_id"]
        assert len(calls) == 1


async def test_failed_agent_task_fails_the_step_without_retrying(engine):
    calls = []

    async def broken(message: Message) -> list[Part]:
        calls.append(1)
        raise RuntimeError("model overloaded")

    async with run_agent_server(AgentServer(card(), broken)) as url:

        @engine.workflow()
        async def wf(_):
            await delegate(url, "hi", poll=0.01)

        wid = await engine.start("wf")
        await Worker(engine).drain()
        row = await engine.get(wid)
        assert row.status == "failed" and "model overloaded" in row.error
        assert calls == [1]


async def test_delegate_by_skill_uses_the_registry(engine):
    calls = []
    async with run_agent_server(upper_agent(calls)) as url:
        registry = AgentRegistry(engine.store)
        registered = await registry.register(url)
        assert registered.name == "Echo"
        assert registry.find_by_skill("shout") == [url]
        assert registry.find_by_skill("whisper") == []

        @engine.workflow()
        async def wf(_):
            return text_of(await delegate(skill="shout", message="by skill", poll=0.01))

        wid = await engine.start("wf")
        await Worker(engine).drain()
        assert await engine.result(wid) == "BY SKILL"

    # The agent is gone now; a refresh marks it unhealthy and pick() skips it.
    (agent,) = await registry.refresh()
    assert agent["healthy"] is False and registry.find_by_skill("shout") == []


async def test_canceling_the_workflow_cancels_the_agent_task(engine):
    started = asyncio.Event()

    async def slow(message: Message) -> list[Part]:
        started.set()
        await asyncio.sleep(30)
        return []

    server = AgentServer(card(), slow)
    async with run_agent_server(server) as url:

        @engine.workflow()
        async def wf(_):
            await delegate(url, "long job", poll=0.01)

        wid = await engine.start("wf")
        worker = Worker(engine, lease=0.3)
        runner = asyncio.create_task(worker.run())
        await asyncio.wait_for(started.wait(), 5)
        await engine.cancel(wid)
        for _ in range(100):
            if (await engine.get(wid)).status == "canceled":
                break
            await asyncio.sleep(0.05)
        worker.stop()
        await runner
        assert (await engine.get(wid)).status == "canceled"
        (task,) = server.runner.list()
        assert task.status.state.value == "TASK_STATE_CANCELED"

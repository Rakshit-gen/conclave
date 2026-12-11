"""Known A2A agents, kept in the store so every worker and the dashboard see
the same list. Workflows can delegate by skill tag instead of hardcoding URLs.
"""

from __future__ import annotations

import asyncio

import httpx

from conclave.a2a.client import AgentClient
from conclave.a2a.models import AgentCard
from conclave.core.store import Store


class NoAgentForSkill(LookupError):
    pass


class AgentRegistry:
    def __init__(self, store: Store, namespace: str = "default"):
        self.store = store
        self.namespace = namespace

    async def register(self, url: str, headers: dict[str, str] | None = None) -> AgentCard:
        """Fetch the Agent Card at `url` and remember it. Raises if the agent
        isn't reachable: registering something you can't talk to is a typo."""
        url = url.rstrip("/")
        card = await _fetch_card(url, headers)
        await asyncio.to_thread(self._save, url, card, True, None)
        return card

    def _save(self, url: str, card: AgentCard, healthy: bool, error: str | None) -> None:
        tags = sorted({tag for skill in card.skills for tag in [skill.id, *skill.tags]})
        self.store.put_agent(
            self.namespace, url, card.name,
            card.model_dump(mode="json", by_alias=True, exclude_none=True), tags, healthy, error,
        )

    async def refresh(self) -> list[dict]:
        """Re-fetch every card. Agents that don't answer are marked unhealthy
        and skipped by `pick()` until they come back."""
        agents = await asyncio.to_thread(self.store.agents, self.namespace)

        async def check(agent: dict) -> None:
            try:
                card = await _fetch_card(agent["url"], None)
            except (httpx.HTTPError, ValueError) as exc:
                await asyncio.to_thread(self.store.mark_agent, self.namespace, agent["url"],
                                        False, str(exc) or type(exc).__name__)
            else:
                await asyncio.to_thread(self._save, agent["url"], card, True, None)

        await asyncio.gather(*(check(a) for a in agents))
        return await asyncio.to_thread(self.store.agents, self.namespace)

    def list(self) -> list[dict]:
        return self.store.agents(self.namespace)

    def find_by_skill(self, tag: str) -> list[str]:
        return [a["url"] for a in self.list() if a["healthy"] and tag in a["tags"]]

    def pick(self, tag: str) -> str:
        urls = self.find_by_skill(tag)
        if not urls:
            raise NoAgentForSkill(f"no healthy agent has skill {tag!r}")
        return urls[0]

    def remove(self, url: str) -> bool:
        return self.store.remove_agent(self.namespace, url.rstrip("/"))


async def _fetch_card(url: str, headers: dict[str, str] | None) -> AgentCard:
    client = AgentClient(url, http_client=httpx.AsyncClient(timeout=5.0), auth_headers=headers)
    try:
        return await client.discover()
    finally:
        await client._client.aclose()

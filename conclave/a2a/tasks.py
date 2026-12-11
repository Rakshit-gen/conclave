"""Task storage for an A2A server.

Deliberately not durable — that's the job of the durable execution core on
the *caller* side (a delegation is recorded as a step there). This just
needs to answer GET /tasks/{id} correctly while a task is in flight.
"""

from __future__ import annotations

import threading
from abc import ABC, abstractmethod

from .models import Task


class TaskStore(ABC):
    @abstractmethod
    def put(self, task: Task) -> None: ...

    @abstractmethod
    def get(self, task_id: str) -> Task | None: ...

    @abstractmethod
    def list(self) -> list[Task]: ...

    @abstractmethod
    def find_by_message(self, message_id: str) -> Task | None:
        """The task created by the message with this id, if any."""


class InMemoryTaskStore(TaskStore):
    def __init__(self) -> None:
        self._lock = threading.Lock()
        self._tasks: dict[str, Task] = {}
        self._by_message: dict[str, str] = {}

    def put(self, task: Task) -> None:
        with self._lock:
            self._tasks[task.id] = task
            if task.history:
                self._by_message.setdefault(task.history[0].message_id, task.id)

    def find_by_message(self, message_id: str) -> Task | None:
        with self._lock:
            task_id = self._by_message.get(message_id)
            return self._tasks.get(task_id) if task_id else None

    def get(self, task_id: str) -> Task | None:
        with self._lock:
            return self._tasks.get(task_id)

    def list(self) -> list[Task]:
        with self._lock:
            return list(self._tasks.values())

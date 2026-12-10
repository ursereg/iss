"""What every request handler shares: the index, the event bus, the sync runner and the remote
states, with the two moves that keep them in step with the files (`rescan`, `run_op`)."""

from __future__ import annotations

import threading
from collections.abc import Callable
from dataclasses import dataclass, field
from pathlib import Path

from fastapi import Request

from iss.server.events import EventBus
from iss.server.index import Changes, Index
from iss.server.jobs import RemoteStates, SyncRunner
from iss.server.views import log_entry_view
from iss.server.watcher import Watcher


@dataclass
class ServerContext:
    root_dir: Path
    index: Index
    bus: EventBus
    sync: SyncRunner
    remotes: RemoteStates
    static_dir: Path
    heartbeat: float
    instance: str
    watcher: Watcher | None = None
    _lock: threading.Lock = field(default_factory=threading.Lock, repr=False)

    def rescan(self, reload: bool = False) -> Changes:
        """Read what changed and publish it: `issues`, `lists`, `config` (and the remotes again),
        `log`. One at a time, so events go out in the order the scans saw the changes."""
        with self._lock:
            ch = self.index.scan(reload=reload)
            if ch.changed or ch.removed:
                self.bus.publish(
                    "issues",
                    {
                        "changed": [s.model_dump() for s in ch.changed],
                        "removed": [{"key": key, "address": address} for address, key in ch.removed],
                    },
                )
            if ch.lists:
                self.bus.publish(
                    "lists", {"todo_revision": self.index.todo().revision, "pending": self.index.pending().count}
                )
            if ch.config:
                error = self.index.config_error
                self.bus.publish("config", {"error": error})
                self.remotes.reset(None if error is not None else self.index.root())
            if ch.log:
                self.bus.publish("log", {"entries": [log_entry_view(e).model_dump() for e in ch.log]})
            return ch

    def run_op[T](self, fn: Callable[[], T]) -> T:
        """Run a stage 1 operation (called with `origin="app", wait=math.inf`), then rescan, also
        when it failed: an operation can apply list edits before it refuses."""
        try:
            return fn()
        finally:
            self.rescan()


def get_ctx(request: Request) -> ServerContext:
    """FastAPI dependency: the app's context."""
    return request.app.state.ctx

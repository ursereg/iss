"""What every request handler shares: the index, the event bus, the sync runner, the remote
states and the write queue, with the moves that keep them in step with the files (`rescan`,
`run_op`, `write`)."""

from __future__ import annotations

import asyncio
import logging
import queue
import threading
from collections.abc import Callable
from concurrent.futures import Future
from dataclasses import dataclass, field
from pathlib import Path
from typing import Any

from fastapi import Request

from iss.server.events import EventBus
from iss.server.index import Changes, Index
from iss.server.jobs import RemoteStates, SyncRunner
from iss.server.models import OpResponse
from iss.server.views import log_entry_view
from iss.server.watcher import Watcher
from iss.session import collect_renames

log = logging.getLogger("iss.server")

_STOP = object()


class WriteQueue:
    """One writer thread taking jobs first in, first out (design 2.2: edits queue behind the lock).
    Jobs are submitted from any thread; the stage 1 lock still orders the writer against a sync
    and the CLI, and only this one thread of the server ever waits on it, so the order the
    jobs arrived in is the order they are applied in. Requests wait on their job's future, never
    on the lock: no request thread is held while the folder is busy."""

    def __init__(self) -> None:
        self._jobs: queue.SimpleQueue[Any] = queue.SimpleQueue()
        self._lock = threading.Lock()
        self._thread: threading.Thread | None = None

    def submit[T](self, fn: Callable[[], T]) -> Future[T]:
        fut: Future[T] = Future()
        with self._lock:
            if self._thread is None or not self._thread.is_alive():
                self._thread = threading.Thread(target=self._run, name="iss-writer", daemon=True)
                self._thread.start()
            self._jobs.put((fn, fut))
        return fut

    def _run(self) -> None:
        while True:
            job = self._jobs.get()
            if job is _STOP:
                return
            fn, fut = job
            if not fut.set_running_or_notify_cancel():
                continue
            try:
                fut.set_result(fn())
            except BaseException as e:  # handed to whoever waits on the job
                fut.set_exception(e)

    def stop(self, timeout: float | None = None) -> None:
        """Run the jobs already queued, then end the thread (waits up to `timeout`)."""
        with self._lock:
            thread = self._thread
            if thread is None:
                return
            self._jobs.put(_STOP)
            self._thread = None
        thread.join(timeout)
        if thread.is_alive():
            log.warning("queued writes still running at shutdown")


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
    writes: WriteQueue = field(default_factory=WriteQueue, repr=False)
    # held by `rescan` and across a whole operation (`_op`), so a watcher scan never reads the
    # files an operation moved before that operation has published its `renamed`
    _lock: threading.RLock = field(default_factory=threading.RLock, repr=False)

    def rescan(self, reload: bool = False, renamed: dict[str, str] | None = None) -> Changes:
        """Read what changed and publish it: `renamed` (the given renames, old address -> new
        address: first, so a client follows a rename before it sees the old address gone),
        `issues`, `lists`, `config` (and the remotes again), `log`. One at a time, so events go
        out in the order the scans saw the changes."""
        with self._lock:
            ch = self.index.scan(reload=reload)
            if renamed:
                self.bus.publish("renamed", {"renamed": dict(renamed)})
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
                # only the remotes whose iss.yaml entry changed (a label refresh changes the
                # config view too, and must not forget what the last sync or check found)
                self.remotes.update(None if error is not None else self.index.root())
            if ch.log:
                self.bus.publish("log", {"entries": [log_entry_view(e).model_dump() for e in ch.log]})
            return ch

    def _op[T](self, fn: Callable[[], T]) -> tuple[T, dict[str, str]]:
        """`fn()` and the renames it made (see `collect_renames`), rescanned and published. The
        scan lock is held throughout: a watcher scan in between would see a renamed file's old
        address gone and publish that before `renamed`, and a client would refetch it (404)."""
        with self._lock, collect_renames() as renamed:
            try:
                res = fn()
            finally:  # also when it failed: an operation can apply list edits before it refuses
                self.rescan(renamed=renamed)
        return res, dict(renamed)

    def run_op[T](self, fn: Callable[[], T]) -> T:
        """Run a stage 1 operation (called with `origin="app", wait=math.inf`) in the write
        queue, then rescan; blocks the calling thread until done. Not from the writer itself."""
        return self.writes.submit(lambda: self._op(fn)[0]).result()

    async def write[T, R](self, fn: Callable[[], T], then: Callable[[T], R]) -> R:
        """`run_op` for async routes: queue `fn`, rescan, then `then(result)` in the writer (so a
        response shows its own write, not a later one), and await that without holding a thread.
        An `OpResponse` gets the write's renames in `renamed`."""

        def job() -> R:
            res, renamed = self._op(fn)
            out = then(res)
            if renamed and isinstance(out, OpResponse):
                out.renamed = renamed
            return out

        fut = self.writes.submit(job)
        # shielded: a request given up on (client gone) must not take its queued write back out
        return await asyncio.shield(asyncio.wrap_future(fut))


async def get_ctx(request: Request) -> ServerContext:
    """FastAPI dependency: the app's context. Async, so it never needs a pool thread."""
    return request.app.state.ctx

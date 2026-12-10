"""Long-running work for the server: one sync at a time in a worker thread with its progress
(design 2.2), and the per-remote states the top bar shows (local, ok, down, unknown)."""

from __future__ import annotations

import math
import threading
from collections.abc import Callable
from dataclasses import asdict, dataclass, field
from datetime import UTC, datetime
from pathlib import Path
from typing import Literal

from iss import remote_ops
from iss.config import LabelPolicy, Root
from iss.errors import Refused

RemoteState = Literal["local", "ok", "down", "unknown"]


def _now() -> str:
    return datetime.now(UTC).replace(microsecond=0).isoformat()


@dataclass
class SyncParams:
    push: bool = True
    workspaces: list[str] | None = None
    remotes: list[str] | None = None
    dry_run: bool = False
    new_labels: LabelPolicy | None = None
    all_closed: bool = False


@dataclass
class SyncOutcome:
    params: SyncParams
    started: str
    finished: str
    ok: bool
    error: str | None
    report: list[dict] = field(default_factory=list)
    renames: dict[str, str] = field(default_factory=dict)
    entry_id: str | None = None


class Busy(Refused):
    def __init__(self, msg: str = "a sync is already running"):
        super().__init__(msg)


class SyncRunner:
    """Runs `remote_ops.sync` in a daemon thread, one at a time. `publish("sync", state)` goes out
    on start, on every progress step and at the end; `after(outcome)` runs in the worker before the
    final publish (the server rescans there)."""

    def __init__(
        self,
        root_dir: Path,
        publish: Callable[[str, dict], object],
        after: Callable[[SyncOutcome], None],
    ):
        self.root_dir = root_dir
        self._publish = publish
        self._after = after
        self._lock = threading.Lock()
        self._thread: threading.Thread | None = None
        self._params: SyncParams | None = None
        self._started: str | None = None
        self._progress: remote_ops.Progress | None = None
        self._last: SyncOutcome | None = None

    @property
    def running(self) -> bool:
        with self._lock:
            return self._params is not None

    def as_dict(self) -> dict:
        with self._lock:
            return {
                "running": self._params is not None,
                "params": asdict(self._params) if self._params else None,
                "started": self._started,
                "progress": asdict(self._progress) if self._progress else None,
                "last": asdict(self._last) if self._last else None,
            }

    def start(self, params: SyncParams) -> dict:
        with self._lock:
            if self._params is not None:
                raise Busy()
            self._params, self._started, self._progress = params, _now(), None
            self._thread = threading.Thread(target=self._run, args=(params, self._started), daemon=True)
        state = self.as_dict()
        self._publish("sync", state)
        self._thread.start()
        return state

    def wait(self, timeout: float | None = None) -> bool:
        """True when no sync is running (any running one finished within `timeout`)."""
        with self._lock:
            thread = self._thread
        if thread is None:
            return True
        thread.join(timeout)
        return not thread.is_alive()

    def _on_progress(self, p: remote_ops.Progress) -> None:
        with self._lock:
            self._progress = p
        self._publish("sync", self.as_dict())

    def _run(self, params: SyncParams, started: str) -> None:
        try:
            res = remote_ops.sync(
                self.root_dir,
                push=params.push,
                workspaces=params.workspaces,
                remotes=params.remotes,
                dry_run=params.dry_run,
                new_labels=params.new_labels,
                all_closed=params.all_closed,
                progress=self._on_progress,
                origin="app",
                wait=math.inf,
            )
            outcome = SyncOutcome(
                params, started, _now(), True, None, res.report.as_dicts(), dict(res.renames), res.entry_id
            )
        except Exception as e:  # any failure is reported; the server stays up
            outcome = SyncOutcome(params, started, _now(), False, str(e) or type(e).__name__)
        try:
            self._after(outcome)
        finally:  # the final state goes out even if `after` fails
            with self._lock:
                self._params, self._started, self._progress, self._last = None, None, None, outcome
            self._publish("sync", self.as_dict())


@dataclass
class _Remote:
    name: str
    local: bool
    url: str | None
    readonly: bool
    state: RemoteState
    message: str | None = None
    checked: str | None = None


_DOWN_PREFIXES = ("✗ skipped", "✗ connection lost")


class RemoteStates:
    """Per-remote reachability for the top bar. Publishes `"remotes"` with `as_list()` on every
    change. Never holds token fields."""

    def __init__(self, publish: Callable[[str, dict], object]):
        self._publish = publish
        self._lock = threading.Lock()
        self._remotes: dict[str, _Remote] = {}
        self._configs: dict[str, dict] = {}  # each remote's iss.yaml entry, as last applied

    def as_list(self) -> list[dict]:
        with self._lock:
            return [asdict(r) for r in self._remotes.values()]

    def _changed(self) -> None:
        self._publish("remotes", {"remotes": self.as_list()})

    def reset(self, root: Root | None) -> None:
        """From the config: local remotes `local`, others `unknown`. None (config broken): empty."""
        with self._lock:
            self._remotes, self._configs = {}, {}
        self.update(root, publish_always=True)

    def update(self, root: Root | None, publish_always: bool = False) -> None:
        """After a config change: a remote whose `iss.yaml` entry is new or changed starts again
        as in `reset`; the others keep their state; removed ones go. None (config broken): empty."""
        changed = False
        with self._lock:
            if root is None:
                changed = bool(self._remotes)
                self._remotes, self._configs = {}, {}
            else:
                remotes: dict[str, _Remote] = {}
                configs: dict[str, dict] = {}
                for name, rc in root.remotes.items():
                    configs[name] = rc.model_dump(mode="json")
                    old = self._remotes.get(name)
                    if old is None or self._configs.get(name) != configs[name]:
                        old = _Remote(name, rc.local, rc.url, rc.readonly, "local" if rc.local else "unknown")
                        changed = True
                    remotes[name] = old
                changed |= list(remotes) != list(self._remotes)
                self._remotes, self._configs = remotes, configs
        if changed or publish_always:
            self._changed()

    def from_check(self, results: list[remote_ops.RemoteCheck]) -> None:
        now = _now()
        with self._lock:
            for r in results:
                old = self._remotes.get(r.name)
                state: RemoteState = "local" if r.local else "ok" if r.ok else "down"
                self._remotes[r.name] = _Remote(
                    r.name, r.local, r.url, old.readonly if old else False, state, r.error, now
                )
        self._changed()

    def from_sync(self, params: SyncParams, report: list[dict], names: list[str]) -> None:
        """After a sync over `names` (the configured remotes): a remote with a skipped or
        connection-lost line is `down` with that line; the other selected non-local ones are `ok`."""
        now = _now()
        down: dict[str, str] = {}
        for e in report:
            where, msg = e.get("where") or "", e.get("msg") or ""
            if where.startswith("remote ") and msg.startswith(_DOWN_PREFIXES):
                down.setdefault(where.removeprefix("remote "), msg)
        with self._lock:
            for name in names:
                if params.remotes and name not in params.remotes:
                    continue
                r = self._remotes.get(name)
                if r is None or r.local:
                    continue
                if name in down:
                    r.state, r.message = "down", down[name]
                else:
                    r.state, r.message = "ok", None
                r.checked = now
        self._changed()

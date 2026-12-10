"""Watching the issues folder: one callback per batch of changes that matter to the index.

The watcher only reports; it never writes (design 1.3)."""

import logging
import threading
from collections.abc import Callable, Iterable
from pathlib import Path, PurePath

import watchfiles

log = logging.getLogger("iss.server")

_RELOAD = {("iss.yaml",), (".sync", "state.json")}


def _relative(root_dir: Path, path: Path) -> PurePath | None:
    """`path` relative to `root_dir` (also through symlinks), or None when outside it."""
    for base in (root_dir, root_dir.resolve()):
        try:
            return PurePath(path).relative_to(base)
        except ValueError:
            pass
    try:
        return Path(path).resolve().relative_to(root_dir.resolve())
    except (ValueError, OSError):
        return None


def _ignored(rel: PurePath) -> bool:
    parts = rel.parts
    if not parts or ".git" in parts or "__pycache__" in parts:
        return True
    if parts[0] == ".sync" and len(parts) > 1:
        if parts[1] in ("lock", "serve"):
            return True
        if len(parts) == 2 and parts[1].startswith(".oplog-") and parts[1].endswith(".tmp"):
            return True
    name = parts[-1]
    return name.endswith((".swp", ".swx", "~")) or name.startswith(".#") or name == "4913"


def _reloads(rel: PurePath) -> bool:
    parts = rel.parts
    return (
        parts in _RELOAD
        or (len(parts) == 2 and parts[1] == "workspace.yaml")
        or (len(parts) == 3 and parts[2] == "project.yaml")
    )


def classify(root_dir: Path, paths: Iterable[Path]) -> tuple[bool, bool]:
    """`(relevant, reload)` for one batch of changed paths: relevant when any path is not ignored
    (git, the locks, the server's folder, the log's temp files, editor swap and backup files);
    reload when a config file or `.sync/state.json` is among them."""
    relevant = reload = False
    for path in paths:
        rel = _relative(root_dir, path)
        if rel is None or _ignored(rel):
            continue
        relevant = True
        if _reloads(rel):
            reload = True
            break
    return relevant, reload


class _ReadySignal:
    """The stop event as `watchfiles.watch` sees it. watchfiles registers the OS watches first and
    only then starts polling `is_set()`, so the first call means changes are now being seen."""

    def __init__(self, stop: threading.Event, ready: threading.Event) -> None:
        self._stop = stop
        self._ready = ready

    def is_set(self) -> bool:
        self._ready.set()
        return self._stop.is_set()


class Watcher:
    """A daemon thread over `watchfiles.watch(root_dir)` calling `on_change(reload)` once per
    relevant batch. An exception from `on_change` is logged and watching goes on.

    `start()` returns at once; `ready` is set when watching has begun (or failed), so a caller that
    must not miss a change does `start()`, `ready.wait()`, then reads the files."""

    def __init__(
        self,
        root_dir: Path,
        on_change: Callable[[bool], None],
        debounce_ms: int = 200,
        step_ms: int = 50,
    ) -> None:
        self.root_dir = root_dir
        self.on_change = on_change
        self.debounce_ms = debounce_ms
        self.step_ms = step_ms
        self._stop = threading.Event()
        self._thread: threading.Thread | None = None
        self.ready = threading.Event()

    def start(self) -> None:
        self._stop.clear()
        self.ready.clear()
        self._thread = threading.Thread(target=self._run, name="iss-watcher", daemon=True)
        self._thread.start()

    def stop(self) -> None:
        self._stop.set()
        if self._thread is not None:
            self._thread.join(timeout=2)
            self._thread = None

    def _run(self) -> None:
        try:
            for changes in watchfiles.watch(
                self.root_dir,
                debounce=self.debounce_ms,
                step=self.step_ms,
                stop_event=_ReadySignal(self._stop, self.ready),
                ignore_permission_denied=True,
            ):
                relevant, reload = classify(self.root_dir, (Path(p) for _, p in changes))
                if not relevant:
                    continue
                try:
                    self.on_change(reload)
                except Exception:
                    log.exception("watcher callback failed")
        except Exception:
            log.exception("watcher stopped")
        finally:
            self.ready.set()  # nobody waits forever for a watcher that failed to start

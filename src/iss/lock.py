"""`.sync/lock`: one writing operation at a time in an issues folder.

`fcntl.flock` on the lock file; the kernel drops it when the holding process dies, so there are
no stale locks. While held, the file names its holder as one JSON line. Not re-entrant.
"""

from __future__ import annotations

import fcntl
import json
import os
import time
from collections.abc import Generator
from contextlib import contextmanager
from pathlib import Path

from iss.config import SYNC_DIR
from iss.errors import UserError

LOCK_WAIT: float = 5.0
_RETRY = 0.1


class LockHeld(UserError):
    pass


def _lock_path(root_dir: Path) -> Path:
    return root_dir / SYNC_DIR / "lock"


def _read(path: Path) -> dict | None:
    try:
        text = path.read_text(encoding="utf-8").strip()
    except FileNotFoundError:
        return None
    if not text:
        return None
    try:
        data = json.loads(text)
    except ValueError:
        return None
    return data if isinstance(data, dict) else None


def _describe(data: dict) -> str:
    return f"{data.get('holder', '?')}, pid {data.get('pid', '?')}, since {data.get('since', '?')}"


def holder_info(root_dir: Path) -> str | None:
    """Who holds the lock (`holder, pid N, since HH:MM:SS`), or None when it is free."""
    data = _read(_lock_path(root_dir))
    return _describe(data) if data else None


def _prepare(root_dir: Path) -> Path:
    sync = root_dir / SYNC_DIR
    sync.mkdir(parents=True, exist_ok=True)
    ignore = sync / ".gitignore"
    if not ignore.exists():
        ignore.write_text("lock\n", encoding="utf-8")
    return sync / "lock"


@contextmanager
def hold(root_dir: Path, holder: str, wait: float | None = None) -> Generator[None]:
    """Hold the folder's write lock; wait up to `wait` seconds (None: `LOCK_WAIT`, `math.inf`: until
    free), then raise `LockHeld` naming the holder."""
    if wait is None:
        wait = LOCK_WAIT
    path = _prepare(root_dir)
    fd = os.open(path, os.O_RDWR | os.O_CREAT, 0o644)
    try:
        deadline = time.monotonic() + wait
        while True:
            try:
                fcntl.flock(fd, fcntl.LOCK_EX | fcntl.LOCK_NB)
                break
            except BlockingIOError:
                if time.monotonic() >= deadline:
                    data = _read(path) or {}
                    raise LockHeld(
                        f"another iss is writing in this folder ({_describe(data)}); waited {wait:g}s, try again"
                    ) from None
                time.sleep(_RETRY)
        try:
            line = json.dumps({"holder": holder, "pid": os.getpid(), "since": time.strftime("%H:%M:%S")})
            os.ftruncate(fd, 0)
            os.pwrite(fd, (line + "\n").encode(), 0)
            yield
        finally:
            os.ftruncate(fd, 0)
            fcntl.flock(fd, fcntl.LOCK_UN)
    finally:
        os.close(fd)

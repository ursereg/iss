"""Append-only operation log, `.sync/oplog.jsonl`: one JSON object per operation, newest last.
Only the last `KEEP` entries are kept."""

import os
import tempfile
import uuid
from datetime import UTC, datetime
from pathlib import Path
from typing import Any, Literal

from pydantic import BaseModel, ConfigDict, ValidationError

from iss.config import SYNC_DIR

Origin = Literal["app", "cli", "sync", "external"]
OpKind = Literal[
    "edit", "bulk", "new", "close", "todo", "delete", "move", "undo", "sync-push", "sync-pull", "conflict", "skipped"
]

KEEP = 5000
SLACK = 500  # lines over KEEP before the file is rewritten
LOG_FILE = "oplog.jsonl"


class Target(BaseModel):
    """One issue an operation touched. `fields` maps a field to `{"old": v, "new": v}`; the
    description to `{"diff": list[Hunk], "old_hash": str, "new_hash": str}`."""

    address: str
    key: str  # file-path key, as in state.json
    repo: str  # repo key
    fields: dict[str, dict[str, Any]] = {}
    content: str | None = None  # delete: the file's content
    revision: str | None = None  # new: the file's revision after creating it
    comment_filed: bool = False
    # move only: where the issue went (`address`, `key`, `repo` are where it was)
    to_address: str | None = None
    to_key: str | None = None
    to_repo: str | None = None


class OpEntry(BaseModel):
    model_config = ConfigDict(extra="ignore")

    id: str
    time: str  # UTC ISO, seconds
    origin: Origin
    kind: OpKind
    addresses: list[str] = []
    targets: list[Target] = []
    todo_diff: list[dict] | None = None
    report: list[dict] = []  # Entry.as_dict()
    undoes: str | None = None


def log_path(root_dir: Path) -> Path:
    return root_dir / SYNC_DIR / LOG_FILE


def new_entry(origin: Origin, kind: OpKind, **kw: Any) -> OpEntry:
    """A fresh entry with its id and time; `addresses` come from the targets unless given."""
    if "addresses" not in kw:
        kw["addresses"] = list(dict.fromkeys(Target.model_validate(t).address for t in kw.get("targets", [])))
    time = datetime.now(UTC).replace(microsecond=0).isoformat()
    return OpEntry(id=uuid.uuid4().hex[:12], time=time, origin=origin, kind=kind, **kw)


def append(root_dir: Path, entry: OpEntry) -> None:
    """Append one line; trim to the last `KEEP` once the file is `SLACK` lines over."""
    path = log_path(root_dir)
    path.parent.mkdir(parents=True, exist_ok=True)
    with path.open("a", encoding="utf-8", newline="\n") as f:
        f.write(entry.model_dump_json() + "\n")
    lines = path.read_bytes().splitlines(keepends=True)
    if len(lines) <= KEEP + SLACK:
        return
    fd, tmp = tempfile.mkstemp(dir=path.parent, prefix=".oplog-", suffix=".tmp")
    try:
        with os.fdopen(fd, "wb") as f:
            f.writelines(lines[-KEEP:])
        os.replace(tmp, path)
    except BaseException:
        Path(tmp).unlink(missing_ok=True)
        raise


def _entries(root_dir: Path) -> list[OpEntry]:
    """All entries that parse, oldest first."""
    path = log_path(root_dir)
    if not path.exists():
        return []
    out = []
    for line in path.read_text(encoding="utf-8", errors="replace").splitlines():
        if not line.strip():
            continue
        try:
            out.append(OpEntry.model_validate_json(line))
        except ValidationError:
            continue
    return out


def read(root_dir: Path, limit: int | None = None, before: str | None = None) -> list[OpEntry]:
    """Entries newest first. `before`: start after the entry with that id ([] if it is gone)."""
    entries = _entries(root_dir)[::-1]
    if before is not None:
        idx = next((i for i, e in enumerate(entries) if e.id == before), None)
        entries = [] if idx is None else entries[idx + 1 :]
    return entries if limit is None else entries[:limit]


def get(root_dir: Path, entry_id: str) -> OpEntry | None:
    return next((e for e in _entries(root_dir) if e.id == entry_id), None)

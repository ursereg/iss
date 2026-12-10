"""The order every writing operation follows (design 1.3, plan Decision 14).

Lock, a fresh `Root`, changes made outside an operation applied and logged as `external`, the
operation's own write, `refresh_lists`, save state, the operation's log entry, unlock.
"""

from __future__ import annotations

from collections.abc import Callable, Generator
from contextlib import contextmanager
from dataclasses import dataclass, field
from pathlib import Path
from typing import Any, Literal

from iss import lock, oplog
from iss.config import Root
from iss.errors import Refused
from iss.lists import all_items, ingest, refresh_lists
from iss.oplog import OpEntry, Target
from iss.report import Report
from iss.textpatch import make_patch

Origin = Literal["cli", "app"]


@dataclass
class External:
    held: set[str]
    targets: list[Target]
    renames: dict[str, str] = field(default_factory=dict)


def apply_external(root: Root, rep: Report, write: bool = True) -> External:
    """Apply edits typed on BOARD.md / TODO.md lines to the issue files (`ingest`); one target
    per issue written, with each field's old and new value."""
    applied: dict[str, dict[str, tuple[Any, Any]]] = {}
    held = ingest(root, rep, write=write, applied=applied)
    targets = []
    if applied:
        items = all_items(root)
        for key, fields in applied.items():
            it = items.get(key)
            if it is None:  # the write made it unreadable; nothing to address
                continue
            targets.append(
                Target(
                    address=root.address_of(it),
                    key=key,
                    repo=it.repo.key,
                    fields={f: {"old": old, "new": new} for f, (old, new) in fields.items()},
                )
            )
    return External(held, targets)


@dataclass
class Session:
    root: Root
    rep: Report
    origin: Origin
    held: frozenset[str]
    renames: dict[str, str]
    entry: OpEntry | None = None  # set by the operation
    todo_before: str | None = None


def _todo_text(root: Root) -> str:
    todo = root.dir / "TODO.md"
    return todo.read_text(encoding="utf-8") if todo.exists() else ""


def _finish(root_dir: Path, s: Session, track_todo: bool) -> None:
    refresh_lists(s.root, s.renames, s.held)
    if track_todo and s.entry is not None and s.todo_before is not None:
        after = _todo_text(s.root)
        if after != s.todo_before:
            s.entry.todo_diff = make_patch(s.todo_before, after)
    s.root.save_state()
    if s.entry is not None:
        oplog.append(root_dir, s.entry)


@contextmanager
def session(
    root_dir: Path,
    origin: Origin,
    what: str,
    *,
    wait: float | None = None,
    rep: Report | None = None,
    track_todo: bool = False,
    workspaces: list[str] | None = None,
    before_external: Callable[[Root], None] | None = None,
) -> Generator[Session]:
    """Run a writing operation in the shared order. On `Refused` the steps after the operation
    still run (files may hold list edits applied before it) and the exception is re-raised; on
    any other exception only the lock is released. `workspaces`: names checked before anything
    is written (an unknown one raises `UserError` with nothing applied or logged).
    `before_external`: called with the fresh `Root` under the lock, before list edits are
    applied (e.g. a revision check); if it raises, nothing is applied or logged."""
    with lock.hold(root_dir, f"{origin} {what}", wait):
        root = Root(root_dir)
        root.select(workspaces)
        if before_external is not None:
            before_external(root)
        rep = rep if rep is not None else Report()
        start = len(rep.entries)
        ext = apply_external(root, rep)
        if ext.targets or ext.renames:
            entry = oplog.new_entry(
                "external", "edit", targets=ext.targets, report=[e.as_dict() for e in rep.entries[start:]]
            )
            oplog.append(root_dir, entry)
        s = Session(root, rep, origin, frozenset(ext.held), dict(ext.renames))
        if track_todo:
            refresh_lists(root, s.renames, s.held)
            s.todo_before = _todo_text(root)
        try:
            yield s
        except Refused:
            _finish(root_dir, s, track_todo)
            raise
        _finish(root_dir, s, track_todo)

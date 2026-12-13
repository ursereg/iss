"""Undo of logged operations (design 1.4). Every part is planned and checked before anything is
written: an undo applies whole or refuses with the reason."""

from __future__ import annotations

import re
from collections.abc import Sequence
from dataclasses import dataclass, field
from datetime import datetime
from pathlib import Path
from typing import Any

from iss import oplog
from iss.config import Root
from iss.errors import Refused
from iss.issuefile import read_local, revision, set_new_comment
from iss.lists import Item, all_items, item_at
from iss.oplog import OpEntry, Target
from iss.ops import OpResult, _text_hash, _todo_keys, relocate, unpushed_fields, utc_now, write_changes
from iss.session import Origin, session
from iss.textpatch import apply_patch

SYNC_KINDS = ("sync-push", "sync-pull", "conflict", "skipped")
UNDOABLE = ("edit", "close", "bulk", "new", "todo", "delete", "move")
TODO_MOVED = "TODO.md has changed where this operation was; can't undo it cleanly"
IID_RE = re.compile(r"^(\d+)-")


@dataclass
class UndoResult(OpResult):
    undone: str = ""


@dataclass
class _FieldUndo:
    """What writing one target's undo takes: the issue, the fields to put back, and the waiting
    comment text to put back (None: leave it)."""

    item: Item
    new: dict[str, Any] = field(default_factory=dict)
    comment: str | None = None


def _check_entry(root_dir: Path, entry_id: str, log: Sequence[OpEntry] | None = None) -> OpEntry:
    """The entry `entry_id` if its kind and origin allow an undo and it is not undone yet. `log`:
    the whole log, newest first, used instead of reading the file."""
    if log is None:
        log = oplog.read(root_dir)
    entry = next((e for e in log if e.id == entry_id), None)
    if entry is None:
        raise Refused(f"{entry_id} is not in the log any more")
    if entry.kind in SYNC_KINDS:
        raise Refused("sync results and conflict resolutions can't be undone; git has the state before each sync")
    if entry.kind == "undo":
        raise Refused("an undo can't be undone")
    if entry.origin not in ("app", "cli"):
        raise Refused(f"only app and cli operations can be undone, not {entry.origin} ones")
    if entry.kind not in UNDOABLE:
        raise Refused(f"{entry.kind} operations can't be undone")
    if any(e.undoes == entry_id for e in log):
        raise Refused("already undone")
    return entry


def _find(root: Root, t: Target) -> Item:
    it = item_at(root, root.dir / t.key)
    if it is None:
        r = root.resolve(t.address)
        if r.key is not None:
            it = item_at(root, root.dir / r.key)
    if it is None:
        raise Refused(f"{t.address}: no such issue any more")
    return it


def _synced_since(root_dir: Path, entry: OpEntry, log: Sequence[OpEntry] | None = None) -> set[str]:
    """Addresses a sync run logged after `entry` touched (whose base snapshot it may have written).
    `log`: the whole log, newest first, used instead of reading the file."""
    later = []
    for e in oplog.read(root_dir) if log is None else log:  # newest first
        if e.id == entry.id:
            break
        later.append(e)
    return {a for e in later if e.kind in ("sync-push", "sync-pull") for a in e.addresses}


def _base_written_after(root: Root, it: Item, time: str) -> bool:
    """The issue's base snapshot was written in a later second than `time` (a sync that pushed
    but stopped before logging)."""
    iid = it.meta.get("iid")
    if iid in (None, ""):
        return False
    p = root.base_dir(it.repo) / f"{iid}.json"
    return p.exists() and int(p.stat().st_mtime) > int(datetime.fromisoformat(time).timestamp())


def _plan_fields(root: Root, t: Target, synced: set[str], time: str) -> _FieldUndo:
    if t.comment_filed:
        raise Refused(f"{t.address}: a filed comment can't be taken back")
    it = _find(root, t)
    address = root.address_of(it)
    if it.conflict:
        raise Refused(f"{address}: conflict open; resolve it first")
    plan = _FieldUndo(it)
    # pushed: equal to the base snapshot, and a sync touched the issue after the operation (logged,
    # or seen by the snapshot's time); an edit that set a field back to its base value is not
    # pushed until then
    synced_since = not it.repo.local and (bool({t.address, address} & synced) or _base_written_after(root, it, time))
    unpushed = set(unpushed_fields(root, it)) if synced_since else None
    for f, ch in t.fields.items():
        if f == "new_comment":
            now = read_local(it.path, it.repo.ws).new_comment
            if now != ch["new"]:
                raise Refused(f"{address}: new comment has changed since (now {now!r})")
            plan.comment = ch["old"]
            continue
        value = it.rec[f]
        if f == "description":
            back = apply_patch(value, ch["diff"], reverse=True) if _text_hash(value) == ch["new_hash"] else None
            if back is None or _text_hash(back) != ch["old_hash"]:
                raise Refused(f"{address}: description has changed since")
            plan.new[f] = back
        elif value != ch["new"]:
            raise Refused(f"{address}: {f} has changed since (now {value!r})")
        else:
            plan.new[f] = ch["old"]
        if unpushed is not None and f not in unpushed:
            raise Refused(f"{address}: {f} is pushed already; no undo after a sync")
    return plan


@dataclass
class _MoveUndo:
    """What writing a move's undo takes: the issue where it is now, its old path and number, and
    the column to put back (None: leave the column as it is)."""

    target: Target
    item: Item
    path: Path
    iid: int
    column: str | None


def _plan_move(root: Root, t: Target) -> _MoveUndo:
    assert t.to_address is not None and t.to_key is not None  # every move target has them
    it = _find(root, Target(address=t.to_address, key=t.to_key, repo=t.to_repo or t.repo))
    repo = next((r for ws in root.workspaces.values() for r in ws.repos if r.key == t.repo), None)
    if repo is None or not repo.local:
        raise Refused(f"{t.address}: repo {t.repo} is not a local repo any more")
    path = root.dir / t.key
    if path.exists():
        raise Refused(f"{t.address}: {path.name} exists again")
    m = IID_RE.match(path.name)
    assert m is not None  # a local issue's file name starts with its number
    taken = sorted(p.name for p in path.parent.glob(f"{m[1]}-*.md")) if path.parent.is_dir() else []
    if taken:
        raise Refused(f"{t.address}: number {m[1]} is taken by {', '.join(taken)}")
    # the column the move changed goes back unless changed since; a column the source
    # workspace has not goes to its default (as for the move itself)
    col = t.fields.get("column")
    now = it.rec["column"]
    want = col["old"] if col is not None and now == col["new"] else now
    if want not in repo.ws.columns.label:
        want = repo.ws.columns.default
    column = want if want != now else None
    return _MoveUndo(t, it, path, int(m[1]), column)


def _moved_later(entry: OpEntry, log: Sequence[OpEntry]) -> dict[str, str]:
    """Key -> new address of every issue a `move` logged after `entry` moved, unless undone."""
    undone = {e.undoes for e in log if e.kind == "undo"}
    out: dict[str, str] = {}
    for e in log:  # newest first
        if e.id == entry.id:
            break
        if e.kind == "move" and e.id not in undone:
            for t in e.targets:
                if t.to_address is not None:
                    out.setdefault(t.key, t.to_address)
    return out


@dataclass
class _Plan:
    """Everything an undo writes, worked out before anything is written."""

    fields: list[_FieldUndo] = field(default_factory=list)
    remove: list[tuple[Target, Path]] = field(default_factory=list)  # undo of new: files to remove
    restore: list[tuple[Target, Path]] = field(default_factory=list)  # undo of delete: files to write back
    moves: list[_MoveUndo] = field(default_factory=list)  # undo of move: issues to move back
    todo: str | None = None  # TODO.md text to write


def _todo_text(root: Root) -> str:
    todo = root.dir / "TODO.md"
    return todo.read_text(encoding="utf-8") if todo.exists() else ""


def _plan_new(root: Root, t: Target, check_todo: bool) -> Path:
    path = root.dir / t.key
    if not path.exists():
        raise Refused(f"{t.address} is pushed or moved already")
    if revision(path) != t.revision:
        raise Refused(f"{t.address} has changed since it was created")
    if check_todo and t.key in _todo_keys(root, _todo_text(root).splitlines(), all_items(root)):
        raise Refused(f"{t.address} is in TODO.md; remove that line first")
    return path


def _plan_delete(root: Root, t: Target) -> Path:
    path = root.dir / t.key
    if t.content is None:
        raise Refused(f"{t.address}: the log has no content to restore")
    if path.exists():
        raise Refused(f"{t.address}: {path.name} exists again")
    repo = next((r for ws in root.workspaces.values() for r in ws.repos if r.key == t.repo), None)
    m = IID_RE.match(path.name)
    if repo is not None and repo.local and m and path.parent.is_dir():
        taken = sorted(p.name for p in path.parent.glob(f"{m[1]}-*.md"))
        if taken:
            raise Refused(f"{t.address}: number {m[1]} is taken by {', '.join(taken)}")
    return path


def _plan(root: Root, entry: OpEntry, log: Sequence[OpEntry] | None = None) -> _Plan:
    """Check every part of `entry`; `Refused` with every reason found (a bulk entry: all joined,
    prefixed `nothing undone: `) if any part can't be undone. `log` as in `_synced_since`."""
    if log is None:
        log = oplog.read(root.dir)
    synced = _synced_since(root.dir, entry, log)
    moved = _moved_later(entry, log)
    plan = _Plan()
    reasons: list[str] = []
    for t in entry.targets:
        try:
            key, address = (t.to_key, t.to_address) if entry.kind == "move" else (t.key, t.address)
            if key in moved:
                raise Refused(f"{address}: moved to {moved[key]}; undo the move first")
            if entry.kind == "move":
                plan.moves.append(_plan_move(root, t))
            elif entry.kind == "new":
                plan.remove.append((t, _plan_new(root, t, check_todo=entry.todo_diff is None)))
            elif entry.kind == "delete" or t.content is not None:
                plan.restore.append((t, _plan_delete(root, t)))
            elif t.fields or t.comment_filed:
                plan.fields.append(_plan_fields(root, t, synced, entry.time))
        except Refused as e:
            reasons.append(str(e))
    if entry.todo_diff:
        plan.todo = apply_patch(_todo_text(root), entry.todo_diff, reverse=True)
        if plan.todo is None:
            reasons.append(TODO_MOVED)
    if reasons:
        msg = "; ".join(dict.fromkeys(reasons))
        raise Refused(f"nothing undone: {msg}" if entry.kind == "bulk" else msg)
    return plan


def undo_status(root_dir: Path, entries: Sequence[OpEntry]) -> dict[str, str | None]:
    """Entry id -> None if that entry can be undone now, else the reason `undo` would give. Reads
    the log once and loads the config once (only if some entry passes the quick checks). Takes no
    lock and writes nothing."""
    log = oplog.read(root_dir)
    out: dict[str, str | None] = {}
    checked: list[OpEntry] = []
    for entry in entries:
        try:
            checked.append(_check_entry(root_dir, entry.id, log))
        except Refused as exc:
            out[entry.id] = str(exc)
    root = Root(root_dir) if checked else None
    for e in checked:
        assert root is not None
        try:
            _plan(root, e, log)
        except Refused as exc:
            out[e.id] = str(exc)
        else:
            out[e.id] = None
    return {entry.id: out[entry.id] for entry in entries}


def undoable(root_dir: Path, entry: OpEntry) -> str | None:
    """None if `entry` can be undone now, else the reason. Takes no lock and writes nothing."""
    return undo_status(root_dir, [entry])[entry.id]


def undo(root_dir: Path, entry_id: str, *, origin: Origin = "cli", wait: float | None = None) -> UndoResult:
    """Undo the logged operation `entry_id`, whole or not at all; the undo is logged too
    (kind `undo`, `undoes` = `entry_id`)."""
    with session(root_dir, origin, "undo", wait=wait, track_todo=True) as s:
        root, rep = s.root, s.rep
        entry = _check_entry(root_dir, entry_id)
        plan = _plan(root, entry)
        targets = []
        for p in plan.fields:
            it = p.item
            target = write_changes(root, it, p.new)
            if p.comment is not None:
                now = read_local(it.path, it.repo.ws).new_comment
                set_new_comment(it.path, p.comment)
                target.fields["new_comment"] = {"old": now, "new": p.comment}
            targets.append(target)
            rep.add(it.repo.key, f"{target.address}: undone {', '.join(target.fields)}", address=target.address)
        for t, path in plan.remove:
            content = path.read_text(encoding="utf-8")
            path.unlink()
            root.state.bubbles = [k for k in root.state.bubbles if k != t.key]
            targets.append(Target(address=t.address, key=t.key, repo=t.repo, content=content))
            rep.add(t.repo, f"{t.address}: undone, removed {path.name}", address=t.address)
        for t, path in plan.restore:
            assert t.content is not None  # checked in the plan
            path.parent.mkdir(parents=True, exist_ok=True)
            path.write_text(t.content, encoding="utf-8")
            targets.append(Target(address=t.address, key=t.key, repo=t.repo, revision=revision(path)))
            rep.add(t.repo, f"{t.address}: undone, restored {path.name}", address=t.address)
        for mv in plan.moves:
            t, it = mv.target, mv.item
            assert t.to_address is not None  # checked in the plan
            fm: dict[str, Any] = {"iid": mv.iid, "updated": utc_now()}
            fields: dict[str, dict[str, Any]] = {}
            if mv.column is not None:
                fm["column"] = mv.column
                fields["column"] = {"old": it.rec["column"], "new": mv.column}
            back = relocate(s, it, mv.path, fm, t.to_address, t.address)
            targets.append(
                Target(
                    address=t.to_address,
                    key=it.key,
                    repo=it.repo.key,
                    fields=fields,
                    to_address=t.address,
                    to_key=back.key,
                    to_repo=t.repo,
                )
            )
            rep.add(t.repo, f"{t.address}: undone, moved back from {t.to_address}", address=t.address)
        if plan.todo is not None:
            (root.dir / "TODO.md").write_text(plan.todo, encoding="utf-8")
            rep.add("TODO.md", "undone")
        addresses = list(dict.fromkeys([*(t.address for t in targets), *entry.addresses]))
        s.entry = oplog.new_entry(origin, "undo", targets=targets, addresses=addresses, undoes=entry_id)
    return UndoResult(rep, s.entry.id, undone=entry_id)

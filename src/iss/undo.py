"""Undo of logged operations (design 1.4). Every part is planned and checked before anything is
written: an undo applies whole or refuses with the reason."""

from __future__ import annotations

from dataclasses import dataclass, field
from pathlib import Path
from typing import Any

from iss import oplog
from iss.config import Root
from iss.errors import Refused
from iss.issuefile import read_local, set_new_comment
from iss.lists import Item, item_at
from iss.oplog import OpEntry, Target
from iss.ops import OpResult, _text_hash, unpushed_fields, write_changes
from iss.session import Origin, session
from iss.textpatch import apply_patch

SYNC_KINDS = ("sync-push", "sync-pull", "conflict", "skipped")
FIELD_KINDS = ("edit", "close")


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


def _check_entry(root_dir: Path, entry_id: str) -> OpEntry:
    entry = oplog.get(root_dir, entry_id)
    if entry is None:
        raise Refused(f"{entry_id} is not in the log any more")
    if entry.kind in SYNC_KINDS:
        raise Refused("sync results and conflict resolutions can't be undone; git has the state before each sync")
    if entry.kind == "undo":
        raise Refused("an undo can't be undone")
    if entry.origin not in ("app", "cli"):
        raise Refused(f"only app and cli operations can be undone, not {entry.origin} ones")
    if entry.kind not in FIELD_KINDS:
        raise Refused(f"{entry.kind} operations can't be undone yet")
    if any(e.undoes == entry_id for e in oplog.read(root_dir)):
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


def _synced_since(root_dir: Path, entry: OpEntry) -> set[str]:
    """Addresses a sync run logged after `entry` touched (whose base snapshot it may have written)."""
    later = []
    for e in oplog.read(root_dir):  # newest first
        if e.id == entry.id:
            break
        later.append(e)
    return {a for e in later if e.kind in ("sync-push", "sync-pull") for a in e.addresses}


def _plan_fields(root: Root, t: Target, synced: set[str]) -> _FieldUndo:
    if t.comment_filed:
        raise Refused(f"{t.address}: a filed comment can't be taken back")
    it = _find(root, t)
    address = root.address_of(it)
    if it.conflict:
        raise Refused(f"{address}: conflict open; resolve it first")
    plan = _FieldUndo(it)
    # pushed: equal to the base snapshot, and a sync touched the issue after the operation (an edit
    # that set a field back to its base value is not pushed until then)
    synced_since = not it.repo.local and bool({t.address, address} & synced)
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


def _plan(root: Root, entry: OpEntry) -> list[_FieldUndo]:
    synced = _synced_since(root.dir, entry)
    return [_plan_fields(root, t, synced) for t in entry.targets]


def undoable(root_dir: Path, entry: OpEntry) -> str | None:
    """None if `entry` can be undone now, else the reason. Takes no lock and writes nothing."""
    try:
        e = _check_entry(root_dir, entry.id)
        _plan(Root(root_dir), e)
    except Refused as exc:
        return str(exc)
    return None


def undo(root_dir: Path, entry_id: str, *, origin: Origin = "cli", wait: float | None = None) -> UndoResult:
    """Undo the logged operation `entry_id`, whole or not at all; the undo is logged too
    (kind `undo`, `undoes` = `entry_id`)."""
    with session(root_dir, origin, "undo", wait=wait) as s:
        root, rep = s.root, s.rep
        entry = _check_entry(root_dir, entry_id)
        plans = _plan(root, entry)
        targets = []
        for p in plans:
            it = p.item
            target = write_changes(root, it, p.new)
            if p.comment is not None:
                now = read_local(it.path, it.repo.ws).new_comment
                set_new_comment(it.path, p.comment)
                target.fields["new_comment"] = {"old": now, "new": p.comment}
            targets.append(target)
            rep.add(it.repo.key, f"{target.address}: undone {', '.join(target.fields)}", address=target.address)
        s.entry = oplog.new_entry(origin, "undo", targets=targets, undoes=entry_id)
    return UndoResult(rep, s.entry.id, undone=entry_id)

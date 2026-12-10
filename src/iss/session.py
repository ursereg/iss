"""The order every writing operation follows (design 1.3, plan Decision 14).

Lock, a fresh `Root`, changes made outside an operation applied and logged as `external`, the
operation's own write, `refresh_lists`, save state, the operation's log entry, unlock.
"""

from __future__ import annotations

import re
from collections.abc import Callable, Generator
from contextlib import contextmanager
from contextvars import ContextVar
from dataclasses import dataclass, field
from datetime import UTC, datetime
from pathlib import Path
from typing import Any, Literal

from iss import lock, oplog
from iss.address import address_renames, repo_address
from iss.config import Repo, Root
from iss.errors import Refused
from iss.issuefile import append_comment, load_locals, set_new_comment, update_frontmatter
from iss.lists import all_items, ingest, refresh_lists
from iss.oplog import OpEntry, Target
from iss.report import Report
from iss.state import RepoState
from iss.textpatch import make_patch
from iss.util import slug

Origin = Literal["cli", "app"]
NUMBERED = re.compile(r"^(\d+)-")


@dataclass
class External:
    held: set[str]
    targets: list[Target]
    renames: dict[str, str] = field(default_factory=dict)


def utc_now() -> str:
    """The current UTC time as ISO, seconds (`updated` and filed comments of local issues)."""
    return datetime.now(UTC).replace(microsecond=0).isoformat()


def next_local_iid(root: Root, repo: Repo) -> int:
    """The number a new issue of the local repo gets: above every number its files use and never
    one handed out before (kept in the repo's state, so a deleted issue's number isn't reused).
    The `<n>-` prefix of every file name counts too, so an unreadable file's number isn't taken."""
    by_iid, _, _ = load_locals(repo)
    named = [int(m[1]) for p in repo.dir.iterdir() if (m := NUMBERED.match(p.name))] if repo.dir.is_dir() else []
    st = root.state.repos.setdefault(repo.key, RepoState())
    n = max(max([*by_iid, *named], default=0) + 1, st.next_iid or 1)
    st.next_iid = n + 1
    return n


def _number_local(root: Root, repo: Repo, rep: Report, write: bool, renames: dict[str, str]) -> None:
    """Give each hand-made `new-*.md` of a local repo its number and its `<iid>-<slug>.md` name."""
    _, new, _ = load_locals(repo)
    author = root.remotes[repo.remote].comment_author()
    for L in new:
        assert L.rec is not None  # load_locals keeps only files that parse
        n = next_local_iid(root, repo)
        if not write:
            rep.add(repo.key, f"{L.path.name}: would number #{n}", address=repo_address(root, repo, n))
            continue
        fm: dict[str, object] = {"iid": n, "updated": utc_now()}
        if not L.meta.get("author"):
            fm["author"] = author
        update_frontmatter(L.path, fm)
        dest = repo.dir / f"{n}-{slug(L.rec['title'])}.md"
        L.path.rename(dest)
        old, key = root.key(L.path), root.key(dest)
        renames[old] = key
        root.state.bubbles = [key if k == old else k for k in root.state.bubbles]
        rep.add(repo.key, f"{L.path.name} → {dest.name}: numbered #{n}", address=repo_address(root, repo, n))


def _file_local_comments(root: Root, repo: Repo, rep: Report, write: bool) -> list[Target]:
    """Move the text under `## New comment` of each local issue under `## Comments`."""
    by_iid, _, _ = load_locals(repo)
    author = root.remotes[repo.remote].comment_author()
    targets = []
    for iid, L in sorted(by_iid.items()):
        if not L.new_comment:
            continue
        addr = repo_address(root, repo, iid)
        if not write:
            rep.add(repo.key, f"#{iid}: would file comment", address=addr)
            continue
        now = utc_now()
        append_comment(L.path, author, now, L.new_comment)
        set_new_comment(L.path, "")
        update_frontmatter(L.path, {"updated": now})
        rep.add(repo.key, f"#{iid}: comment filed", address=addr)
        targets.append(Target(address=addr, key=root.key(L.path), repo=repo.key, comment_filed=True))
    return targets


def apply_external(root: Root, rep: Report, write: bool = True) -> External:
    """Apply changes made outside an operation: edits typed on BOARD.md / TODO.md lines go to
    the issue files (`ingest`; one target per issue written, with each field's old and new
    value); then, in every local repo of every workspace, hand-made `new-*.md` files are
    numbered (renames returned) and text under `## New comment` is filed (one target each).
    With `write=False` nothing is written; what would be done is reported."""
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
    renames: dict[str, str] = {}
    for ws in root.workspaces.values():
        for repo in ws.repos:
            if repo.local:
                _number_local(root, repo, rep, write, renames)
                targets += _file_local_comments(root, repo, rep, write)
    return External(held, targets, renames)


_rename_sinks: ContextVar[tuple[dict[str, str], ...]] = ContextVar("iss_rename_sinks", default=())


@contextmanager
def collect_renames() -> Generator[dict[str, str]]:
    """Collect, as old address -> new address, the issues the writing operations run inside
    (in this thread or context) rename: hand-made `new-*.md` of local repos numbered, and the
    issues a sync creates in GitLab. For the server, so an editor tab can follow its issue."""
    out: dict[str, str] = {}
    token = _rename_sinks.set((*_rename_sinks.get(), out))
    try:
        yield out
    finally:
        _rename_sinks.reset(token)


def note_renames(renamed: dict[str, str]) -> None:
    """Hand address renames to every `collect_renames` around the caller."""
    for sink in _rename_sinks.get():
        sink.update(renamed)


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
    """Run a writing operation in the shared order. On any exception the steps after the
    operation still run (files may hold list edits applied before it; on `Refused` its entry is
    logged if set, otherwise not) and the exception is re-raised, never masked by an error in
    those steps. `workspaces`: names checked before anything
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
        if ext.renames and _rename_sinks.get():
            note_renames(address_renames(root, ext.renames))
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
        except BaseException as e:
            if not isinstance(e, Refused):
                s.entry = None  # the failed operation isn't logged
            try:
                _finish(root_dir, s, track_todo)
            except Exception as err:  # the operation's error is the one to see
                e.add_note(f"finishing after it also failed: {err!r}")
            raise
        _finish(root_dir, s, track_todo)

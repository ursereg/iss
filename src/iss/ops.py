"""Issue operations (design 1.3): each takes the issues folder, does its work in a `session`
and returns data. The CLI prints the returned `Report`."""

from __future__ import annotations

import hashlib
import re
from collections.abc import Mapping, Sequence
from dataclasses import dataclass, field
from pathlib import Path
from typing import Any, Literal

from iss import oplog
from iss.address import all_repos, repo_address
from iss.config import Repo, Root, Workspace
from iss.errors import Refused, UserError
from iss.issuefile import (
    FIELDS,
    IssueMeta,
    IssueRecord,
    append_comment,
    load_base,
    load_base_one,
    load_locals,
    read_local,
    render_issue,
    revision,
    set_description,
    set_new_comment,
    update_frontmatter,
)
from iss.layout import report_unmapped, unmapped_dirs, write_gitignore
from iss.lists import (
    BUBBLE,
    Item,
    all_items,
    in_conflict,
    item_at,
    label_names,
    render_line,
    repo_of,
    resolve_link,
    tag_label,
    warn_unknown_tags,
)
from iss.merge import changed_fields, has_markers, split_markers
from iss.oplog import Target
from iss.report import Report
from iss.session import Origin, Session, next_local_iid, note_renames, session, utc_now
from iss.state import RepoState
from iss.textpatch import make_patch
from iss.todo import _check_revision as _check_todo_revision
from iss.todo import change_task, insert_line, parse_task, parse_todo, remove_line
from iss.util import fmt_dur, norm_due, norm_tags, norm_text, parse_dur, slug


@dataclass
class OpResult:
    report: Report
    entry_id: str | None = None


@dataclass
class ItemResult(OpResult):
    item: Item | None = None
    address: str = ""
    revision: str = ""


@dataclass
class ChangedIssue:
    address: str
    key: str
    fields: dict[str, tuple[Any, Any]]  # base value, file value; description as (None, None)


@dataclass
class StatusResult(OpResult):
    changed: list[ChangedIssue] = field(default_factory=list)
    conflicts: list[str] = field(default_factory=list)
    waiting_comments: list[str] = field(default_factory=list)
    new_issues: list[str] = field(default_factory=list)
    unmapped: list[str] = field(default_factory=list)  # folders, relative to the root
    unknown_tags: list[tuple[str, str]] = field(default_factory=list)  # (address, tag)
    never_synced: list[str] = field(default_factory=list)  # repo keys
    mapped_twice: dict[str, list[str]] = field(default_factory=dict)  # ref -> repo keys


def status(
    root_dir: Path, workspaces: list[str] | None = None, *, origin: Origin = "cli", wait: float | None = None
) -> StatusResult:
    """What changed locally, conflicts, waiting comments, new issues, unmapped folders, unknown tags."""
    with session(root_dir, origin, "status", wait=wait, workspaces=workspaces) as s:
        root, rep = s.root, s.rep
        wss = root.select(workspaces)
        res = StatusResult(rep)
        res.unknown_tags = warn_unknown_tags(root, rep, wss)
        for ws in wss:
            for g in ws.groups:
                if g.ref not in root.state.groups:
                    rep.add(f"{ws.name}/{g.project}", f"group {g.ref} not listed yet; run iss pull")
        report_unmapped(root, wss, rep)
        res.unmapped = [root.key(d) for ws in wss for d in unmapped_dirs(ws)]
        for ref, repos in root.mapped_more_than_once().items():
            keys = [r.key for r in repos]
            res.mapped_twice[ref] = keys
            rep.add(ref, f"mapped more than once ({', '.join(keys)}); their copies can differ", "warning")
        write_gitignore(root)
        for ws in wss:
            for repo in ws.repos:
                by_iid, new, errors = load_locals(repo)
                bases = load_base(root, repo)
                for e in errors:
                    rep.add(repo.key, f"✗ {e}")
                for iid, L in sorted(by_iid.items()):
                    rec = L.rec
                    assert rec is not None  # load_locals keeps only files that parse
                    addr = repo_address(root, repo, iid)
                    if in_conflict(repo, L):
                        rep.add(repo.key, f"#{iid}: ⚠ conflict to resolve ({L.path.name})", "conflict", addr)
                        res.conflicts.append(addr)
                        continue
                    base = bases.get(iid, {})
                    ch = [] if repo.local else changed_fields(rec, bases.get(iid))  # local: nothing to push
                    if ch:
                        detail = ", ".join(
                            f"{f}: {base.get(f)!r} → {rec[f]!r}" if f != "description" else "description" for f in ch
                        )
                        rep.add(repo.key, f"#{iid}: modified ({detail})", address=addr)
                        res.changed.append(
                            ChangedIssue(
                                addr,
                                root.key(L.path),
                                {f: (None, None) if f == "description" else (base.get(f), rec[f]) for f in ch},
                            )
                        )
                    if L.new_comment:
                        rep.add(repo.key, f"#{iid}: comment waiting to be posted", address=addr)
                        res.waiting_comments.append(addr)
                for L in [] if repo.local else new:  # local: hand-made files were numbered above
                    assert L.rec is not None
                    addr = repo_address(root, repo, "new-" + L.path.stem.removeprefix("new-"))
                    rep.add(repo.key, f"{L.path.name}: new issue “{L.rec['title']}”", address=addr)
                    res.new_issues.append(addr)
                last = (root.state.repos.get(repo.key) or RepoState()).last_sync
                if not last and not repo.local:
                    rep.add(repo.key, "never synced")
                    res.never_synced.append(repo.key)
    return res


def refresh(
    root_dir: Path, workspaces: list[str] | None = None, *, origin: Origin = "cli", wait: float | None = None
) -> OpResult:
    """Apply list edits and refresh BOARD/TODO/INDEX for all workspaces (`iss board`)."""
    with session(root_dir, origin, "board", wait=wait, workspaces=workspaces) as s:
        wss = s.root.select(workspaces)
        warn_unknown_tags(s.root, s.rep, wss)
        write_gitignore(s.root)
    return OpResult(s.rep)


def unpushed_fields(root: Root, it: Item) -> list[str]:
    """Fields that differ from the issue's last-synced snapshot: none for a local repo, all for an
    issue not yet created in GitLab."""
    if it.repo.local:
        return []
    iid = it.meta.get("iid")
    if iid in (None, ""):
        return list(FIELDS)
    return changed_fields(it.rec, load_base_one(root, it.repo, int(iid)))


def find_repo(root: Root, where: str) -> Repo:
    """The repo named by `workspace/project/repo`, or by a repo ref `remote:path` mapped once."""
    if ":" in where:
        found = [r for r in all_repos(root) if r.ref == where]
        mapped = [r for r in found if not r.catchall] or found
        if not mapped:
            raise UserError(f"no repo {where}")
        if len(mapped) > 1:
            keys = ", ".join(r.key for r in mapped)
            raise UserError(f"{where} is mapped more than once ({keys}); use workspace/project/repo")
        return mapped[0]
    try:
        wsn, proj, rname = where.split("/", 2)
    except ValueError:
        raise UserError("where must be workspace/project/repo") from None
    ws = root.select([wsn])[0]
    repo = next((r for r in ws.repos if r.project == proj and r.name == rname), None)
    if not repo:
        raise UserError(f"no repo {where}")
    return repo


def parse_new_line(ws: Workspace, words: list[str], known: dict[str, str], rep: Report, where: str) -> IssueRecord:
    """A new issue's fields from its line: `#column`, `#tag`, `!`..`!!!`, `[YYYY-MM-DD]`, `est:<dur>`;
    the other words are the title. Tags that don't fit are reported under `where` and left out."""
    tags: list[str] = []
    pr, due, est, column = 0, None, None, ws.columns.default
    title = []
    for w in words:
        if w.startswith("#") and len(w) > 1:
            if w[1:] in ws.columns.label:
                column = w[1:]
            else:
                lab, problem = tag_label(ws, w[1:], known)
                if problem:
                    rep.add(where, problem)
                else:
                    tags.append(lab)
        elif re.fullmatch(r"!{1,3}", w):
            pr = len(w)
        elif re.fullmatch(r"\[\d{4}-\d{2}-\d{2}\]", w):
            due = w[1:-1]
        elif w.startswith("est:"):
            est = parse_dur(w[4:])
        else:
            title.append(w)
    return IssueRecord(
        title=" ".join(title),
        description="",
        column=column,
        closed=False,
        tags=sorted(tags),
        priority=pr,
        due=due,
        estimate=est or 0,
    )


_file_revision = revision  # `edit_issue` has a parameter named revision


def new_issue(
    root_dir: Path, where: str, line: str, *, body: str = "", origin: Origin = "cli", wait: float | None = None
) -> ItemResult:
    """Write a new issue file in the repo `where` from a line as `iss new` takes it: on a GitLab
    repo `new-<slug>.md` (pushed to GitLab on the next sync); on a local repo `<iid>-<slug>.md`,
    numbered at once."""
    pre = Root(root_dir)
    repo = find_repo(pre, where)
    rep = Report()
    rec = parse_new_line(repo.ws, line.split(), label_names(pre), rep, where)
    rec["description"] = body
    with session(root_dir, origin, "new", wait=wait, rep=rep) as s:
        root = s.root
        repo = find_repo(root, where)
        meta: IssueMeta = {}
        if repo.local:
            iid = next_local_iid(root, repo)
            meta = {"iid": iid, "author": root.remotes[repo.remote].comment_author(), "updated": utc_now()}
            path = repo.dir / f"{iid}-{slug(rec['title'])}.md"
            address = repo_address(root, repo, iid)
        else:
            path = repo.dir / f"new-{slug(rec['title'])}.md"
            n = 2
            while path.exists():
                path = repo.dir / f"new-{slug(rec['title'])}-{n}.md"
                n += 1
            address = repo_address(root, repo, "new-" + path.stem.removeprefix("new-"))
        path.parent.mkdir(parents=True, exist_ok=True)
        path.write_text(render_issue(rec, meta, repo, []), encoding="utf-8")
        rev = revision(path)
        s.entry = oplog.new_entry(
            origin, "new", targets=[Target(address=address, key=root.key(path), repo=repo.key, revision=rev)]
        )
    return ItemResult(rep, s.entry.id, item_at(root, path), address, rev)


EDITABLE = ("title", "description", "column", "closed", "tags", "priority", "due", "estimate")


@dataclass
class ChangeSet:
    fields: dict[str, Any] = field(default_factory=dict)
    add_tags: list[str] = field(default_factory=list)
    remove_tags: list[str] = field(default_factory=list)
    todo_heading: str | None = None
    todo_remove: bool = False
    delete: bool = False


def _text_hash(text: str) -> str:
    return hashlib.sha256(text.encode("utf-8")).hexdigest()[:16]


def _tags(ws: Workspace, tags: Any, known: dict[str, str]) -> list[str]:
    out = []
    for t in norm_tags(tags):
        lab, problem = tag_label(ws, t, known)
        if problem:
            raise Refused(problem)
        out.append(lab)
    return out


def _norm_field(ws: Workspace, f: str, v: Any) -> Any:
    if f == "title":
        t = "" if v is None else str(v).strip()
        if not t:
            raise Refused("title can't be empty")
        return t
    if f == "description":
        return norm_text(v)
    if f == "column":
        if v not in ws.columns.label:
            raise Refused(f"workspace {ws.name} has no column {v}")
        return v
    if f == "closed":
        if not isinstance(v, bool):
            raise Refused(f"closed must be true or false, not {v!r}")
        return v
    if f == "priority":
        if isinstance(v, bool) or not isinstance(v, int) or not 0 <= v <= 3:
            raise Refused(f"priority must be 0 to 3, not {v!r}")
        return v
    try:
        if f == "due":
            return norm_due(v)
        if f == "estimate":
            if isinstance(v, bool):
                raise ValueError(f"bad estimate {v!r}")
            return max(0, v) if isinstance(v, int) else parse_dur(v)
    except ValueError as e:
        raise Refused(str(e)) from None
    raise AssertionError(f)


def check_changes(root: Root, it: Item, change: ChangeSet, known: dict[str, str]) -> dict[str, Any]:
    """The new values of the fields that actually change, normalised; `Refused` with the reason
    if one can't be applied."""
    if it.conflict:
        raise Refused(f"{root.address_of(it)}: conflict open; resolve it first")
    ws = it.repo.ws
    new: dict[str, Any] = {}
    for f, v in change.fields.items():
        if f not in EDITABLE:
            raise Refused(f"unknown field {f}")
        new[f] = _tags(ws, v, known) if f == "tags" else _norm_field(ws, f, v)
    if change.add_tags or change.remove_tags:
        tags = set(new.get("tags", it.rec["tags"]))
        tags |= set(_tags(ws, change.add_tags, known))
        tags -= set(_tags(ws, change.remove_tags, known))
        new["tags"] = sorted(tags)
    return {f: v for f, v in new.items() if v != it.rec[f]}


def write_changes(root: Root, it: Item, new: dict[str, Any]) -> Target:
    """Write the changed fields into the issue file, keeping every other byte of the body;
    returns the target with each field's old and new value."""
    fields: dict[str, dict[str, Any]] = {}
    fm = {}
    for f, v in new.items():
        if f == "description":
            continue
        fields[f] = {"old": it.rec[f], "new": v}
        fm[f] = fmt_dur(v) if f == "estimate" else v
    if new and it.repo.local:
        fm["updated"] = utc_now()
    if fm:
        update_frontmatter(it.path, fm)
    if "description" in new:
        old = it.rec["description"]
        set_description(it.path, new["description"])
        fields["description"] = {
            "diff": make_patch(old, new["description"]),
            "old_hash": _text_hash(old),
            "new_hash": _text_hash(new["description"]),
        }
    return Target(address=root.address_of(it), key=it.key, repo=it.repo.key, fields=fields)


@dataclass
class EditResult(ItemResult):
    pass


def _resolve_item(root: Root, address: str, cwd: Path | None = None) -> Item:
    r = root.resolve(address, cwd)
    if r.key is None:
        if r.candidates:
            msg = f"{address}: {r.problem or 'fits several issues'} ({', '.join(r.candidates)})"
            raise Refused(msg, candidates=r.candidates)
        raise Refused(f"{address}: {r.problem or 'no such issue'}")
    it = item_at(root, root.dir / r.key)
    if it is None:
        raise Refused(f"{address}: can't read {r.key}")
    return it


def edit_issue(
    root_dir: Path,
    address: str,
    changes: Mapping[str, Any],
    *,
    add_tags: Sequence[str] = (),
    remove_tags: Sequence[str] = (),
    new_comment: str | None = None,
    revision: str | None = None,
    origin: Origin = "cli",
    wait: float | None = None,
) -> EditResult:
    """Change an issue's fields and/or its new comment (filed at once on a local repo). With
    `revision`, refused if the file changed since the caller read it, also by an edit typed on a
    BOARD.md / TODO.md line (applied and logged as `external`; the operation's edit is not)."""
    rev_given = revision

    def check_revision(root: Root) -> None:
        if rev_given is not None and _file_revision(_resolve_item(root, address).path) != rev_given:
            raise Refused(f"{address} changed since revision {rev_given}; reload it")

    change = ChangeSet(fields=dict(changes), add_tags=list(add_tags), remove_tags=list(remove_tags))
    with session(root_dir, origin, "edit", wait=wait, before_external=check_revision) as s:
        root, rep = s.root, s.rep
        it = _resolve_item(root, address)
        addr = root.address_of(it)
        if rev_given is not None and _file_revision(it.path) != rev_given:  # a list edit just applied
            raise Refused(f"{address} changed outside the app; reload it")
        new = check_changes(root, it, change, label_names(root))
        target = write_changes(root, it, new)
        if new_comment is not None:
            text = norm_text(new_comment)
            if it.repo.local:
                if text:
                    now = utc_now()
                    append_comment(it.path, root.remotes[it.repo.remote].comment_author(), now, text)
                    if not new:
                        update_frontmatter(it.path, {"updated": now})
                    target.comment_filed = True
            else:
                old = read_local(it.path, it.repo.ws).new_comment
                if text != old:
                    set_new_comment(it.path, text)
                    target.fields["new_comment"] = {"old": old, "new": text}
        if target.fields or target.comment_filed:
            kind = "close" if list(target.fields) == ["closed"] and not target.comment_filed else "edit"
            what = ", ".join(target.fields) + (", comment filed" if target.comment_filed else "")
            rep.add(it.repo.key, f"{addr}: {what.lstrip(', ')}", address=addr)
            s.entry = oplog.new_entry(origin, kind, targets=[target])
    entry_id = s.entry.id if s.entry is not None else None
    return EditResult(rep, entry_id, item_at(root, it.path), addr, _file_revision(it.path))


def delete_issue(
    root_dir: Path, address: str, *, origin: Origin = "cli", wait: float | None = None, cwd: Path | None = None
) -> OpResult:
    """Delete a local repo's issue or one not yet created in GitLab: its TODO.md lines, then its
    file. GitLab issues are refused (close them instead). A relative file path is tried against
    `cwd` first, then the root."""
    with session(root_dir, origin, "delete", wait=wait, track_todo=True) as s:
        root, rep = s.root, s.rep
        it = _resolve_item(root, address, cwd)
        if not it.repo.local and it.meta.get("iid") not in (None, ""):
            raise Refused(f"{address} is a GitLab issue: close it instead (GitLab issues are never deleted)")
        addr = root.address_of(it)
        todo = root.dir / "TODO.md"
        removed = 0
        if todo.exists():
            text = todo.read_text(encoding="utf-8")
            lines = text.splitlines()
            items = all_items(root)
            for tl in reversed(parse_todo(text)):
                if tl.kind == "issue" and tl.parsed is not None:
                    key, _ = resolve_link(root, root.dir, tl.parsed["link"], items)
                    if key == it.key:
                        lines = remove_line(lines, tl.index)
                        removed += 1
            if removed:
                todo.write_text("\n".join(lines) + ("\n" if text.endswith("\n") else ""), encoding="utf-8")
        content = it.path.read_text(encoding="utf-8")
        it.path.unlink()
        root.state.bubbles = [k for k in root.state.bubbles if k != it.key]
        rep.add(it.repo.key, f"deleted {it.path.name}", address=addr)
        if removed:
            rep.add("TODO.md", f"removed {removed} line(s) linking to it")
        target = Target(address=addr, key=it.key, repo=it.repo.key, content=content)
        s.entry = oplog.new_entry(origin, "delete", targets=[target])
    return OpResult(rep, s.entry.id)


@dataclass
class MoveResult(ItemResult):
    moved_from: str = ""
    column: tuple[str, str] | None = None  # (old, new) when the move changed it


_IID_PREFIX = re.compile(r"^\d+-")


def relocate(s: Session, it: Item, dest: Path, fm: dict[str, Any], old_address: str, new_address: str) -> Item:
    """Move the issue file `it` to `dest` with the front-matter changes `fm` and the `repo:` of
    `dest`'s repo: every TODO.md line whose link resolves to it (found before the rename, also
    lines copied from a BOARD.md) is re-rendered for its new place, its bubble kept; the key
    rename goes to the lists and the address rename to `collect_renames`. Whole or not at all:
    `Refused` with nothing changed. Returns the item at `dest`."""
    root = s.root
    repo = repo_of(root, dest)
    if repo is None:
        raise Refused(f"{old_address}: {dest.parent} is not a repo folder")
    column = fm.get("column", it.rec["column"])
    if column not in repo.ws.columns.label:
        names = ", ".join(repo.ws.columns.names)
        raise Refused(f"{old_address}: column {column!r} is not a column of {repo.ws.name} ({names})")
    todo = root.dir / "TODO.md"
    text = todo.read_text(encoding="utf-8") if todo.exists() else ""
    items = all_items(root)
    hits: list[tuple[int, str]] = []
    for tl in parse_todo(text):
        if tl.kind == "issue" and tl.parsed is not None:
            key, _ = resolve_link(root, root.dir, tl.parsed["link"], items)
            if key == it.key:
                hits.append((tl.index, tl.parsed["indent"]))
    content = it.path.read_text(encoding="utf-8")
    update_frontmatter(it.path, {**fm, "repo": repo.ref})
    dest.parent.mkdir(parents=True, exist_ok=True)
    it.path.rename(dest)
    moved = item_at(root, dest)
    if moved is None:  # unreadable at its new place: put it back as it was
        dest.unlink()
        it.path.write_text(content, encoding="utf-8")
        raise Refused(f"{old_address}: would not be readable as {new_address}; nothing moved")
    old_key, new_key = it.key, moved.key
    root.state.bubbles = [new_key if k == old_key else k for k in root.state.bubbles]
    if hits:
        lines = text.splitlines()
        for i, indent in hits:
            lines[i] = render_line(moved, root.dir, indent) + (" " + BUBBLE if new_key in root.state.bubbles else "")
        todo.write_text("\n".join(lines) + ("\n" if text.endswith("\n") else ""), encoding="utf-8")
    s.renames[old_key] = new_key
    note_renames({old_address: new_address})
    return moved


def move_issue(
    root_dir: Path,
    address: str,
    to: str,
    *,
    revision: str | None = None,
    origin: Origin = "cli",
    wait: float | None = None,
    cwd: Path | None = None,
) -> MoveResult:
    """Move a local issue to another local repo (`to` as `find_repo` takes it) under the
    target's next number, keeping its content; its column is kept if the target workspace has
    it, else the target's default column. TODO.md lines pointing at it are rewritten in place.
    With `revision`, refused if the file changed since the caller read it."""
    rev_given = revision

    def check(root: Root) -> tuple[Item, Repo]:
        it = _resolve_item(root, address, cwd)
        if not it.repo.local:
            raise Refused(f"{address} is a GitLab issue: only local issues can be moved")
        target = find_repo(root, to)
        if not target.local:
            raise Refused(f"{to} is a GitLab repo: issues move only between local repos")
        if target.key == it.repo.key:
            raise Refused(f"{address} is already in {target.key}")
        if rev_given is not None and _file_revision(it.path) != rev_given:
            raise Refused(f"{address} changed since revision {rev_given}; reload it")
        return it, target

    def before(root: Root) -> None:  # before list edits are applied: a refusal writes nothing
        check(root)

    with session(root_dir, origin, "move", wait=wait, before_external=before) as s:
        root, rep = s.root, s.rep
        it, target = check(root)
        if rev_given is not None and _file_revision(it.path) != rev_given:  # a list edit just applied
            raise Refused(f"{address} changed outside the app; reload it")
        old_addr, src = root.address_of(it), it.repo
        n = next_local_iid(root, target)
        a = it.rec["column"]
        b = a if a in target.ws.columns.label else target.ws.columns.default
        fm: dict[str, Any] = {"iid": n, "updated": utc_now()}
        if b != a:
            fm["column"] = b
        new_addr = repo_address(root, target, n)
        dest = target.dir / f"{n}-{_IID_PREFIX.sub('', it.path.name)}"
        moved = relocate(s, it, dest, fm, old_addr, new_addr)
        rep.add(target.key, f"{old_addr} → {new_addr}" + (f", column {a} → {b}" if b != a else ""), address=new_addr)
        t = Target(
            address=old_addr,
            key=it.key,
            repo=src.key,
            fields={"column": {"old": a, "new": b}} if b != a else {},
            to_address=new_addr,
            to_key=moved.key,
            to_repo=target.key,
        )
        s.entry = oplog.new_entry(origin, "move", targets=[t], addresses=[old_addr, new_addr])
    return MoveResult(
        rep, s.entry.id, moved, new_addr, _file_revision(dest), moved_from=old_addr, column=(a, b) if b != a else None
    )


@dataclass
class PartResult:
    address: str  # "" for a plain task line of TODO.md
    ok: bool
    reason: str | None = None
    line: int | None = None  # the TODO.md line of a plain task


@dataclass
class BulkResult(OpResult):
    results: list[PartResult] = field(default_factory=list)


def _todo_keys(root: Root, lines: list[str], items: dict[str, Item]) -> list[str | None]:
    """The issue key each TODO.md line links to (None for other lines)."""
    out: list[str | None] = []
    for tl in parse_todo("\n".join(lines)):
        key = None
        if tl.kind == "issue" and tl.parsed is not None:
            key, _ = resolve_link(root, root.dir, tl.parsed["link"], items)
        out.append(key)
    return out


def _bulk_one(
    root: Root, it: Item, change: ChangeSet, lines: list[str], items: dict[str, Item], known: dict[str, str]
) -> tuple[Target | None, list[str], str]:
    """One issue of a bulk edit: checks everything first (`Refused` → nothing written), then
    writes the issue and returns its target (None if nothing changed), the new TODO.md lines
    and what was done."""
    listed = [i for i, k in enumerate(_todo_keys(root, lines, items)) if k == it.key]
    if change.delete and not it.repo.local and it.meta.get("iid") not in (None, ""):
        raise Refused("GitLab issue: close it instead")
    if change.todo_heading is not None and listed:
        raise Refused("already in TODO.md")
    if change.todo_remove and not listed:
        raise Refused("not in TODO.md")
    edits = change.fields or change.add_tags or change.remove_tags
    new = check_changes(root, it, change, known) if edits else {}
    done: list[str] = list(new)
    if change.delete:
        for i in reversed(listed):
            lines = remove_line(lines, i)
        content = it.path.read_text(encoding="utf-8")
        it.path.unlink()
        root.state.bubbles = [k for k in root.state.bubbles if k != it.key]
        done = ["deleted"] + ([f"removed {len(listed)} TODO line(s)"] if listed else [])
        target = Target(address=root.address_of(it), key=it.key, repo=it.repo.key, content=content)
        return target, lines, ", ".join(done)
    target = write_changes(root, it, new)
    if change.todo_heading is not None:
        fresh = item_at(root, it.path) or it
        lines = insert_line(lines, change.todo_heading, render_line(fresh, root.dir))
        done.append(f"sent to TODO under {change.todo_heading}")
    if change.todo_remove:
        for i in reversed(listed):
            lines = remove_line(lines, i)
        done.append("removed from TODO")
    return (target if done else None), lines, ", ".join(done)


TASK_FIELDS = ("closed", "priority", "due", "estimate", "tags")


def _bulk_task(lines: list[str], i: int, change: ChangeSet) -> tuple[str | None, str]:
    """One plain task line of a bulk edit: its new text (None: removed; the same text: nothing to
    change) and what was done, or `Refused` with the reason the task can't take the change.
    Close strikes it, reopen unstrikes it; tags are the task's own words (no labels)."""
    t = parse_task(lines[i]) if isinstance(i, int) and not isinstance(i, bool) and 0 <= i < len(lines) else None
    if t is None:
        raise Refused("not a plain task")
    if change.delete:
        raise Refused("a plain task can't be deleted; remove it from the TODO")
    if change.todo_heading is not None:
        raise Refused("already in TODO.md")
    for f in change.fields:
        if f not in TASK_FIELDS:
            raise Refused(f"a plain task has no {f}")
    fields = change.fields
    kw: dict[str, Any] = {}
    try:
        if "closed" in fields:
            if not isinstance(fields["closed"], bool):
                raise ValueError(f"closed must be true or false, not {fields['closed']!r}")
            kw["struck"] = fields["closed"]
        if "priority" in fields:
            kw["priority"] = fields["priority"]
        if "due" in fields:
            kw["due"] = norm_due(fields["due"]) or ""
        if "estimate" in fields:
            v = fields["estimate"]
            if isinstance(v, bool):
                raise ValueError(f"bad estimate {v!r}")
            kw["est"] = fmt_dur(max(0, v) if isinstance(v, int) else parse_dur(v)) or ""
        if "tags" in fields or change.add_tags or change.remove_tags:
            tags = norm_tags(fields["tags"]) if "tags" in fields else list(t["tags"])
            tags += [x for x in norm_tags(change.add_tags) if x not in tags]
            gone = set(norm_tags(change.remove_tags))
            kw["tags"] = [x for x in tags if x not in gone]
        if t["struck"] is None:  # `~~title~~ meta`: struck, as on issue lines; kept struck
            t["struck"] = True
        before = dict(t)
        new = change_task(t, **kw) if kw else lines[i]
    except ValueError as e:
        raise Refused(str(e)) from None
    if change.todo_remove:
        return None, "removed from TODO"
    changed = [k for k in ("struck", "priority", "due", "est", "tags") if before[k] != t[k]]
    if not changed:
        return lines[i], ""
    names = {"struck": "closed" if t["struck"] else "reopened", "est": "estimate"}
    return new, ", ".join(names.get(k, k) for k in changed)


def bulk_edit(
    root_dir: Path,
    addresses: Sequence[str],
    change: ChangeSet,
    *,
    todo_lines: Sequence[int] = (),
    todo_revision: str | None = None,
    origin: Origin = "cli",
    wait: float | None = None,
) -> BulkResult:
    """Apply one change set to each issue in turn (design 2.7): field changes (column, priority,
    due, estimate, close, reopen, ...), add/remove tags, send to TODO under `change.todo_heading`,
    remove from TODO, delete. An issue that can't take the change is skipped and listed with
    the reason, with nothing of it written; the rest go through. One log entry of kind `bulk`
    with every applied target and the TODO.md diff; none if nothing was applied.

    `todo_lines`: plain task lines of TODO.md in the selection (a TODO selection holds issues and
    plain tasks), changed first, as `_bulk_task` says; with `todo_revision`, refused before
    anything is applied if TODO.md isn't that revision. Their changes are in the entry's TODO.md
    diff, so an undo puts back everything or nothing."""
    edits = change.fields or change.add_tags or change.remove_tags
    if change.delete and (edits or change.todo_heading is not None or change.todo_remove):
        raise Refused("delete can't be combined with other changes")
    results: list[PartResult] = []
    check = _check_todo_revision(todo_revision) if todo_revision is not None else None
    with session(root_dir, origin, "bulk", wait=wait, track_todo=True, before_external=check) as s:
        root, rep = s.root, s.rep
        todo = root.dir / "TODO.md"
        text = todo.read_text(encoding="utf-8") if todo.exists() else None
        lines = [] if text is None else text.splitlines()
        if change.todo_heading is not None:
            try:
                insert_line(lines, change.todo_heading, "")
            except ValueError as e:
                raise Refused(str(e) if text is not None else "there is no TODO.md") from None
        tasks_changed, removed = False, []
        for i in dict.fromkeys(todo_lines):
            try:
                new_line, done = _bulk_task(lines, i, change)
            except Refused as e:
                results.append(PartResult("", False, str(e), i))
                rep.add("TODO.md", f"line {i}: skipped: {e}", "refused")
                continue
            results.append(PartResult("", True, None, i))
            if new_line is None:
                removed.append(i)
            elif new_line != lines[i]:
                lines[i] = new_line
            else:
                continue
            tasks_changed = True
            rep.add("TODO.md", f"line {i}: {done}")
        for i in sorted(removed, reverse=True):  # before the issues: their lines are found again
            lines = remove_line(lines, i)
        items = all_items(root)
        known = label_names(root)
        targets: list[Target] = []
        for address in addresses:
            addr, where = address, "bulk"
            try:
                it = _resolve_item(root, address)
                addr, where = root.address_of(it), it.repo.key
                target, lines, done = _bulk_one(root, it, change, lines, items, known)
            except Refused as e:
                reason = str(e)
                for p in (addr, address):
                    reason = reason.removeprefix(f"{p}: ")
                results.append(PartResult(addr, False, reason))
                rep.add(where, f"{addr}: skipped: {reason}", "refused", address=addr)
                continue
            results.append(PartResult(addr, True))
            if target is not None:
                targets.append(target)
                rep.add(where, f"{addr}: {done}", address=addr)
        if text is not None and lines != text.splitlines():
            todo.write_text("\n".join(lines) + ("\n" if text.endswith("\n") and lines else ""), encoding="utf-8")
        if targets or tasks_changed:
            s.entry = oplog.new_entry(origin, "bulk", targets=targets)
    return BulkResult(rep, s.entry.id if s.entry is not None else None, results)


@dataclass
class ConflictField:
    field: str
    mine: Any
    theirs: Any  # GitLab's value: the base snapshot's (sync saves it there with the conflict)
    note: str | None  # the `conflict:` map's text for this field


@dataclass
class ConflictInfo:
    address: str
    key: str
    revision: str
    fields: list[ConflictField]


def conflict_info(root: Root, it: Item) -> ConflictInfo:
    """One field per key of the file's `conflict:` map, plus `description` when it holds
    conflict markers (never on a local repo, where markers are just text)."""
    cmap = read_local(it.path, it.repo.ws).conflict or {}
    iid = it.meta.get("iid")
    base = None if it.repo.local or iid in (None, "") else load_base_one(root, it.repo, int(iid))
    fields = []
    for k, note in cmap.items():
        k = str(k)
        if k == "description":
            continue
        mine = it.rec.get(k)
        theirs = base.get(k) if base is not None and k in FIELDS else None
        fields.append(ConflictField(k, mine, theirs, None if note is None else str(note)))
    desc = it.rec["description"]
    markers = not it.repo.local and has_markers(desc)
    if "description" in cmap or markers:
        sides = split_markers(desc) if markers else None
        mine = sides[0] if sides else desc
        theirs = base["description"] if base is not None else sides[1] if sides else None
        note = cmap.get("description")
        fields.append(ConflictField("description", mine, theirs, None if note is None else str(note)))
    return ConflictInfo(root.address_of(it), it.key, revision(it.path), fields)


def conflicts(root_dir: Path) -> list[ConflictInfo]:
    """Every issue with a conflict to resolve. Read-only, takes no lock."""
    root = Root(root_dir)
    return [conflict_info(root, it) for it in all_items(root).values() if it.conflict]


def resolve_conflict(
    root_dir: Path,
    address: str,
    field: str,
    take: Literal["mine", "theirs", "value"],
    value: Any = None,
    *,
    revision: str | None = None,
    origin: Origin = "cli",
    wait: float | None = None,
) -> EditResult:
    """Settle one field of an issue's conflict, as the README says to by hand: write the chosen
    value (`mine`, GitLab's `theirs`, or `value`) and drop the field from the `conflict:` map
    (the map goes when empty). With `revision`, refused if the file changed since. Logged as kind
    `conflict`, which undo refuses."""
    rev_given = revision

    def check_revision(root: Root) -> None:
        if rev_given is not None and _file_revision(_resolve_item(root, address).path) != rev_given:
            raise Refused(f"{address} changed since revision {rev_given}; reload it")

    if take not in ("mine", "theirs", "value"):
        raise Refused(f"take must be mine, theirs or value, not {take!r}")
    with session(root_dir, origin, "conflict", wait=wait, before_external=check_revision) as s:
        root, rep = s.root, s.rep
        it = _resolve_item(root, address)
        addr = root.address_of(it)
        if rev_given is not None and _file_revision(it.path) != rev_given:  # a list edit just applied
            raise Refused(f"{address} changed outside the app; reload it")
        cf = next((f for f in conflict_info(root, it).fields if f.field == field), None)
        if cf is None:
            raise Refused(f"{address}: no conflict in {field}")
        cmap = dict(read_local(it.path, it.repo.ws).conflict or {})
        rest = {k: v for k, v in cmap.items() if str(k) != field}
        fm: dict[str, Any] = {"conflict": rest} if rest else {}
        remove = [] if rest or not cmap else ["conflict"]
        fields: dict[str, dict[str, Any]] = {}
        if field not in FIELDS:  # a hand-written key: nothing to write, the entry just goes
            if take != "mine":
                raise Refused(f"{address}: {field} is not an issue field; only mine can be taken")
            fields[field] = {"old": cf.note, "new": None}
        else:
            iid = it.meta.get("iid")
            snapshot = (
                not it.repo.local and iid not in (None, "") and load_base_one(root, it.repo, int(iid)) is not None
            )
            if take == "theirs" and cf.theirs is None and not snapshot:
                raise Refused(f"{address}: GitLab's {field} is not known (no snapshot); take mine or a value")
            chosen = cf.mine if take == "mine" else cf.theirs if take == "theirs" else value
            ws = it.repo.ws
            new = _tags(ws, chosen, label_names(root)) if field == "tags" else _norm_field(ws, field, chosen)
            old = it.rec[field]
            if field == "description":
                assert isinstance(new, str)
                set_description(it.path, new)
                fields[field] = {"diff": make_patch(old, new), "old_hash": _text_hash(old), "new_hash": _text_hash(new)}
            else:
                fm[field] = fmt_dur(new) if field == "estimate" else new
                fields[field] = {"old": old, "new": new}
        if fm or remove:
            update_frontmatter(it.path, fm, remove=remove)
        rep.add(it.repo.key, f"{addr}: conflict in {field} resolved ({take})", address=addr)
        target = Target(address=addr, key=it.key, repo=it.repo.key, fields=fields)
        s.entry = oplog.new_entry(origin, "conflict", targets=[target])
    return EditResult(rep, s.entry.id, item_at(root, it.path), addr, _file_revision(it.path))

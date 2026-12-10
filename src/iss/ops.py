"""Issue operations (design 1.3): each takes the issues folder, does its work in a `session`
and returns data. The CLI prints the returned `Report`."""

from __future__ import annotations

import re
from dataclasses import dataclass, field
from pathlib import Path
from typing import Any

from iss import oplog
from iss.address import all_repos, repo_address
from iss.config import Repo, Root, Workspace
from iss.errors import UserError
from iss.issuefile import FIELDS, IssueRecord, load_base, load_base_one, load_locals, render_issue, revision
from iss.layout import report_unmapped, unmapped_dirs, write_gitignore
from iss.lists import Item, item_at, label_names, tag_label, warn_unknown_tags
from iss.merge import changed_fields, has_markers
from iss.oplog import Target
from iss.report import Report
from iss.session import Origin, session
from iss.state import RepoState
from iss.util import parse_dur, slug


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
                    if L.conflict or has_markers(rec["description"]):
                        rep.add(repo.key, f"#{iid}: ⚠ conflict to resolve ({L.path.name})", "conflict", addr)
                        res.conflicts.append(addr)
                        continue
                    base = bases.get(iid, {})
                    ch = changed_fields(rec, bases.get(iid))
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
                for L in new:
                    assert L.rec is not None
                    addr = repo_address(root, repo, "new-" + L.path.stem.removeprefix("new-"))
                    rep.add(repo.key, f"{L.path.name}: new issue “{L.rec['title']}”", address=addr)
                    res.new_issues.append(addr)
                last = (root.state.repos.get(repo.key) or RepoState()).last_sync
                if not last:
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


def new_issue(
    root_dir: Path, where: str, line: str, *, body: str = "", origin: Origin = "cli", wait: float | None = None
) -> ItemResult:
    """Write a `new-<slug>.md` issue file in the repo `where` from a line as `iss new` takes it
    (pushed to GitLab on the next sync)."""
    pre = Root(root_dir)
    repo = find_repo(pre, where)
    rep = Report()
    rec = parse_new_line(repo.ws, line.split(), label_names(pre), rep, where)
    rec["description"] = body
    with session(root_dir, origin, "new", wait=wait, rep=rep) as s:
        root = s.root
        repo = find_repo(root, where)
        path = repo.dir / f"new-{slug(rec['title'])}.md"
        n = 2
        while path.exists():
            path = repo.dir / f"new-{slug(rec['title'])}-{n}.md"
            n += 1
        path.parent.mkdir(parents=True, exist_ok=True)
        path.write_text(render_issue(rec, {}, repo, []), encoding="utf-8")
        address = repo_address(root, repo, "new-" + path.stem.removeprefix("new-"))
        rev = revision(path)
        s.entry = oplog.new_entry(
            origin, "new", targets=[Target(address=address, key=root.key(path), repo=repo.key, revision=rev)]
        )
    return ItemResult(rep, s.entry.id, item_at(root, path), address, rev)

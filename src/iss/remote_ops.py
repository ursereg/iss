"""Operations that talk to the GitLab servers: sync and pull (design 1.3), with a progress callback
and log entries, and the read-only check, labels and boards. The CLI prints their results; stage 2
calls them from a worker thread."""

from __future__ import annotations

import re
from collections.abc import Callable
from contextlib import nullcontext
from dataclasses import dataclass, field
from pathlib import Path
from typing import Literal

from iss import lock, oplog
from iss.address import key_address
from iss.config import CONFIG, LabelPolicy, Marks, Repo, Root, RootConfig, load_model
from iss.errors import ApiError, Unreachable, UserError
from iss.gitlab import GitLab
from iss.inbox import InboxEvent, apply_inbox
from iss.layout import report_unmapped, write_gitignore
from iss.lists import refresh_lists, regen_todo
from iss.ops import OpResult
from iss.report import Entry, Report
from iss.session import Origin, apply_external
from iss.sync import inbox_server, refresh_groups, retire_catchall, sync_repo
from iss.vcs import git_commit


@dataclass(frozen=True)
class Progress:
    """`total`: mirrored repos selected for this run (grows if a group gains repos during it);
    `done`: repos finished (a skipped remote's repos count as finished)."""

    phase: Literal["remote", "repo", "inbox", "finish"]
    remote: str | None = None
    repo: str | None = None
    done: int = 0
    total: int = 0


@dataclass
class SyncResult(OpResult):
    renames: dict[str, str] = field(default_factory=dict)  # old address -> new address


def _address_renames(root: Root, renames: dict[str, str]) -> dict[str, str]:
    out = {}
    for old, new in renames.items():
        a, b = key_address(root, old), key_address(root, new)
        if a is not None and b is not None and a != b:
            out[a] = b
    return out


def _log(root_dir: Path, rep: Report, start: int, push: bool, origin: Origin, skipped: list[Entry]) -> str:
    """The run's entry, then one `sync` entry per conflict and per skipped remote or refused issue
    reported after `start`. Returns the run entry's id."""
    addresses = list(dict.fromkeys(e.address for e in rep.entries if e.address))
    run = oplog.new_entry(origin, "sync-push" if push else "sync-pull", addresses=addresses, report=rep.as_dicts())
    oplog.append(root_dir, run)
    for e in rep.entries[start:]:
        if e.kind == "conflict" or (e.kind == "refused" and e.address):
            kind = "conflict" if e.kind == "conflict" else "skipped"
            addrs = [e.address] if e.address else []
            oplog.append(root_dir, oplog.new_entry("sync", kind, addresses=addrs, report=[e.as_dict()]))
    for e in skipped:
        oplog.append(root_dir, oplog.new_entry("sync", "skipped", addresses=[], report=[e.as_dict()]))
    return run.id


def sync(
    root_dir: Path,
    *,
    push: bool,
    workspaces: list[str] | None = None,
    remotes: list[str] | None = None,
    dry_run: bool = False,
    new_labels: LabelPolicy | None = None,
    all_closed: bool = False,
    progress: Callable[[Progress], None] | None = None,
    origin: Origin = "cli",
    wait: float | None = None,
) -> SyncResult:
    """`iss sync` (push) / `iss pull`. Not dry: holds the lock for the whole run and logs it. Dry
    run: no lock, no log, nothing written."""
    what = "sync" if push else "pull"
    held_lock = nullcontext() if dry_run else lock.hold(root_dir, f"{origin} {what}", wait)
    with held_lock:
        return _sync(root_dir, push, workspaces, remotes, dry_run, new_labels, all_closed, progress, origin)


def _sync(
    root_dir: Path,
    push: bool,
    workspaces: list[str] | None,
    remotes: list[str] | None,
    dry_run: bool,
    new_labels: LabelPolicy | None,
    all_closed: bool,
    progress: Callable[[Progress], None] | None,
    origin: Origin,
) -> SyncResult:
    def tell(p: Progress) -> None:
        if progress is not None:
            progress(p)

    root = Root(root_dir)
    wss = root.select(workspaces)
    rep, renames = Report(), {}
    if not dry_run and (problem := git_commit(root, f"iss: snapshot before {'sync' if push else 'pull'}")):
        rep.add("git", f"git commit skipped: {problem}")
    ext_start = len(rep.entries)
    ext = apply_external(root, rep, write=not dry_run)
    held = frozenset(ext.held)
    if not dry_run:
        if ext.targets or ext.renames:
            oplog.append(
                root_dir,
                oplog.new_entry(
                    "external", "edit", targets=ext.targets, report=[e.as_dict() for e in rep.entries[ext_start:]]
                ),
            )
        refresh_lists(root, dict(ext.renames), held)
    start = len(rep.entries)
    skipped: list[Entry] = []
    events: list[InboxEvent] = []
    synced: set[str] = set()  # remote:path of mirrored repos synced this time
    by_remote: dict[str, list[Repo]] = {}
    for ws in wss:
        for repo in ws.repos:
            if not repo.catchall and not repo.local:  # catchall: synced by inbox_server; local: no server
                by_remote.setdefault(repo.remote, []).append(repo)
    for ws in wss:
        for g in ws.groups:
            by_remote.setdefault(g.spec.remote, [])
    server_inbox = {k for k, rc in root.remotes.items() if rc.inbox_workspace in {w.name for w in wss}}
    for k in sorted(server_inbox):
        by_remote.setdefault(k, [])
    selected = [r for r in by_remote if not remotes or r in remotes]
    counted = {r: len(by_remote[r]) for r in selected}
    total = sum(counted.values())
    done = 0
    for rname, repos in by_remote.items():
        if rname not in counted:
            continue
        base = done
        tell(Progress("remote", rname, done=done, total=total))
        try:
            gl = GitLab(rname, root.remotes[rname])
            try:
                gl.check()
            except Unreachable as e:
                rep.add(f"remote {rname}", f"✗ skipped, not reachable: {e}")
                skipped.append(rep.entries[-1])
                continue
            except ApiError as e:
                rep.add(f"remote {rname}", f"✗ skipped, token or access problem: {e}")
                skipped.append(rep.entries[-1])
                continue
            if push and gl.readonly:
                rep.add(f"remote {rname}", "read-only: pulling only, local changes stay local")
            try:
                refresh_groups(root, gl, rname, wss, rep)
            except Unreachable as e:
                rep.add(f"remote {rname}", f"✗ connection lost, stopping this remote: {e}")
                continue
            repos = [r for ws in wss for r in ws.repos if r.remote == rname and not r.catchall]
            if len(repos) > counted[rname]:  # the group lists gained repos
                total += len(repos) - counted[rname]
                counted[rname] = len(repos)
            policy = new_labels or root.remotes[rname].new_labels
            for repo in repos:
                try:
                    sync_repo(
                        root,
                        gl,
                        repo,
                        push and not gl.readonly,
                        dry_run,
                        rep,
                        renames,
                        held,
                        policy,
                        events,
                        all_closed=all_closed,
                    )
                    synced.add(repo.path)
                except Unreachable as e:
                    rep.add(f"remote {rname}", f"✗ connection lost, stopping this remote: {e}")
                    break
                except ApiError as e:
                    rep.add(repo.key, f"✗ {e}")
                done += 1
                tell(Progress("repo", rname, repo.key, done=done, total=total))
            else:
                if rname in server_inbox:
                    tell(Progress("inbox", rname, done=done, total=total))
                    try:
                        inbox_server(
                            root,
                            gl,
                            rname,
                            push and not gl.readonly,
                            dry_run,
                            rep,
                            renames,
                            held,
                            policy,
                            events,
                            frozenset(r.path for r in repos if r.path in synced),
                        )
                    except Unreachable as e:
                        rep.add(f"remote {rname}", f"✗ connection lost during inbox queries: {e}")
        finally:
            done = base + counted[rname]  # repos not reached on this remote count as finished
    retire_catchall(root, rep, renames, dry_run, set(counted))
    if renames and not dry_run:
        regen_todo(root, renames, held)  # so the inbox sees moved issues as listed
    apply_inbox(root, events, rep, dry_run)
    report_unmapped(root, wss, rep)
    entry_id = None
    if not dry_run:
        refresh_lists(root, renames, held)
        root.save_state()
        write_gitignore(root)
        entry_id = _log(root_dir, rep, start, push, origin, skipped)
        if problem := git_commit(root, f"iss: {'sync' if push else 'pull'}"):
            rep.add("git", f"git commit skipped: {problem}")
    tell(Progress("finish", done=done, total=total))
    return SyncResult(rep, entry_id, _address_renames(root, {**ext.renames, **renames}))


@dataclass
class RemoteCheck:
    name: str
    url: str | None
    local: bool
    ok: bool
    version: str | None
    error: str | None
    username: str | None


def check(root_dir: Path) -> list[RemoteCheck]:
    """`iss check`: which servers are reachable now. Reads only; no lock."""
    out = []
    for name, cfg in Root(root_dir).remotes.items():
        if cfg.local:
            out.append(RemoteCheck(name, None, True, True, None, None, cfg.username))
            continue
        version, error = None, None
        try:
            version = str(GitLab(name, cfg).check().get("version", "?"))
        except (Unreachable, ApiError) as e:
            error = str(e)
        out.append(RemoteCheck(name, cfg.url, cfg.local, error is None, version, error, cfg.username))
    return out


@dataclass
class RepoLabels:
    repo: str
    missing: list[str] = field(default_factory=list)
    project_only: list[str] = field(default_factory=list)
    created: list[str] = field(default_factory=list)


@dataclass
class LabelsResult(OpResult):
    repos: list[RepoLabels] = field(default_factory=list)


def labels(
    root_dir: Path,
    workspaces: list[str] | None = None,
    remotes: list[str] | None = None,
    create_group: bool = False,
) -> LabelsResult:
    """`iss labels`: which column and priority labels each mirrored repo is missing (or has only at
    project level); with `create_group`, creates the missing ones as group labels. Writes no file,
    takes no lock."""
    root = Root(root_dir)
    rep = Report()
    out: list[RepoLabels] = []
    by_remote: dict[str, list[Repo]] = {}
    for ws in root.select(workspaces):
        for repo in ws.repos:
            if not repo.catchall and not repo.local and (not remotes or repo.remote in remotes):
                by_remote.setdefault(repo.remote, []).append(repo)
    for rname, repos in by_remote.items():
        gl = GitLab(rname, root.remotes[rname])
        try:
            gl.check()
        except Unreachable as e:
            rep.add(f"remote {rname}", f"✗ skipped, not reachable: {e}")
            continue
        except ApiError as e:
            rep.add(f"remote {rname}", f"✗ skipped, token or access problem: {e}")
            continue
        for repo in repos:
            ws = repo.ws
            needed = sorted(ws.columns.labels) + [ws.prio.label[n] for n in sorted(ws.prio.label)]
            try:
                have = {l["name"]: l.get("is_project_label", False) for l in gl.labels(repo.path)}
            except ApiError as e:
                rep.add(repo.key, f"✗ can't read labels: {e}")
                continue
            res = RepoLabels(repo.key, [n for n in needed if n not in have], [n for n in needed if have.get(n)])
            out.append(res)
            group = repo.path.rpartition("/")[0]
            if res.missing:
                rep.add(repo.key, f"missing: {', '.join(res.missing)}")
            if res.project_only:
                rep.add(repo.key, f"project-level only: {', '.join(res.project_only)}")
            if create_group and res.missing:
                if not group:
                    rep.add(repo.key, f"✗ {repo.path} isn't in a group; can't create group labels")
                    continue
                for n in res.missing:
                    try:
                        gl.create_group_label(group, n)
                        res.created.append(n)
                        rep.add(repo.key, f"created group label {n} in {group}")
                    except ApiError as e:
                        rep.add(repo.key, f"✗ couldn't create group label {n} in {group} ({e})")
    return LabelsResult(rep, None, out)


def column_name(label: str) -> str:
    return re.sub(r"[^a-z0-9]+", "_", label.split("::")[-1].lower()).strip("_") or "col"


@dataclass
class BoardInfo:
    name: str
    id: int | None
    scope: list[str]  # premium board scope, e.g. "labels: qa"
    other_lists: int  # non-label lists (assignee/milestone/iteration): no column for them
    columns: dict[str, str | None]  # column name -> label, board order; "open": None for the Open list
    default_column: str
    unmarked: list[str]  # columns with no mark in iss.yaml


@dataclass
class BoardsResult:
    kind: str  # "group" or "project"
    path: str
    boards: list[BoardInfo]


def boards(root_dir: Path, path: str, remote: str | None = None) -> BoardsResult:
    """`iss boards`: a group's or repo's GitLab boards as ready-to-paste `columns:`. Reads only
    iss.yaml: this is the command that helps fix a broken workspace.yaml."""
    cfg = load_model(RootConfig, root_dir / CONFIG, CONFIG)
    remotes, marks = cfg.remotes, Marks(cfg.marks)
    servers = [k for k, rc in remotes.items() if not rc.local]
    if remote is not None and remote in remotes and remotes[remote].local:
        raise UserError(f"{remote} is a local remote; it has no boards")
    remote = remote or (servers[0] if len(servers) == 1 else None)
    if remote is None or remote not in servers:
        raise UserError(f"pick a remote with -r ({', '.join(servers)})")
    kind, raw = GitLab(remote, remotes[remote]).boards(path)
    out = []
    for b in raw:
        lists = sorted((l for l in b.get("lists") or [] if l.get("label")), key=lambda l: l.get("position", 0))
        other = [l for l in b.get("lists") or [] if not l.get("label")]
        scope = []
        if b.get("labels"):
            scope.append("labels: " + ", ".join(l["name"] for l in b["labels"]))
        if b.get("milestone"):
            scope.append(f"milestone: {b['milestone'].get('title')}")
        if b.get("assignee"):
            scope.append(f"assignee: {b['assignee'].get('username')}")
        columns: dict[str, str | None] = {}
        if not b.get("hide_backlog_list"):
            columns["open"] = None
        for l in lists:
            name = column_name(l["label"]["name"])
            while name in columns or name == "open":
                name += "_"
            columns[name] = l["label"]["name"]
        names = list(columns)
        out.append(
            BoardInfo(
                name=b.get("name"),
                id=b.get("id"),
                scope=scope,
                other_lists=len(other),
                columns=columns,
                default_column=names[0] if names else "open",
                unmarked=[n for n in names if n not in marks.by_column],
            )
        )
    return BoardsResult(kind, path, out)

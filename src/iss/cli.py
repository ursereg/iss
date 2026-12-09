"""iss: keep GitLab issues as plain markdown files and sync them when you ask.

Layout (the root is the folder that holds iss.yaml):

    iss.yaml                       GitLab servers ("remotes")
    <workspace>/workspace.yaml     board columns and priority labels
    <workspace>/BOARD.md           generated board, editable (move lines, edit tags)
    TODO.md                        your own list across all workspaces; issue lines get refreshed
    <workspace>/<project>/project.yaml   repos: name -> remote:group/path
    <workspace>/<project>/INDEX.md       generated index
    <workspace>/<project>/<repo>/<iid>-slug.md   one file per issue
    .sync/                         last-synced snapshots and sync state (don't edit)

Commands: init, check, status, board, new, pull, sync, schema.  Run `iss <cmd> -h`.
"""

from __future__ import annotations

import argparse
import json
import re
import shutil
import subprocess
import sys
from pathlib import Path

from iss import __version__
from iss.config import CONFIG, Marks, Repo, Root, RootConfig, find_root, load_model
from iss.errors import ApiError, Unreachable, UserError
from iss.gitlab import GitLab
from iss.inbox import InboxEvent, apply_inbox
from iss.issuefile import IssueRecord, load_base, load_locals, render_issue
from iss.layout import report_unmapped, write_gitignore
from iss.lists import ingest, label_names, refresh_lists, regen_todo, tag_label, warn_unknown_tags
from iss.merge import changed_fields, has_markers
from iss.report import Report
from iss.schema import SCHEMA_DIR, write_schemas
from iss.state import RepoState
from iss.sync import inbox_server, refresh_groups, retire_catchall, sync_repo
from iss.util import parse_dur, rel, slug
from iss.vcs import git_commit, git_top


def cmd_sync(args, push: bool):
    root = Root(find_root())
    wss = root.select(args.workspace)
    rep, renames = Report(), {}
    if not args.dry_run and (problem := git_commit(root, f"iss: snapshot before {'sync' if push else 'pull'}")):
        rep.add("git", f"git commit skipped: {problem}")
    held = ingest(root, rep, write=not args.dry_run)
    if not args.dry_run:
        refresh_lists(root, held=frozenset(held))
    events: list[InboxEvent] = []
    synced: set[str] = set()  # remote:path of mirrored repos synced this time
    by_remote: dict[str, list[Repo]] = {}
    for ws in wss:
        for repo in ws.repos:
            if not repo.catchall:  # synced by inbox_server, finds only
                by_remote.setdefault(repo.remote, []).append(repo)
    for ws in wss:
        for g in ws.groups:
            by_remote.setdefault(g.spec.remote, [])
    server_inbox = {k for k, rc in root.remotes.items() if rc.inbox_workspace in {w.name for w in wss}}
    for k in sorted(server_inbox):
        by_remote.setdefault(k, [])
    for rname, repos in by_remote.items():
        if args.remote and rname not in args.remote:
            continue
        gl = GitLab(rname, root.remotes[rname])
        try:
            gl.check()
        except Unreachable as e:
            rep.add(f"remote {rname}", f"✗ skipped, not reachable: {e}")
            continue
        except ApiError as e:
            rep.add(f"remote {rname}", f"✗ skipped, token or access problem: {e}")
            continue
        if push and gl.readonly:
            rep.add(f"remote {rname}", "read-only: pulling only, local changes stay local")
        try:
            refresh_groups(root, gl, rname, wss, rep)
        except Unreachable as e:
            rep.add(f"remote {rname}", f"✗ connection lost, stopping this remote: {e}")
            continue
        repos = [r for ws in wss for r in ws.repos if r.remote == rname and not r.catchall]
        for repo in repos:
            try:
                policy = getattr(args, "new_labels", None) or root.remotes[rname].new_labels
                sync_repo(
                    root,
                    gl,
                    repo,
                    push and not gl.readonly,
                    args.dry_run,
                    rep,
                    renames,
                    frozenset(held),
                    policy,
                    events,
                    all_closed=args.all_closed,
                )
                synced.add(repo.path)
            except Unreachable as e:
                rep.add(f"remote {rname}", f"✗ connection lost, stopping this remote: {e}")
                break
            except ApiError as e:
                rep.add(repo.key, f"✗ {e}")
        else:
            if rname in server_inbox:
                policy = getattr(args, "new_labels", None) or root.remotes[rname].new_labels
                try:
                    inbox_server(
                        root,
                        gl,
                        rname,
                        push and not gl.readonly,
                        args.dry_run,
                        rep,
                        renames,
                        frozenset(held),
                        policy,
                        events,
                        frozenset(r.path for r in repos if r.path in synced),
                    )
                except Unreachable as e:
                    rep.add(f"remote {rname}", f"✗ connection lost during inbox queries: {e}")
    retire_catchall(root, rep, renames, args.dry_run, {k for k in by_remote if not args.remote or k in args.remote})
    if renames and not args.dry_run:
        regen_todo(root, renames, frozenset(held))  # so the inbox sees moved issues as listed
    apply_inbox(root, events, rep, args.dry_run)
    report_unmapped(root, wss, rep)
    if not args.dry_run:
        refresh_lists(root, renames, frozenset(held))
        root.save_state()
        write_gitignore(root)
        if problem := git_commit(root, f"iss: {'sync' if push else 'pull'}"):
            rep.add("git", f"git commit skipped: {problem}")
    rep.show()


def cmd_status(args):
    root = Root(find_root())
    rep = Report()
    held = ingest(root, rep)
    refresh_lists(root, held=frozenset(held))
    warn_unknown_tags(root, rep, root.select(args.workspace))
    for ws in root.select(args.workspace):
        for g in ws.groups:
            if g.ref not in root.state.groups:
                rep.add(f"{ws.name}/{g.project}", f"group {g.ref} not listed yet; run iss pull")
    report_unmapped(root, root.select(args.workspace), rep)
    write_gitignore(root)
    for ws in root.select(args.workspace):
        for repo in ws.repos:
            by_iid, new, errors = load_locals(repo)
            bases = load_base(root, repo)
            for e in errors:
                rep.add(repo.key, f"✗ {e}")
            for iid, L in sorted(by_iid.items()):
                if L.conflict or has_markers(L.rec["description"]):
                    rep.add(repo.key, f"#{iid}: ⚠ conflict to resolve ({L.path.name})")
                    continue
                ch = changed_fields(L.rec, bases.get(iid))
                if ch:
                    detail = ", ".join(
                        f"{f}: {bases.get(iid, {}).get(f)!r} → {L.rec[f]!r}" if f != "description" else "description"
                        for f in ch
                    )
                    rep.add(repo.key, f"#{iid}: modified ({detail})")
                if L.new_comment:
                    rep.add(repo.key, f"#{iid}: comment waiting to be posted")
            for L in new:
                rep.add(repo.key, f"{L.path.name}: new issue “{L.rec['title']}”")
            last = (root.state.repos.get(repo.key) or RepoState()).last_sync
            if not last:
                rep.add(repo.key, "never synced")
    root.save_state()
    rep.show()


def cmd_board(args):
    root = Root(find_root())
    rep = Report()
    root.select(args.workspace)  # still validates the names
    held = ingest(root, rep)
    refresh_lists(root, held=frozenset(held))
    warn_unknown_tags(root, rep, root.select(args.workspace))
    write_gitignore(root)
    root.save_state()
    rep.show()


def cmd_new(args):
    root = Root(find_root())
    try:
        wsn, proj, rname = args.where.split("/", 2)
    except ValueError:
        raise UserError("where must be workspace/project/repo") from None
    ws = root.select([wsn])[0]
    repo = next((r for r in ws.repos if r.project == proj and r.name == rname), None)
    if not repo:
        raise UserError(f"no repo {args.where}")
    words, tags, pr, due, est, column = args.title.split() + (args.extra or []), [], 0, None, None, ws.columns.default
    title = []
    rep = Report()
    known = label_names(root)
    for w in words:
        if w.startswith("#") and len(w) > 1:
            if w[1:] in ws.columns.label:
                column = w[1:]
            else:
                lab, problem = tag_label(ws, w[1:], known)
                if problem:
                    rep.add(args.where, problem)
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
    rec = IssueRecord(
        title=" ".join(title),
        description=args.body or "",
        column=column,
        closed=False,
        tags=sorted(tags),
        priority=pr,
        due=due,
        estimate=est or 0,
    )
    path = repo.dir / f"new-{slug(rec['title'])}.md"
    n = 2
    while path.exists():
        path = repo.dir / f"new-{slug(rec['title'])}-{n}.md"
        n += 1
    path.parent.mkdir(parents=True, exist_ok=True)
    held = ingest(root, rep)  # apply pending list edits first, or the refresh would drop them
    path.write_text(render_issue(rec, {}, repo, []), encoding="utf-8")
    refresh_lists(root, held=frozenset(held))
    root.save_state()
    if rep.lines:
        rep.show()
    print(f"created {rel(path, Path.cwd())} (pushed to GitLab on next `iss sync`)")


def column_name(label: str) -> str:
    return re.sub(r"[^a-z0-9]+", "_", label.split("::")[-1].lower()).strip("_") or "col"


def cmd_boards(args):
    # reads only iss.yaml: this is the command that helps fix a broken workspace.yaml
    cfg = load_model(RootConfig, find_root() / CONFIG, CONFIG)
    remotes, marks = cfg.remotes, Marks(cfg.marks)
    remote = args.remote or (next(iter(remotes)) if len(remotes) == 1 else None)
    if remote is None or remote not in remotes:
        raise UserError(f"pick a remote with -r ({', '.join(map(str, remotes))})")
    kind, boards = GitLab(remote, remotes[remote]).boards(args.path)
    if not boards:
        print(f"{kind} {args.path} has no boards")
        return
    for b in boards:
        lists = sorted((l for l in b.get("lists") or [] if l.get("label")), key=lambda l: l.get("position", 0))
        other = [l for l in b.get("lists") or [] if not l.get("label")]
        print(f"\n# {kind} board “{b.get('name')}” (id {b.get('id')})")
        scope = []
        if b.get("labels"):
            scope.append("labels: " + ", ".join(l["name"] for l in b["labels"]))
        if b.get("milestone"):
            scope.append(f"milestone: {b['milestone'].get('title')}")
        if b.get("assignee"):
            scope.append(f"assignee: {b['assignee'].get('username')}")
        if scope:
            print(f"# scope (premium): {'; '.join(scope)}  -> consider a repo `query:` filter")
        if other:
            print(f"# {len(other)} non-label list(s) (assignee/milestone/iteration) can't map to a column; skipped")
        print("columns:")
        names = []
        if not b.get("hide_backlog_list"):
            print("  open: null          # GitLab's Open list: no board label")
            names.append("open")
        for l in lists:
            name = column_name(l["label"]["name"])
            while name in names or name == "open":
                name += "_"
            names.append(name)
            print(f"  {name}: {json.dumps(l['label']['name'])}")
        print(f"default_column: {names[0] if names else 'open'}")
        unmarked = [n for n in names if n not in marks.by_column]
        if unmarked:
            print(f"# no mark yet (add to marks: in iss.yaml): {', '.join(unmarked)}")


def cmd_labels(args):
    """Which column and priority labels each mirrored repo is missing (or has only at project level)."""
    root = Root(find_root())
    rep = Report()
    by_remote: dict[str, list[Repo]] = {}
    for ws in root.select(args.workspace):
        for repo in ws.repos:
            if not repo.catchall and (not args.remote or repo.remote in args.remote):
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
            missing = [n for n in needed if n not in have]
            project_only = [n for n in needed if have.get(n)]
            group = repo.path.rpartition("/")[0]
            if missing:
                rep.add(repo.key, f"missing: {', '.join(missing)}")
            if project_only:
                rep.add(repo.key, f"project-level only: {', '.join(project_only)}")
            if args.create_group and missing:
                if not group:
                    rep.add(repo.key, f"✗ {repo.path} isn't in a group; can't create group labels")
                    continue
                for n in missing:
                    try:
                        gl.create_group_label(group, n)
                        rep.add(repo.key, f"created group label {n} in {group}")
                    except ApiError as e:
                        rep.add(repo.key, f"✗ couldn't create group label {n} in {group} ({e})")
    rep.show()


def cmd_check(args):
    root = Root(find_root())
    for name, cfg in root.remotes.items():
        try:
            v = GitLab(name, cfg).check()
            print(f"✓ {name}  {cfg.url}  GitLab {v.get('version', '?')}")
        except (Unreachable, ApiError) as e:
            print(f"✗ {name}  {cfg.url}  {e}")
        if not cfg.username:
            print(f"  {name}: no username: set, so assigned/mention triggers are off")


INIT_CONFIG = """\
# yaml-language-server: $schema=.schema/iss.schema.json
# GitLab servers. Each workspace's projects point at repos as  <remote>:<group/path>.
# Token: token_env (env var), or token_cmd (e.g. "pass show gitlab/work"). Needs `api` scope.
remotes:
  work:
    url: https://gitlab.example.com
    token_env: GITLAB_WORK_TOKEN
    timeout: 8            # seconds; unreachable servers (VPN off) are skipped
    # readonly: true      # never write to this server: `sync` only pulls (pair with a read_api token)
defaults:
  closed_days: 30         # closed issues: first pull fetches this far back; board shows this long
# Checkbox marks -> board columns (first column = the one used when you change the mark).
# marks:
#   " ": [backlog, todo]
#   "/": [doing]
#   "h": [on_hold]
#   "x": [done]
"""


INIT_WORKSPACE = """\
# yaml-language-server: $schema=../.schema/workspace.schema.json
# Board columns, in board order: column name -> GitLab label (null = no label, like GitLab's Open list).
# Every column needs a mark in iss.yaml `marks:`. Closed/open is separate: cross a line out to close it.
# `iss boards <group-or-repo>` prints this block for an existing GitLab board.
columns:
  backlog: "status::backlog"
  todo: "status::todo"
  doing: "status::doing"
  on_hold: "status::on_hold"
  done: "status::done"
default_column: backlog   # issues without a board label land here
priority:                 # ! !! !!!  <->  these labels
  1: "priority::low"
  2: "priority::medium"
  3: "priority::high"
"""


INIT_PROJECT = """\
# yaml-language-server: $schema=../../.schema/project.schema.json
# Repos in this project:  <folder name>: <remote>:<group/path>
# Long form allows a filter passed to the GitLab issues API, e.g. only yours:
#   web: {remote: work, path: group/web, query: {scope: assigned_to_me}}
repos:
  api: work:group/api
"""


def cmd_schema(args):
    root = find_root()
    changed = write_schemas(root)
    for p in changed:
        print(f"wrote {rel(p, root)}")
    if not changed:
        print(f"{SCHEMA_DIR}/ is up to date")


def cmd_init(args):
    d = Path(args.dir).expanduser()
    if (d / CONFIG).exists():
        raise UserError(f"{d / CONFIG} already exists")
    (d / "work" / "example").mkdir(parents=True, exist_ok=True)
    (d / CONFIG).write_text(INIT_CONFIG)
    (d / "work" / "workspace.yaml").write_text(INIT_WORKSPACE)
    (d / "work" / "example" / "project.yaml").write_text(INIT_PROJECT)
    write_schemas(d)
    top = git_top(d)
    if top is None:
        if shutil.which("git"):
            subprocess.run(["git", "init", "-q", str(d)], check=False)
    elif (
        subprocess.run(["git", "-C", str(top), "check-ignore", "-q", str(d.resolve())], capture_output=True).returncode
        == 0
    ):
        print(f"inside the git repo at {top}, which ignores this folder: iss won't commit")
    else:
        print(f"inside the git repo at {top}; iss commits its own folder there")
    print(f"initialised {d}\nedit {d / CONFIG} and work/example/project.yaml, then: iss check && iss pull")


def main(argv=None):
    ap = argparse.ArgumentParser(prog="iss", description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("--version", action="version", version=f"iss {__version__}")
    sub = ap.add_subparsers(dest="cmd", required=True)
    p = sub.add_parser("init", help="create a starter iss.yaml + example workspace")
    p.add_argument("dir", nargs="?", default=".")
    p.set_defaults(fn=cmd_init)
    p = sub.add_parser("boards", help="show a group's/repo's GitLab boards as ready-to-paste columns: config")
    p.add_argument("path", help="group (e.g. mygroup) or repo path (group/repo)")
    p.add_argument("-r", "--remote")
    p.set_defaults(fn=cmd_boards)
    p = sub.add_parser("labels", help="check column/priority labels exist (at group level) in mirrored repos")
    p.add_argument("workspace", nargs="*")
    p.add_argument("-r", "--remote", action="append", help="only this remote (repeatable)")
    p.add_argument("--create-group", action="store_true", help="create missing ones in each repo's group")
    p.set_defaults(fn=cmd_labels)
    p = sub.add_parser(
        "schema", help=f"write JSON Schema for the config files to {SCHEMA_DIR}/ (editor autocompletion)"
    )
    p.set_defaults(fn=cmd_schema)
    p = sub.add_parser("check", help="which GitLab servers are reachable right now")
    p.set_defaults(fn=cmd_check)
    for name, fn, hlp in (
        ("status", cmd_status, "offline: what changed locally, conflicts, pending comments"),
        ("board", cmd_board, "offline: apply list edits, refresh BOARD/TODO/INDEX for all workspaces"),
    ):
        p = sub.add_parser(name, help=hlp)
        p.add_argument("workspace", nargs="*")
        p.set_defaults(fn=fn)
    for name, push, hlp in (
        ("pull", False, "fetch and merge remote changes; never writes to GitLab"),
        ("sync", True, "pull, then push local changes, comments and new issues"),
    ):
        p = sub.add_parser(name, help=hlp)
        p.add_argument("workspace", nargs="*")
        p.add_argument("-r", "--remote", action="append", help="only this remote (repeatable)")
        p.add_argument("-n", "--dry-run", action="store_true", help="show what would happen, change nothing")
        p.add_argument(
            "--all-closed", action="store_true", help="fetch every closed issue, not only the closed_days window"
        )
        if push:
            g = p.add_mutually_exclusive_group()
            g.add_argument(
                "--project-labels",
                dest="new_labels",
                action="store_const",
                const="project",
                help="let GitLab create unknown labels in the project",
            )
            g.add_argument(
                "--group-labels",
                dest="new_labels",
                action="store_const",
                const="group",
                help="create unknown labels in the repo's group first",
            )
        p.set_defaults(fn=lambda a, push=push: cmd_sync(a, push), new_labels=None)
    p = sub.add_parser("new", help='new local issue: iss new work/proj/repo "Title #tag !! [2026-12-20] est:2h"')
    p.add_argument("where")
    p.add_argument("title")
    p.add_argument("extra", nargs="*")
    p.add_argument("-b", "--body", help="description")
    p.set_defaults(fn=cmd_new)
    args = ap.parse_args(argv)
    try:
        args.fn(args)
    except UserError as e:
        print(f"iss: {e}", file=sys.stderr)
        return 2
    return 0

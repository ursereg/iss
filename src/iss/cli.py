"""iss: keep GitLab issues as plain markdown files and sync them when you ask.

Layout (the root is the folder that holds iss.yaml):

    iss.yaml                       GitLab servers ("remotes")
    <workspace>/workspace.yaml     board columns and priority labels
    <workspace>/BOARD.md           generated board, editable (move lines, edit tags)
    TODO.md                        your own list across all workspaces; issue lines get refreshed
    <workspace>/<project>/project.yaml   repos: name -> remote:group/path
    <workspace>/<project>/INDEX.md       generated index
    <workspace>/<project>/<repo>/<iid>-slug.md   one file per issue
    .sync/                         last-synced snapshots, sync state, write lock, operation log (don't edit)

Commands: init, check, status, board, new, delete, move, pull, sync, boards, labels, schema, serve.  Run `iss <cmd> -h`.
"""

from __future__ import annotations

import argparse
import json
import shutil
import subprocess
import sys
from pathlib import Path

from iss import __version__, ops, remote_ops
from iss.config import CONFIG, RootConfig, find_root, load_model
from iss.errors import UserError
from iss.report import Report
from iss.schema import SCHEMA_DIR, write_schemas
from iss.server import DEFAULT_PORT
from iss.util import rel
from iss.vcs import git_top


def check_remotes(root: Path, names: list[str] | str | None) -> None:
    """`-r NAME` must name a remote in iss.yaml; an unknown one is an error, not "nothing to do"."""
    if not names:
        return
    known = list(load_model(RootConfig, root / CONFIG, CONFIG).remotes)
    for name in [names] if isinstance(names, str) else names:
        if name not in known:
            raise UserError(f"no remote named '{name}' (remotes: {', '.join(known) or 'none'})")


def cmd_sync(args, push: bool):
    root = find_root()
    check_remotes(root, args.remote)
    remote_ops.sync(
        root,
        push=push,
        workspaces=args.workspace,
        remotes=args.remote,
        dry_run=args.dry_run,
        new_labels=getattr(args, "new_labels", None),
        all_closed=args.all_closed,
    ).report.show()


def cmd_status(args):
    ops.status(find_root(), args.workspace).report.show()


def cmd_board(args):
    ops.refresh(find_root(), args.workspace).report.show()


def cmd_new(args):
    line = " ".join([args.title, *(args.extra or [])])
    res = ops.new_issue(find_root(), args.where, line, body=args.body or "")
    if res.report.lines:
        res.report.show()
    assert res.item is not None
    path = rel(res.item.path, Path.cwd())
    if res.item.repo.local:
        print(f"created {path} ({res.address})")
    else:
        print(f"created {path} (pushed to GitLab on next `iss sync`)")


def cmd_delete(args):
    ops.delete_issue(find_root(), args.address, cwd=Path.cwd()).report.show()


def cmd_move(args):
    res = ops.move_issue(find_root(), args.address, args.to, cwd=Path.cwd())
    others = [e for e in res.report.entries if e.address != res.address]
    if others:
        rep = Report()
        rep.entries = others
        rep.show()
    print(f"moved {res.moved_from} → {res.address}")
    if res.column is not None:
        print(f"  column: {res.column[0]} → {res.column[1]}")


def cmd_boards(args):
    root = find_root()
    check_remotes(root, args.remote)
    res = remote_ops.boards(root, args.path, args.remote)
    if not res.boards:
        print(f"{res.kind} {res.path} has no boards")
        return
    for b in res.boards:
        print(f"\n# {res.kind} board “{b.name}” (id {b.id})")
        if b.scope:
            print(f"# scope (premium): {'; '.join(b.scope)}  -> consider a repo `query:` filter")
        if b.other_lists:
            print(f"# {b.other_lists} non-label list(s) (assignee/milestone/iteration) can't map to a column; skipped")
        print("columns:")
        for name, label in b.columns.items():
            if label is None:
                print("  open: null          # GitLab's Open list: no board label")
            else:
                print(f"  {name}: {json.dumps(label)}")
        print(f"default_column: {b.default_column}")
        if b.unmarked:
            print(f"# no mark yet (add to marks: in iss.yaml): {', '.join(b.unmarked)}")


def cmd_labels(args):
    """Which column and priority labels each mirrored repo is missing (or has only at project level)."""
    root = find_root()
    check_remotes(root, args.remote)
    remote_ops.labels(root, args.workspace, args.remote, args.create_group).report.show()


def cmd_check(args):
    for c in remote_ops.check(find_root()):
        if c.local:
            print(f"✓ {c.name}  local")
            continue
        if c.ok:
            print(f"✓ {c.name}  {c.url}  GitLab {c.version}")
        else:
            print(f"✗ {c.name}  {c.url}  {c.error}")
        if not c.username:
            print(f"  {c.name}: no username: set, so assigned/mention triggers are off")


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


def cmd_serve(args):
    import iss.server

    if iss.server.missing_web_deps():
        raise UserError(iss.server.INSTALL_HINT)
    from iss.server.run import serve

    serve(find_root(), port=args.port, open_browser=args.open, allow_origins=args.allow_origin, host=args.host)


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
    p = sub.add_parser("delete", help="delete a local issue, or a new one not yet created in GitLab")
    p.add_argument("address")
    p.set_defaults(fn=cmd_delete)
    p = sub.add_parser("move", help="move a local issue to another local repo: iss move me:mgmt#3 work/notes/notes")
    p.add_argument("address")
    p.add_argument("to", help="workspace/project/repo, or a repo ref such as me:notes")
    p.set_defaults(fn=cmd_move)
    p = sub.add_parser("serve", help="run the local web app on 127.0.0.1")
    p.add_argument(
        "--host",
        default="127.0.0.1",
        metavar="ADDR",
        help="address to listen on (default 127.0.0.1); 0.0.0.0 in a container whose port is published "
        "to the host's 127.0.0.1: requests must still ask for 127.0.0.1 or localhost",
    )
    p.add_argument("--port", type=int, default=DEFAULT_PORT, help=f"port to listen on (default {DEFAULT_PORT})")
    p.add_argument("--open", action="store_true", help="open the app in the browser once it runs")
    p.add_argument(
        "--allow-origin",
        action="append",
        default=[],
        metavar="URL",
        help="also accept this loopback origin, e.g. the frontend dev server http://localhost:5173",
    )
    p.set_defaults(fn=cmd_serve)
    args = ap.parse_args(argv)
    try:
        args.fn(args)
    except UserError as e:
        print(f"iss: {e}", file=sys.stderr)
        return 2
    return 0

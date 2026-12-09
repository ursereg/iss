from __future__ import annotations

import json
import os
import re
from dataclasses import dataclass, field
from pathlib import Path

from iss.errors import UserError
from iss.util import load_yaml, rel

CONFIG = "iss.yaml"


SYNC_DIR = ".sync"


DEFAULT_PRIORITY = {1: "priority::low", 2: "priority::medium", 3: "priority::high"}


DEFAULT_MARKS = {" ": ["backlog", "todo"], "/": ["doing"], "h": ["on_hold"], "x": ["done"]}


DEFAULT_COLUMNS = {c: f"status::{c}" for c in ("backlog", "todo", "doing", "on_hold", "done")}


class Marks:
    """The user's checkbox marks (iss.yaml `marks:`): mark -> columns, first one is the default."""

    def __init__(self, cfg: dict | None):
        self.cols: dict[str, list[str]] = {}
        self.by_column: dict[str, str] = {}
        for mark, cols in (cfg or DEFAULT_MARKS).items():
            mark = str(mark)
            if len(mark) != 1:
                raise UserError(f"marks: {mark!r} must be a single character")
            cols = [str(c) for c in (cols if isinstance(cols, list) else [cols])]
            for c in cols:
                if c in self.by_column:
                    raise UserError(f"marks: column {c!r} is in both [{self.by_column[c]}] and [{mark}]")
                self.by_column[c] = mark
            self.cols[mark] = cols

    def mark_of(self, column: str) -> str:
        return self.by_column.get(column, " ")

    def columns_of(self, mark: str) -> list[str]:
        if mark not in self.cols and mark == "X":
            mark = "x"
        return list(self.cols.get(mark, []))


class Columns:
    """A workspace's board columns (workspace.yaml `columns:`): name -> GitLab label or null."""

    def __init__(self, cfg: dict, where: str):
        if "flow" in cfg:
            raise UserError(
                f"{where}: workspace.yaml uses the old `flow:` format; replace it with "
                "`columns:` (run `iss boards <group-or-repo>` to print it)"
            )
        cols = cfg.get("columns") or DEFAULT_COLUMNS
        if not isinstance(cols, dict):
            raise UserError(f"{where}: `columns:` must be a mapping of column name -> label")
        self.names = [str(n) for n in cols]
        bad = [n for n in self.names if not re.fullmatch(r"[^\s#~\[\]]+", n)]
        if bad:
            raise UserError(
                f"{where}: column name(s) {', '.join(map(repr, bad))} can't be used as #tags "
                "(no spaces, #, ~ or brackets); use e.g. to_do and keep the label as is"
            )
        self.label: dict[str, str | None] = {str(n): (None if l is None else str(l)) for n, l in cols.items()}
        nulls = [n for n, l in self.label.items() if l is None]
        if len(nulls) > 1:
            raise UserError(f"{where}: only one column may have no label (null); have {', '.join(nulls)}")
        self.by_label = {l: n for n, l in self.label.items() if l is not None}
        if len(self.by_label) != len(self.label) - len(nulls):
            dup = sorted({l for l in self.label.values() if l is not None and list(self.label.values()).count(l) > 1})
            raise UserError(f"{where}: several columns have the same label: {', '.join(dup)}")
        self.labels = set(self.by_label)
        self.default = cfg.get("default_column") or (nulls[0] if nulls else self.names[0])
        if self.default not in self.label:
            raise UserError(f"{where}: default_column {self.default!r} is not one of the columns")

    def column_of(self, labels) -> str:
        # several board labels (free tier allows it): the one furthest along the board wins
        present = [self.by_label[l] for l in labels if l in self.by_label]
        return max(present, key=self.names.index) if present else self.default

    def for_mark(self, mark: str, marks: Marks) -> str | None:
        return next((c for c in marks.columns_of(mark) if c in self.label), None)


def check_marks(columns: Columns, marks: Marks, where: str) -> None:
    missing = [c for c in columns.names if c not in marks.by_column]
    if missing:
        raise UserError(f"{where}: column(s) {', '.join(missing)} have no mark; add them to `marks:` in iss.yaml")


class Priority:
    def __init__(self, cfg):
        raw = cfg.get("priority") or DEFAULT_PRIORITY
        self.label = {int(k): v for k, v in raw.items()}
        self.rev = {v: k for k, v in self.label.items()}


@dataclass
class Repo:
    ws: Workspace
    project: str
    name: str
    remote: str
    path: str
    query: dict
    watch: bool = False  # new issues here go to the inbox
    catchall: bool = False  # holds only inbox finds from a repo that isn't mirrored

    @property
    def dir(self) -> Path:
        if self.catchall:
            return self.ws.dir / CATCHALL / self.remote / self.path
        return self.ws.dir / self.project / self.name

    @property
    def key(self) -> str:
        if self.catchall:
            return f"{self.ws.name}/{CATCHALL}/{self.remote}/{self.path}"
        return f"{self.ws.name}/{self.project}/{self.name}"

    @property
    def ref(self) -> str:
        return f"{self.remote}:{self.path}"


@dataclass
class Workspace:
    name: str
    dir: Path
    columns: Columns
    marks: Marks
    prio: Priority
    closed_days: int
    repos: list[Repo] = field(default_factory=list)
    projects: list[str] = field(default_factory=list)
    # dry run: list edits held in memory instead of written to the issue files
    pending: dict[Path, dict] = field(default_factory=dict)


INBOX_SCOPES = ("mirrored", "server")


CATCHALL = "_assigned"  # <inbox_workspace>/_assigned/<remote>/<path>/: inbox finds from repos that aren't mirrored


def add_catchall(ws: Workspace, remote: str, path: str) -> Repo:
    for r in ws.repos:
        if r.catchall and r.remote == remote and r.path == path:
            return r
    r = Repo(ws, CATCHALL, path.rpartition("/")[2], remote, path, {}, catchall=True)
    ws.repos.append(r)
    if CATCHALL not in ws.projects:
        ws.projects.append(CATCHALL)
    return r


def check_inbox_cfg(name: str, rc: dict):
    """Validate a remote's inbox settings (inbox_workspace existence is checked once workspaces are known)."""
    inbox = rc.get("inbox") or {}
    if not isinstance(inbox, dict) or set(inbox) - {"assigned", "mentions"}:
        raise UserError(f"{CONFIG}: remote {name}: inbox takes assigned: and mentions:")
    for k, v in inbox.items():
        if v not in INBOX_SCOPES:
            raise UserError(f"{CONFIG}: remote {name}: inbox {k} must be mirrored or server, not {v!r}")
    groups = rc.get("watch_groups") or []
    if not isinstance(groups, list):
        raise UserError(f"{CONFIG}: remote {name}: watch_groups must be a list of group paths")
    if ("server" in inbox.values() or groups) and not rc.get("inbox_workspace"):
        raise UserError(
            f"{CONFIG}: remote {name}: inbox_workspace is needed for server-wide inbox or "
            "watch_groups (finds from repos that aren't mirrored are stored there)"
        )


class Root:
    def __init__(self, path: Path):
        self.dir = path
        self.cfg = load_yaml(path / CONFIG)
        self.remotes = self.cfg.get("remotes") or {}
        for k in self.remotes:
            if not isinstance(k, str):
                raise UserError(
                    f"{CONFIG}: remote name {k!r} is read by YAML as a non-string "
                    "(on/off/yes/no/numbers); quote it or pick another name"
                )
            check_inbox_cfg(k, self.remotes[k] or {})
            pol = (self.remotes[k] or {}).get("new_labels", "refuse")
            if pol not in LABEL_POLICIES:
                raise UserError(
                    f"{CONFIG}: remote {k}: new_labels must be one of {', '.join(LABEL_POLICIES)}, not {pol!r}"
                )
        self.sync = path / SYNC_DIR
        self.state_file = self.sync / "state.json"
        self.state = json.loads(self.state_file.read_text()) if self.state_file.exists() else {}
        self.state.setdefault("repos", {})
        self.state.setdefault("rendered", {})
        self.state.setdefault("labels", {})  # repo key -> label names the project can use (last sync)
        self.state.setdefault("bubbles", [])  # issue keys whose TODO.md lines show 💬
        self.workspaces: dict[str, Workspace] = {}
        default_days = (self.cfg.get("defaults") or {}).get("closed_days", 30)
        self.marks = Marks(self.cfg.get("marks"))
        for wsfile in sorted(path.glob("*/workspace.yaml")):
            wcfg = load_yaml(wsfile)
            ws = Workspace(
                wsfile.parent.name,
                wsfile.parent,
                Columns(wcfg, f"workspace {wsfile.parent.name}"),
                self.marks,
                Priority(wcfg),
                int(wcfg.get("closed_days", default_days)),
            )
            check_marks(ws.columns, self.marks, f"workspace {ws.name}")
            clash = ws.columns.labels & set(ws.prio.rev)
            if clash:
                raise UserError(
                    f"workspace {ws.name}: label(s) {', '.join(sorted(clash))} are used both "
                    "as a column and as a priority"
                )
            for pfile in sorted(ws.dir.glob("*/project.yaml")):
                ws.projects.append(pfile.parent.name)
                pcfg = load_yaml(pfile)
                for rname, spec in (pcfg.get("repos") or {}).items():
                    if isinstance(spec, str):
                        remote, _, rpath = spec.partition(":")
                        spec = {"remote": remote, "path": rpath}
                    if spec.get("remote") not in self.remotes:
                        raise UserError(f"{pfile}: repo {rname}: unknown remote {spec.get('remote')!r}")
                    ws.repos.append(
                        Repo(
                            ws,
                            pfile.parent.name,
                            rname,
                            spec["remote"],
                            spec["path"],
                            spec.get("query") or {},
                            watch=bool(spec.get("watch") or pcfg.get("watch")),
                        )
                    )
            self.workspaces[ws.name] = ws
        self.state.setdefault("catchall", {})  # remote -> project paths with inbox finds stored locally
        self.retired: list[tuple[Workspace, str, str]] = []  # catch-all paths that are mirrored now
        for k, rc in self.remotes.items():
            iw = (rc or {}).get("inbox_workspace")
            if iw is not None and iw not in self.workspaces:
                raise UserError(
                    f"{CONFIG}: remote {k}: inbox_workspace {iw!r} is not a workspace "
                    f"(have: {', '.join(self.workspaces)})"
                )
            if iw is not None:
                mirrored = {r.path for w in self.workspaces.values() for r in w.repos if r.remote == k}
                for path in self.state["catchall"].get(k, []):
                    if path in mirrored:  # mirrored now: its inbox copies are moved over by the next sync
                        self.retired.append((self.workspaces[iw], k, path))
                    else:
                        add_catchall(self.workspaces[iw], k, path)

    def select(self, names) -> list[Workspace]:
        if not names:
            return list(self.workspaces.values())
        bad = [n for n in names if n not in self.workspaces]
        if bad:
            raise UserError(f"unknown workspace(s): {', '.join(bad)}; have: {', '.join(self.workspaces)}")
        return [self.workspaces[n] for n in names]

    def key(self, path: Path) -> str:
        return rel(path.resolve(), self.dir.resolve())

    def base_dir(self, repo: Repo) -> Path:
        return self.sync / "base" / repo.key

    def save_state(self):
        self.sync.mkdir(parents=True, exist_ok=True)
        self.state_file.write_text(json.dumps(self.state, indent=1, sort_keys=True))


def find_root() -> Path:
    if os.environ.get("ISS_ROOT"):
        return Path(os.environ["ISS_ROOT"]).expanduser()
    p = Path.cwd()
    for d in [p, *p.parents]:
        if (d / CONFIG).exists():
            return d
    raise UserError(f"no {CONFIG} found here or above (run `iss init`, or set ISS_ROOT)")


LABEL_POLICIES = ("refuse", "project", "group")

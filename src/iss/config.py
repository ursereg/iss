from __future__ import annotations

import json
import os
import re
from dataclasses import dataclass, field
from pathlib import Path
from typing import Any, Literal

from pydantic import BaseModel, ConfigDict, Field, ValidationError, field_validator, model_validator

from iss.errors import UserError
from iss.util import load_yaml, rel

CONFIG = "iss.yaml"
SYNC_DIR = ".sync"

DEFAULT_PRIORITY = {1: "priority::low", 2: "priority::medium", 3: "priority::high"}
DEFAULT_MARKS = {" ": ["backlog", "todo"], "/": ["doing"], "h": ["on_hold"], "x": ["done"]}
DEFAULT_COLUMNS: dict[str, str | None] = {c: f"status::{c}" for c in ("backlog", "todo", "doing", "on_hold", "done")}

LabelPolicy = Literal["refuse", "project", "group"]
InboxScope = Literal["mirrored", "server"]


# --------------------------------------------------------------------------- config files


def format_errors(e: ValidationError) -> str:
    """Pydantic errors as `dotted.loc: message`, joined with `; `."""
    out = []
    for err in e.errors():
        msg = err["msg"].removeprefix("Value error, ")
        loc = ".".join(str(p) for p in err["loc"])
        out.append(f"{loc}: {msg}" if loc else msg)
    return "; ".join(out)


def validate[M: BaseModel](cls: type[M], data: object, where: str) -> M:
    try:
        return cls.model_validate(data if data is not None else {})
    except ValidationError as e:
        raise UserError(f"{where}: {format_errors(e)}") from None


def load_model[M: BaseModel](cls: type[M], path: Path, where: str) -> M:
    """Read a YAML config file (an empty file is all defaults) into `cls`; errors become UserError."""
    return validate(cls, load_yaml(path), where)


class ConfigModel(BaseModel):
    """Unknown keys are errors; a key left empty (`key:`) means its default."""

    model_config = ConfigDict(extra="forbid")

    @model_validator(mode="before")
    @classmethod
    def _empty_is_default(cls, data: Any) -> Any:
        if isinstance(data, dict):
            return {k: v for k, v in data.items() if v is not None or k not in cls.model_fields or _nullable(cls, k)}
        return data


def _nullable(cls: type[BaseModel], name: str) -> bool:
    """A field whose default is None: an explicit null is kept (it means the same)."""
    return cls.model_fields[name].default is None


class Inbox(ConfigModel):
    assigned: InboxScope = Field(
        "mirrored",
        description="Issues newly assigned to you: `mirrored` = only in mirrored repos, "
        "`server` = anywhere on the server (needs Work Item: Read at user level).",
    )
    mentions: InboxScope = Field(
        "mirrored",
        description="Comments or descriptions that @mention you: `mirrored` = only in mirrored repos, "
        "`server` = anywhere on the server (needs Todo: Read).",
    )


class Remote(ConfigModel):
    """A GitLab server."""

    url: str = Field(description="Base URL of the server, e.g. https://gitlab.example.com.")
    token_env: str | None = Field(None, description="Environment variable that holds the access token.")
    token_cmd: str | None = Field(
        None, description='Shell command that prints the access token, e.g. "pass show gitlab/work".'
    )
    token: str | None = Field(None, description="The access token itself (prefer token_env or token_cmd).")
    timeout: float = Field(10, description="Seconds before the server counts as unreachable (VPN off).")
    readonly: bool = Field(False, description="Never write to this server: `sync` only pulls.")
    username: str | None = Field(
        None, description="Your username here; needed for the assigned and mentioned inbox triggers."
    )
    new_labels: LabelPolicy = Field(
        "refuse",
        description="When an edit would add a label the project doesn't have: `refuse` to push it, "
        "let GitLab create it in the `project`, or create it in the repo's `group` first.",
    )
    inbox: Inbox = Field(default_factory=Inbox, description="Where the inbox looks for things that need you.")
    watch_groups: list[str] = Field(
        default_factory=list, description="Groups whose every new issue goes to the inbox, mirrored or not."
    )
    inbox_workspace: str | None = Field(
        None,
        description="Workspace that stores inbox finds from repos that aren't mirrored; "
        "needed for `server` inbox settings and watch_groups.",
    )

    @model_validator(mode="after")
    def _check(self) -> Remote:
        if sum(x is not None for x in (self.token_env, self.token_cmd, self.token)) > 1:
            raise ValueError("use only one of token_env, token_cmd, token")
        server = "server" in (self.inbox.assigned, self.inbox.mentions)
        if (server or self.watch_groups) and not self.inbox_workspace:
            raise ValueError(
                "inbox_workspace is needed for server-wide inbox or watch_groups "
                "(finds from repos that aren't mirrored are stored there)"
            )
        return self


class Defaults(ConfigModel):
    closed_days: int = Field(
        30, description="Closed issues: the first pull fetches this far back; the board shows them this long."
    )


class RootConfig(ConfigModel):
    """iss.yaml, at the top of the issues folder."""

    remotes: dict[str, Remote] = Field(default_factory=dict, description="GitLab servers, by a name you choose.")
    defaults: Defaults = Field(default_factory=Defaults, description="Defaults for every workspace.")
    marks: dict[str, list[str]] = Field(
        default_factory=lambda: {k: list(v) for k, v in DEFAULT_MARKS.items()},
        description="Checkbox mark -> board columns. When you change a line's mark, the first column "
        "listed for it that the workspace has is used.",
    )

    @model_validator(mode="before")
    @classmethod
    def _remote_names(cls, data: Any) -> Any:
        if isinstance(data, dict) and isinstance(data.get("remotes"), dict):
            for k in data["remotes"]:
                if not isinstance(k, str):
                    raise ValueError(
                        f"remote name {k!r} is read by YAML as a non-string "
                        "(on/off/yes/no/numbers); quote it or pick another name"
                    )
        return data

    @field_validator("marks", mode="before")
    @classmethod
    def _marks_shape(cls, v: Any) -> Any:
        if not v:
            return {k: list(c) for k, c in DEFAULT_MARKS.items()}
        if isinstance(v, dict):
            return {str(m): [str(c) for c in (cols if isinstance(cols, list) else [cols])] for m, cols in v.items()}
        return v

    @field_validator("marks")
    @classmethod
    def _marks_valid(cls, v: dict[str, list[str]]) -> dict[str, list[str]]:
        seen: dict[str, str] = {}
        for mark, cols in v.items():
            if len(mark) != 1:
                raise ValueError(f"{mark!r} must be a single character")
            for c in cols:
                if c in seen:
                    raise ValueError(f"column {c!r} is in both [{seen[c]}] and [{mark}]")
                seen[c] = mark
        return v


class WorkspaceConfig(ConfigModel):
    """workspace.yaml, in each workspace folder."""

    columns: dict[str, str | None] = Field(
        default_factory=lambda: dict(DEFAULT_COLUMNS),
        description="Board columns in board order: column name (used as #tag) -> GitLab label, "
        "or null for the one column without a label (like GitLab's Open list). Every column needs a mark.",
    )
    default_column: str | None = Field(
        None,
        description="Column of issues without a board label. Default: the null column, else the first one.",
    )
    priority: dict[int, str] = Field(
        default_factory=lambda: dict(DEFAULT_PRIORITY), description="`!` `!!` `!!!` (1-3) -> GitLab label."
    )
    closed_days: int | None = Field(None, description="Overrides defaults.closed_days for this workspace.")

    @model_validator(mode="before")
    @classmethod
    def _no_flow(cls, data: Any) -> Any:
        if isinstance(data, dict) and "flow" in data:
            raise ValueError(
                "workspace.yaml uses the old `flow:` format; replace it with "
                "`columns:` (run `iss boards <group-or-repo>` to print it)"
            )
        return data

    @field_validator("columns", mode="before")
    @classmethod
    def _columns_shape(cls, v: Any) -> Any:
        if not v:
            return dict(DEFAULT_COLUMNS)
        if isinstance(v, dict):
            return {str(n): (None if l is None else str(l)) for n, l in v.items()}
        return v

    @field_validator("priority", mode="before")
    @classmethod
    def _priority_default(cls, v: Any) -> Any:
        return v or dict(DEFAULT_PRIORITY)

    @model_validator(mode="after")
    def _check(self) -> WorkspaceConfig:
        names = list(self.columns)
        bad = [n for n in names if not re.fullmatch(r"[^\s#~\[\]]+", n)]
        if bad:
            raise ValueError(
                f"column name(s) {', '.join(map(repr, bad))} can't be used as #tags "
                "(no spaces, #, ~ or brackets); use e.g. to_do and keep the label as is"
            )
        nulls = [n for n, l in self.columns.items() if l is None]
        if len(nulls) > 1:
            raise ValueError(f"only one column may have no label (null); have {', '.join(nulls)}")
        labels = [l for l in self.columns.values() if l is not None]
        dup = sorted({l for l in labels if labels.count(l) > 1})
        if dup:
            raise ValueError(f"several columns have the same label: {', '.join(dup)}")
        if self.default_column is not None and self.default_column not in self.columns:
            raise ValueError(f"default_column {self.default_column!r} is not one of the columns")
        clash = set(labels) & set(self.priority.values())
        if clash:
            raise ValueError(f"label(s) {', '.join(sorted(clash))} are used both as a column and as a priority")
        return self


class RepoSpec(ConfigModel):
    remote: str = Field(description="Name of a remote in iss.yaml.")
    path: str = Field(description="Project path on that server, e.g. group/api.")
    query: dict[str, str | int | bool] = Field(
        default_factory=dict,
        description="Extra filter for the GitLab issues API, e.g. {scope: assigned_to_me}.",
    )
    watch: bool = Field(False, description="New issues in this repo go to the inbox.")

    @model_validator(mode="before")
    @classmethod
    def _short_form(cls, data: Any) -> Any:
        if isinstance(data, str):
            remote, sep, path = data.partition(":")
            if not sep or not remote or not path:
                raise ValueError(f"use <remote>:<group/path>, not {data!r}")
            return {"remote": remote, "path": path}
        return data


class ProjectConfig(ConfigModel):
    """project.yaml, in each project folder."""

    repos: dict[str, RepoSpec] = Field(
        default_factory=dict,
        description="Folder name -> repo, as `<remote>:<group/path>` or the long form.",
    )
    watch: bool = Field(False, description="New issues in every repo of this project go to the inbox.")


# --------------------------------------------------------------------------- runtime model


class Marks:
    """The user's checkbox marks (iss.yaml `marks:`): mark -> columns, first one is the default."""

    def __init__(self, marks: dict[str, list[str]]):
        self.cols = {m: list(c) for m, c in marks.items()}
        self.by_column = {c: m for m, cols in marks.items() for c in cols}

    def mark_of(self, column: str) -> str:
        return self.by_column.get(column, " ")

    def columns_of(self, mark: str) -> list[str]:
        if mark not in self.cols and mark == "X":
            mark = "x"
        return list(self.cols.get(mark, []))


class Columns:
    """A workspace's board columns (workspace.yaml `columns:`): name -> GitLab label or null."""

    def __init__(self, cfg: WorkspaceConfig):
        self.names = list(cfg.columns)
        self.label: dict[str, str | None] = dict(cfg.columns)
        self.by_label = {l: n for n, l in self.label.items() if l is not None}
        self.labels = set(self.by_label)
        nulls = [n for n, l in self.label.items() if l is None]
        self.default: str = cfg.default_column or (nulls[0] if nulls else self.names[0])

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
    def __init__(self, cfg: WorkspaceConfig):
        self.label = dict(cfg.priority)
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


class Root:
    def __init__(self, path: Path):
        self.dir = path
        self.cfg = load_model(RootConfig, path / CONFIG, CONFIG)
        self.remotes = self.cfg.remotes
        self.sync = path / SYNC_DIR
        self.state_file = self.sync / "state.json"
        self.state = json.loads(self.state_file.read_text()) if self.state_file.exists() else {}
        self.state.setdefault("repos", {})
        self.state.setdefault("rendered", {})
        self.state.setdefault("labels", {})  # repo key -> label names the project can use (last sync)
        self.state.setdefault("bubbles", [])  # issue keys whose TODO.md lines show 💬
        self.workspaces: dict[str, Workspace] = {}
        self.marks = Marks(self.cfg.marks)
        for wsfile in sorted(path.glob("*/workspace.yaml")):
            wcfg = load_model(WorkspaceConfig, wsfile, f"workspace {wsfile.parent.name}")
            ws = Workspace(
                wsfile.parent.name,
                wsfile.parent,
                Columns(wcfg),
                self.marks,
                Priority(wcfg),
                wcfg.closed_days if wcfg.closed_days is not None else self.cfg.defaults.closed_days,
            )
            check_marks(ws.columns, self.marks, f"workspace {ws.name}")
            for pfile in sorted(ws.dir.glob("*/project.yaml")):
                ws.projects.append(pfile.parent.name)
                pcfg = load_model(ProjectConfig, pfile, str(pfile))
                for rname, spec in pcfg.repos.items():
                    if spec.remote not in self.remotes:
                        raise UserError(f"{pfile}: repo {rname}: unknown remote {spec.remote!r}")
                    ws.repos.append(
                        Repo(
                            ws,
                            pfile.parent.name,
                            rname,
                            spec.remote,
                            spec.path,
                            spec.query,
                            watch=spec.watch or pcfg.watch,
                        )
                    )
            self.workspaces[ws.name] = ws
        self.state.setdefault("catchall", {})  # remote -> project paths with inbox finds stored locally
        self.retired: list[tuple[Workspace, str, str]] = []  # catch-all paths that are mirrored now
        for k, rc in self.remotes.items():
            iw = rc.inbox_workspace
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

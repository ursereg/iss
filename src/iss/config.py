from __future__ import annotations

import getpass
import os
import re
from dataclasses import dataclass, field
from pathlib import Path
from typing import TYPE_CHECKING, Any, Literal

from pydantic import BaseModel, ConfigDict, Field, ValidationError, field_validator, model_validator
from pydantic_core import InitErrorDetails

from iss.errors import UserError
from iss.state import SyncState
from iss.util import load_yaml, rel

if TYPE_CHECKING:
    from iss.address import Resolved
    from iss.lists import Item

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
    """Unknown keys are errors; leave a key out to get its default."""

    model_config = ConfigDict(extra="forbid")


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
    """A GitLab server, or a local remote (`local: true`) with no server."""

    # editors: `url` is required unless `local: true` (the validator below checks it)
    model_config = ConfigDict(
        extra="forbid",
        json_schema_extra={
            "if": {"properties": {"local": {"const": True}}, "required": ["local"]},
            "else": {"required": ["url"]},
        },
    )

    local: bool = Field(False, description="A remote with no server: issues live only in these files.")
    url: str | None = Field(
        None, description="Base URL of the server, e.g. https://gitlab.example.com. Required unless `local: true`."
    )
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
        if self.local:
            keys = [k for k in SERVER_KEYS if k in self.model_fields_set]
            if keys:
                raise ValueError(f"{', '.join(keys)}: not used by a local remote (only username is)")
            return self
        if self.url is None:
            raise ValidationError.from_exception_data(
                "Remote", [InitErrorDetails(type="missing", loc=("url",), input={})]
            )
        if sum(x is not None for x in (self.token_env, self.token_cmd, self.token)) > 1:
            raise ValueError("use only one of token_env, token_cmd, token")
        server = "server" in (self.inbox.assigned, self.inbox.mentions)
        if (server or self.watch_groups) and not self.inbox_workspace:
            raise ValueError(
                "inbox_workspace is needed for server-wide inbox or watch_groups "
                "(finds from repos that aren't mirrored are stored there)"
            )
        return self

    def comment_author(self) -> str:
        """Author of comments filed in a local repo: `username`, else the OS user."""
        return self.username or getpass.getuser()


SERVER_KEYS = (
    "url",
    "token_env",
    "token_cmd",
    "token",
    "timeout",
    "readonly",
    "new_labels",
    "inbox",
    "watch_groups",
    "inbox_workspace",
)


class Defaults(ConfigModel):
    closed_days: int = Field(
        30, description="Closed issues: the first pull fetches this far back; the board shows them this long."
    )


class RootConfig(ConfigModel):
    """iss.yaml, at the top of the issues folder."""

    remotes: dict[str, Remote] = Field(default_factory=dict, description="GitLab servers, by a name you choose.")
    defaults: Defaults = Field(default_factory=Defaults, description="Defaults for every workspace.")
    ignore_synced: bool = Field(
        False,
        description="Keep a block in .gitignore listing what iss can rebuild (issue folders, INDEX.md and "
        ".sync/base/ by `iss pull`, .schema/ by `iss schema`), for an issues folder kept inside a notes repo.",
    )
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
        min_length=1,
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


def _or_short_form(schema: dict[str, Any]) -> None:
    """JSON Schema of RepoSpec: the object, or the `<remote>:<group/path>` string."""
    obj = dict(schema)
    schema.clear()
    schema["anyOf"] = [{"type": "string", "pattern": "^[^:]+:.+$"}, obj]


class RepoSpec(ConfigModel):
    """A repo in project.yaml, long form. Short form: `<remote>:<group/path>`."""

    model_config = ConfigDict(json_schema_extra=lambda schema: _or_short_form(schema))

    remote: str = Field(description="Name of a remote in iss.yaml.")
    path: str = Field(description="Project path on that server, e.g. group/api.")
    query: dict[str, str | int | bool | list[str | int] | None] = Field(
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
    groups: list[RepoSpec] = Field(
        default_factory=list,
        description="GitLab groups whose every repo (subgroups included, archived skipped) is mirrored here, "
        "in folders named by the path below the group. `query` and `watch` apply to each of them; "
        "a repo also listed under `repos:` keeps that entry.",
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
    group: str | None = None  # ref of the project.yaml group it was found in
    local: bool = False  # on a local remote: no server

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
class GroupRef:
    """A `groups:` entry of a project.yaml."""

    project: str
    spec: RepoSpec
    source: str  # the project.yaml, for messages

    @property
    def ref(self) -> str:
        return f"{self.spec.remote}:{self.spec.path}"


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
    groups: list[GroupRef] = field(default_factory=list)
    clashes: list[str] = field(default_factory=list)  # group repos skipped: their folder is taken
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
        self.state = SyncState.load(self.state_file)
        self.workspaces: dict[str, Workspace] = {}
        self.marks = Marks(self.cfg.marks)
        local_refs: dict[str, Repo] = {}  # a local remote:path names one repo across all workspaces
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
                    repo = Repo(
                        ws,
                        pfile.parent.name,
                        rname,
                        spec.remote,
                        spec.path,
                        spec.query,
                        watch=spec.watch or pcfg.watch,
                        local=self.remotes[spec.remote].local,
                    )
                    if repo.local:
                        other = local_refs.get(repo.ref)
                        if other is not None:
                            raise UserError(
                                f"{pfile}: repo {rname}: {repo.ref} is already the repo {other.key}; "
                                "a local repo's path must be unique"
                            )
                        local_refs[repo.ref] = repo
                    ws.repos.append(repo)
                for spec in pcfg.groups:
                    if spec.remote not in self.remotes:
                        raise UserError(f"{pfile}: group {spec.path}: unknown remote {spec.remote!r}")
                    if self.remotes[spec.remote].local:
                        raise UserError(
                            f"{pfile}: group {spec.path}: remote {spec.remote} is local; local remotes have no groups"
                        )
                    if pcfg.watch:
                        spec = spec.model_copy(update={"watch": True})
                    ws.groups.append(GroupRef(pfile.parent.name, spec, str(pfile)))
            self.apply_groups(ws)
            self.workspaces[ws.name] = ws
        for k, rc in self.remotes.items():
            iw = rc.inbox_workspace
            if iw is not None and iw not in self.workspaces:
                raise UserError(
                    f"{CONFIG}: remote {k}: inbox_workspace {iw!r} is not a workspace "
                    f"(have: {', '.join(self.workspaces)})"
                )
            if iw is not None:
                mirrored = {r.path for w in self.workspaces.values() for r in w.repos if r.remote == k}
                for ppath in self.state.catchall.get(k, []):
                    if ppath not in mirrored:  # mirrored ones: retire_catchall moves their copies over
                        add_catchall(self.workspaces[iw], k, ppath)

    def apply_groups(self, ws: Workspace) -> None:
        """Rebuild the repos found in ws's groups from the stored listings (state `groups`).
        Explicit repos first, then groups in the order listed; a path already mapped is skipped."""
        ws.repos = [r for r in ws.repos if r.group is None]
        ws.clashes = []
        taken = {(r.remote, r.path) for r in ws.repos if not r.catchall}
        names = {(r.project, r.name): r.path for r in ws.repos if not r.catchall}
        for g in ws.groups:
            prefix = g.spec.path.lower() + "/"  # GitLab finds a group whatever the case
            for path in self.state.groups.get(g.ref, []):
                if (g.spec.remote, path) in taken or not path.lower().startswith(prefix):
                    continue
                name = path[len(prefix) :]
                other = names.get((g.project, name))
                if other is not None:
                    ws.clashes.append(
                        f"{path} skipped: {other} already uses the folder {g.project}/{name}; "
                        "list one of them under repos: with another name"
                    )
                    continue
                taken.add((g.spec.remote, path))
                names[(g.project, name)] = path
                ws.repos.append(
                    Repo(
                        ws,
                        g.project,
                        name,
                        g.spec.remote,
                        path,
                        g.spec.query,
                        watch=g.spec.watch,
                        group=g.ref,
                        local=self.remotes[g.spec.remote].local,
                    )
                )

    def select(self, names) -> list[Workspace]:
        if not names:
            return list(self.workspaces.values())
        bad = [n for n in names if n not in self.workspaces]
        if bad:
            raise UserError(f"unknown workspace(s): {', '.join(bad)}; have: {', '.join(self.workspaces)}")
        return [self.workspaces[n] for n in names]

    def key(self, path: Path) -> str:
        return rel(path.resolve(), self._resolved_dir())

    def _resolved_dir(self) -> Path:
        """`self.dir.resolve()`, worked out once per `dir` (keys are made for every file, often)."""
        cached = getattr(self, "_dir_cache", None)
        if cached is None or cached[0] is not self.dir:
            cached = (self.dir, self.dir.resolve())
            self._dir_cache = cached
        return cached[1]

    def base_dir(self, repo: Repo) -> Path:
        return self.sync / "base" / repo.key

    def save_state(self):
        self.state.save(self.state_file)

    # addresses (design 1.2): delegate to iss.address, imported here as config must not import lists

    def mapped_more_than_once(self) -> dict[str, list[Repo]]:
        from iss.address import mapped_more_than_once

        return mapped_more_than_once(self)

    def address_of(self, it: Item) -> str:
        from iss.address import item_address

        return item_address(self, it)

    def resolve(self, text: str, cwd: Path | None = None) -> Resolved:
        from iss.address import resolve
        from iss.lists import all_items

        return resolve(self, text, all_items(self), cwd)


def find_root() -> Path:
    if os.environ.get("ISS_ROOT"):
        return Path(os.environ["ISS_ROOT"]).expanduser()
    p = Path.cwd()
    for d in [p, *p.parents]:
        if (d / CONFIG).exists():
            return d
    raise UserError(f"no {CONFIG} found here or above (run `iss init`, or set ISS_ROOT)")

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

Commands: init, check, status, board, new, pull, sync.  Run `iss <cmd> -h`.
"""

from __future__ import annotations

import argparse
import datetime as dt
import json
import os
import re
import shutil
import subprocess
import sys
import tempfile
from dataclasses import dataclass, field
from pathlib import Path
from urllib.parse import quote

import requests
import yaml

from iss import __version__

CONFIG = "iss.yaml"
SYNC_DIR = ".sync"
MARK_COMMENTS = "<!-- iss:comments (read-only, refreshed on sync) -->"
MARK_NEW = "<!-- iss:new-comment (write below this heading; posted on next sync) -->"
FIELDS = ["title", "description", "column", "closed", "tags", "priority", "due", "estimate"]
SCALARS = ["title", "column", "closed", "priority", "due", "estimate"]

DEFAULT_PRIORITY = {1: "priority::low", 2: "priority::medium", 3: "priority::high"}


class Unreachable(Exception):
    """The GitLab server can't be reached (VPN down, timeout...)."""


class ApiError(Exception):
    def __init__(self, msg, status=None):
        super().__init__(msg)
        self.status = status


class UserError(Exception):
    pass


# --------------------------------------------------------------------------- utils

UNITS = {"w": 5 * 8 * 3600, "d": 8 * 3600, "h": 3600, "m": 60}  # GitLab: 1d = 8h, 1w = 5d


def parse_dur(v) -> int:
    if v in (None, "", 0):
        return 0
    if isinstance(v, (int, float)):
        return int(v * 3600)  # bare number = hours
    s = str(v).strip().replace(" ", "")
    if not re.fullmatch(r"(\d+(\.\d+)?[wdhm])+", s):
        raise ValueError(f"bad estimate {v!r} (use e.g. 3h, 1h30m, 2d)")
    return int(sum(float(n) * UNITS[u] for n, u in re.findall(r"(\d+(?:\.\d+)?)([wdhm])", s)))


def fmt_dur(sec) -> str | None:
    if not sec:
        return None
    h, rem = divmod(int(sec), 3600)
    m = rem // 60
    return (f"{h}h" if h else "") + (f"{m}m" if m else "") or "0m"


def norm_text(s) -> str:
    return (s or "").replace("\r\n", "\n").strip()


def norm_due(v):
    if v in (None, ""):
        return None
    if isinstance(v, (dt.date, dt.datetime)):
        return v.strftime("%Y-%m-%d")
    s = str(v).strip()
    if not re.fullmatch(r"\d{4}-\d{2}-\d{2}", s):
        raise ValueError(f"bad due date {v!r} (use YYYY-MM-DD)")
    return s


def norm_tags(v) -> list[str]:
    if v in (None, ""):
        return []
    if isinstance(v, str):
        v = v.split(",")
    return sorted({str(t).strip().lstrip("#") for t in v if str(t).strip()})


def slug(s: str) -> str:
    return re.sub(r"[^a-z0-9]+", "-", s.lower()).strip("-")[:50] or "issue"


def tagify(label: str) -> str:
    return label.replace(" ", "_")


def rel(path: Path, start: Path) -> str:
    return Path(os.path.relpath(path, start)).as_posix()


def write_if_changed(path: Path, text: str) -> bool:
    if path.exists() and path.read_text(encoding="utf-8") == text:
        return False
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(text, encoding="utf-8")
    return True


def load_yaml(path: Path) -> dict:
    return yaml.safe_load(path.read_text(encoding="utf-8")) or {}


# --------------------------------------------------------------------------- config model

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


# --------------------------------------------------------------------------- GitLab client


class GitLab:
    def __init__(self, name: str, cfg: dict):
        self.name = name
        self.url = cfg["url"].rstrip("/")
        self.timeout = cfg.get("timeout", 10)
        self.cfg = cfg
        self.readonly = bool(cfg.get("readonly"))
        self.labels_unreadable = False  # set once the token turned out not to read labels
        self.s = requests.Session()
        self._token = None

    def token(self) -> str:
        if self._token is None:
            c = self.cfg
            if c.get("token_env"):
                self._token = os.environ.get(c["token_env"]) or ""
                if not self._token:
                    raise ApiError(f"environment variable {c['token_env']} is not set")
            elif c.get("token_cmd"):
                r = subprocess.run(c["token_cmd"], shell=True, capture_output=True, text=True)
                if r.returncode:
                    raise ApiError(f"token_cmd failed: {r.stderr.strip()}")
                self._token = r.stdout.strip().splitlines()[0] if r.stdout.strip() else ""
            else:
                self._token = c.get("token", "")
        return self._token

    def req(self, method, path, **kw):
        if self.readonly and method != "GET":
            raise ApiError(f"{self.name}: read-only remote, refusing {method} {path}")
        url = f"{self.url}/api/v4{path}"
        try:
            r = self.s.request(method, url, timeout=self.timeout, headers={"PRIVATE-TOKEN": self.token()}, **kw)
        except requests.RequestException as e:
            raise Unreachable(f"{self.name}: {e.__class__.__name__}: {e}") from None
        if r.status_code >= 400:
            raise ApiError(f"{self.name}: {method} {path} -> {r.status_code} {r.text[:200]}", r.status_code)
        return r

    @staticmethod
    def pid(path):
        return quote(path, safe="")

    def check(self):
        """Reachable and token accepted. A 403 still proves both: fine-grained tokens
        often can't read /version (it needs the instance-level Metadata permission)."""
        try:
            return self.req("GET", "/version").json()
        except ApiError as e:
            if e.status == 403:
                return {"version": "? (token can't read /version; that's fine)"}
            raise

    def pages(self, path, params):
        params = dict(params, per_page=100, page=1)
        while True:
            r = self.req("GET", path, params=params)
            yield from r.json()
            nxt = r.headers.get("X-Next-Page")
            if not nxt:
                return
            params["page"] = int(nxt)

    def issues(self, proj, **params):
        return list(self.pages(f"/projects/{self.pid(proj)}/issues", params))

    def issue(self, proj, iid):
        return self.req("GET", f"/projects/{self.pid(proj)}/issues/{iid}").json()

    def update(self, proj, iid, data):
        return self.req("PUT", f"/projects/{self.pid(proj)}/issues/{iid}", json=data).json()

    def create(self, proj, data):
        return self.req("POST", f"/projects/{self.pid(proj)}/issues", json=data).json()

    def set_estimate(self, proj, iid, secs):
        base = f"/projects/{self.pid(proj)}/issues/{iid}"
        if secs:
            self.req("POST", f"{base}/time_estimate", json={"duration": fmt_dur(secs)})
        else:
            self.req("POST", f"{base}/reset_time_estimate")

    def notes(self, proj, iid):
        out = self.pages(f"/projects/{self.pid(proj)}/issues/{iid}/notes", {"sort": "asc", "order_by": "created_at"})
        return [
            {
                "id": n["id"],
                "author": (n.get("author") or {}).get("username", "?"),
                "created": n.get("created_at", ""),
                "body": norm_text(n.get("body")),
            }
            for n in out
            if not n.get("system")
        ]

    def add_note(self, proj, iid, body):
        self.req("POST", f"/projects/{self.pid(proj)}/issues/{iid}/notes", json={"body": body})

    def labels(self, proj):
        """Labels the project can use: its own and its ancestor groups' (is_project_label tells)."""
        return list(self.pages(f"/projects/{self.pid(proj)}/labels", {"include_ancestor_groups": "true"}))

    def create_group_label(self, group, name):
        return self.req("POST", f"/groups/{self.pid(group)}/labels", json={"name": name, "color": "#6699cc"}).json()

    def assigned_issues(self):
        return list(self.pages("/issues", {"scope": "assigned_to_me", "state": "opened"}))

    def group_issues(self, group):
        return list(self.pages(f"/groups/{self.pid(group)}/issues", {"state": "opened", "include_subgroups": "true"}))

    def todos(self):
        """Pending to-dos that mention the user on an issue."""
        return [
            t
            for t in self.pages("/todos", {"state": "pending"})
            if t.get("target_type") == "Issue" and t.get("action_name") in ("mentioned", "directly_addressed")
        ]

    def boards(self, path):
        """Boards of a group, or of a project if `path` is not a group."""
        try:
            return "group", self.req("GET", f"/groups/{self.pid(path)}/boards").json()
        except ApiError as e:
            if "-> 404" not in str(e):
                raise
        return "project", self.req("GET", f"/projects/{self.pid(path)}/boards").json()


# --------------------------------------------------------------------------- records


def issue_ref(js: dict) -> tuple[str, int]:
    """(project path, iid) of an issue from a cross-project listing."""
    path, _, iid = js["references"]["full"].rpartition("#")
    return path, int(iid)


def from_remote(js: dict, ws: Workspace) -> dict:
    labels = js.get("labels") or []
    return {
        "title": js.get("title") or "",
        "description": norm_text(js.get("description")),
        "column": ws.columns.column_of(labels),
        "closed": js.get("state") == "closed",
        "tags": sorted(l for l in labels if l not in ws.columns.labels and l not in ws.prio.rev),
        "priority": max([ws.prio.rev[l] for l in labels if l in ws.prio.rev], default=0),
        "due": js.get("due_date") or None,
        "estimate": int((js.get("time_stats") or {}).get("time_estimate") or 0),
        "meta": {
            "iid": js["iid"],
            "url": js.get("web_url"),
            "author": (js.get("author") or {}).get("username"),
            "assignees": [a.get("username") for a in js.get("assignees") or []],
            "milestone": (js.get("milestone") or {}).get("title"),
            "updated": js.get("updated_at"),
            "notes_count": js.get("user_notes_count"),
            "labels_raw": labels,
        },
    }


@dataclass
class Local:
    path: Path
    rec: dict | None
    meta: dict
    new_comment: str
    conflict: dict | None
    error: str | None = None


def split_file(text: str):
    if not text.startswith("---\n"):
        raise ValueError("missing front matter (file must start with ---)")
    end = text.find("\n---\n", 4)
    if end < 0:
        if text.rstrip().endswith("\n---"):
            end = len(text.rstrip()) - 4
        else:
            raise ValueError("front matter is not closed with ---")
    fm = yaml.safe_load(text[4:end]) or {}
    body = text[end + 5 :]
    return fm, body


def parse_body(body: str):
    desc, new = body, ""
    if MARK_NEW in desc:
        desc, new = desc.split(MARK_NEW, 1)
        new = re.sub(r"^\s*## New comment[ \t]*\n?", "", new, count=1)
    if MARK_COMMENTS in desc:
        desc = desc.split(MARK_COMMENTS, 1)[0]
    return norm_text(desc), norm_text(new)


def read_local(path: Path, ws: Workspace) -> Local:
    try:
        fm, body = split_file(path.read_text(encoding="utf-8"))
        fm.update(ws.pending.get(path.resolve(), {}))
        desc, new = parse_body(body)
        closed = fm.get("closed", False)
        if not isinstance(closed, bool):
            raise ValueError(f"closed must be true or false, not {closed!r}")
        column = str(fm.get("column") or ws.columns.default)
        if column not in ws.columns.label:
            raise ValueError(f"column {column!r} is not a column of this workspace ({', '.join(ws.columns.names)})")
        pr = fm.get("priority") or 0
        if isinstance(pr, str):
            pr = len(pr) if set(pr) == {"!"} else int(pr)
        rec = {
            "title": str(fm.get("title") or "").strip(),
            "description": desc,
            "column": column,
            "closed": closed,
            "tags": norm_tags(fm.get("tags")),
            "priority": max(0, min(3, int(pr))),
            "due": norm_due(fm.get("due")),
            "estimate": parse_dur(fm.get("estimate")),
        }
        if not rec["title"]:
            raise ValueError("title is empty")
        meta = {k: fm.get(k) for k in ("iid", "url", "author", "assignees", "milestone", "updated")}
        return Local(path, rec, meta, new, fm.get("conflict") or None)
    except Exception as e:
        return Local(path, None, {}, "", None, f"{path.name}: {e}")


def render_issue(rec: dict, meta: dict, repo: Repo, notes: list, new_comment="", conflict=None) -> str:
    fm = {}
    if meta.get("iid") is not None:
        fm["iid"] = meta["iid"]
    fm["repo"] = repo.ref
    fm["title"] = rec["title"]
    fm["column"] = rec["column"]
    fm["closed"] = rec["closed"]
    fm["tags"] = rec["tags"]
    fm["priority"] = rec["priority"]
    fm["due"] = rec["due"]
    fm["estimate"] = fmt_dur(rec["estimate"])
    if conflict:
        fm["conflict"] = conflict
    for k in ("url", "author", "assignees", "milestone", "updated"):
        if meta.get(k) not in (None, [], ""):
            fm[k] = meta[k]
    head = yaml.safe_dump(fm, sort_keys=False, allow_unicode=True, default_flow_style=None, width=1000)
    out = f"---\n{head}---\n\n{rec['description']}\n\n{MARK_COMMENTS}\n## Comments\n"
    for n in notes:
        when = n["created"][:16].replace("T", " ")
        out += f"\n### @{n['author']} · {when}\n\n{n['body']}\n"
    if not notes:
        out += "\n_none_\n"
    out += f"\n{MARK_NEW}\n## New comment\n\n"
    if new_comment:
        out += new_comment + "\n"
    return out


def load_base(root: Root, repo: Repo) -> dict[int, dict]:
    d = root.base_dir(repo)
    return {int(p.stem): json.loads(p.read_text()) for p in d.glob("*.json")} if d.exists() else {}


def save_base(root: Root, repo: Repo, rec: dict, notes: list):
    d = root.base_dir(repo)
    d.mkdir(parents=True, exist_ok=True)
    (d / f"{rec['meta']['iid']}.json").write_text(json.dumps(dict(rec, notes=notes), indent=1, sort_keys=True))


def load_locals(repo: Repo):
    by_iid: dict[int, Local] = {}
    new: list[Local] = []
    errors: list[str] = []
    if not repo.dir.exists():
        return by_iid, new, errors
    for p in sorted(repo.dir.glob("*.md")):
        L = read_local(p, repo.ws)
        if L.error:
            errors.append(L.error)
            continue
        iid = L.meta.get("iid")
        if iid in (None, ""):
            new.append(L)
        elif int(iid) in by_iid:
            errors.append(f"{p.name}: duplicate iid {iid} (also in {by_iid[int(iid)].path.name})")
        else:
            by_iid[int(iid)] = L
    return by_iid, new, errors


def changed_fields(a: dict, b: dict | None) -> list[str]:
    b = b or {}
    return [f for f in FIELDS if a.get(f) != b.get(f)]


def has_markers(text: str) -> bool:
    return bool(re.search(r"^(<{7}|>{7})( |$)", text, re.M))


# --------------------------------------------------------------------------- merge


def merge3(b, l, r):
    if l in (r, b):
        return r, False
    if r == b:
        return l, False
    return l, True


def merge_text(b, l, r):
    b, l, r = b or "", l or "", r or ""
    if l in (r, b):
        return r, False
    if r == b:
        return l, False
    if shutil.which("git"):
        with tempfile.TemporaryDirectory() as td:
            paths = []
            for name, txt in (("local", l), ("base", b), ("remote", r)):
                p = Path(td, name)
                p.write_text(txt + "\n")
                paths.append(str(p))
            res = subprocess.run(
                ["git", "merge-file", "-p", "-L", "local", "-L", "base", "-L", "remote", *paths],
                capture_output=True,
                text=True,
            )
            if res.returncode >= 0:
                return norm_text(res.stdout), res.returncode > 0
    return f"<<<<<<< local\n{l}\n=======\n{r}\n>>>>>>> remote", True


def merge(b: dict, l: dict, r: dict):
    out, conflicts = {}, {}
    for f in SCALARS:
        v, c = merge3(b.get(f), l[f], r[f])
        out[f] = v
        if c:
            shown = fmt_dur(r[f]) if f == "estimate" else ("closed" if r[f] else "open") if f == "closed" else r[f]
            conflicts[f] = f"GitLab has: {shown}"
    bt, lt, rt = set(b.get("tags", [])), set(l["tags"]), set(r["tags"])
    out["tags"] = sorted((rt - (bt - lt)) | (lt - bt))
    out["description"], c = merge_text(b.get("description"), l["description"], r["description"])
    if c:
        conflicts["description"] = "resolve the <<<<<<< markers in the body"
    return out, conflicts


# --------------------------------------------------------------------------- push


def push_payload(merged: dict, remote: dict, ws: Workspace):
    data: dict = {}
    add, remove = set(), set()
    raw = set(remote["meta"].get("labels_raw") or [])
    if merged["title"] != remote["title"]:
        data["title"] = merged["title"]
    if merged["description"] != remote["description"]:
        data["description"] = merged["description"]
    if merged["column"] != remote["column"]:
        remove |= raw & ws.columns.labels
        if ws.columns.label[merged["column"]]:
            add.add(ws.columns.label[merged["column"]])
    if merged["closed"] != remote["closed"]:  # like GitLab's Close button: labels untouched
        data["state_event"] = "close" if merged["closed"] else "reopen"
    add |= set(merged["tags"]) - set(remote["tags"])
    remove |= set(remote["tags"]) - set(merged["tags"])
    if merged["priority"] != remote["priority"]:
        remove |= raw & set(ws.prio.rev)
        if merged["priority"]:
            add.add(ws.prio.label[merged["priority"]])
    if merged["due"] != remote["due"]:
        data["due_date"] = merged["due"] or ""
    remove -= add
    if add:
        data["add_labels"] = ",".join(sorted(add))
    if remove:
        data["remove_labels"] = ",".join(sorted(remove))
    return data, merged["estimate"] != remote["estimate"]


def describe_payload(data: dict, est: bool, merged: dict) -> str:
    parts = [f"{k}={'…' if k == 'description' else v}" for k, v in data.items()]
    if est:
        parts.append(f"estimate={fmt_dur(merged['estimate']) or 'none'}")
    return ", ".join(parts)


# --------------------------------------------------------------------------- sync


class Report:
    def __init__(self):
        self.lines: list[tuple[str, str]] = []

    def add(self, where, msg):
        self.lines.append((where, msg))

    def show(self):
        if not self.lines:
            print("nothing to do")
        cur = None
        for where, msg in self.lines:
            if where != cur:
                print(f"\n{where}")
                cur = where
            print(f"  {msg}")


LABEL_POLICIES = ("refuse", "project", "group")


class LabelGate:
    """Decides whether a push may add labels that don't exist yet (GitLab would silently
    create them at project level). Policy: refuse (default), project, group."""

    def __init__(self, gl: GitLab, repo: Repo, policy: str, rep: Report, dry: bool, push: bool = True):
        self.gl, self.repo, self.policy, self.rep, self.dry = gl, repo, policy, rep, dry
        self.known: set[str] | None = None
        if gl.labels_unreadable:  # already reported for this remote
            return
        try:
            self.known = {l["name"] for l in gl.labels(repo.path)}
        except ApiError as e:
            if push and e.status not in (401, 403, 404):
                raise
            # pull never needs labels: whatever went wrong, it goes on without them
            if e.status in (401, 403):
                gl.labels_unreadable = True
                rep.add(f"remote {gl.name}", "can't read labels (token needs Label: Read); new labels not checked")
            elif e.status == 404:
                rep.add(
                    repo.key,
                    f"can't read labels: {repo.path} not found, or the token can't see it; new labels not checked",
                )
            else:
                rep.add(repo.key, f"can't read labels ({e}); new labels not checked")

    def admit(self, names: set[str], what: str) -> bool:
        if self.known is None:
            return True
        unknown = sorted(set(names) - self.known)
        if not unknown:
            return True
        lst, key, path = ", ".join(unknown), self.repo.key, self.repo.path
        if self.policy == "project":
            if not self.dry:
                self.known |= set(unknown)
            return True
        if self.policy == "group":
            group = path.rpartition("/")[0]
            if not group:
                self.rep.add(key, f"{what}: ✗ can't create group label {lst}: {path} isn't in a group; nothing pushed")
                return False
            if self.dry:
                self.rep.add(key, f"{what}: would create group label {lst} in {group}")
                return True
            for n in unknown:
                try:
                    self.gl.create_group_label(group, n)
                except ApiError as e:
                    self.rep.add(key, f"{what}: ✗ couldn't create group label {n} in {group} ({e}); nothing pushed")
                    return False
                self.known.add(n)
                self.rep.add(key, f"created group label {n} in {group}")
            return True
        self.rep.add(
            key,
            f"{what}: ✗ label {lst} doesn't exist in {path} or its groups; nothing pushed. "
            "Create it in GitLab, fix the tag, or sync with --project-labels / --group-labels",
        )
        return False


def new_issue_labels(ws: Workspace, rec: dict) -> list[str]:
    labels = list(rec["tags"])
    if ws.columns.label[rec["column"]]:
        labels.append(ws.columns.label[rec["column"]])
    if rec["priority"]:
        labels.append(ws.prio.label[rec["priority"]])
    return labels


class Triggers:
    """Inbox triggers for one repo. What the inbox has seen of each issue (newest comment id,
    assignees, mention in the description) is kept in state["inbox_seen"][repo key][iid] and
    recorded as soon as the issue is checked, so each trigger fires once, even if the issue's
    sync then fails. While a repo floods (first run: never checked, or username/watch changed),
    issues not seen yet fire on their current state; a flood that breaks off resumes next time."""

    def __init__(self, repo: Repo, me: str | None, flooding: bool, seen: dict, events: list):
        self.repo, self.me, self.flooding, self.seen, self.events = repo, me, flooding, seen, events

    def mentions(self, text) -> bool:
        return bool(self.me) and re.search(rf"(?<![\w@])@{re.escape(self.me)}(?![\w-])", text or "") is not None

    def check(self, R: dict, L, notes: list):
        me, why = self.me, []
        iid = R["meta"]["iid"]
        S = self.seen.get(str(iid))
        first = self.flooding and S is None
        is_open = not R["closed"]
        others = [n for n in notes if n.get("author") != me]
        assignees = R["meta"].get("assignees") or []
        assigned = bool(me) and me in assignees
        desc_mention = self.mentions(R["description"])
        if first:
            if is_open:
                if self.repo.watch:
                    why.append("new issue")
                if assigned:
                    why.append("assigned to you")
                if desc_mention or any(self.mentions(n["body"]) for n in others):
                    why.append("mentioned you")
        else:
            last = S["note"] if S else -1
            new = [n for n in others if S is not None and (n.get("id") or 0) > last]
            if is_open:
                if S is None and L is None and self.repo.watch and R["meta"].get("author") != me:
                    why.append("new issue")
                if assigned and (S is None or me not in S["assignees"]):
                    why.append("assigned to you")
                if (desc_mention and not (S and S["mention"])) or any(self.mentions(n["body"]) for n in new):
                    why.append("mentioned you")
            if new:
                why.append("new comment")
        self.seen[str(iid)] = {
            "note": max([n.get("id") or 0 for n in notes], default=0),
            "assignees": assignees,
            "mention": desc_mention,
        }
        for w in why:
            self.events.append(InboxEvent(self.repo.remote, self.repo.path, iid, w, first))


def sync_repo(
    root: Root,
    gl: GitLab,
    repo: Repo,
    push: bool,
    dry: bool,
    rep: Report,
    renames: dict,
    held: frozenset = frozenset(),
    policy: str = "refuse",
    events: list | None = None,
    listing: dict | None = None,
):
    ws = repo.ws
    gate = LabelGate(gl, repo, policy, rep, dry, push)
    st = root.state["repos"].setdefault(repo.key, {})
    me = (root.remotes[repo.remote] or {}).get("username")
    marker = [me, repo.watch]  # a change of either is a fresh start for the inbox
    all_seen = root.state.setdefault("inbox_seen", {})
    if st.get("inbox") != marker:  # fresh start: forget what was seen, flood until a full pass
        seen: dict = {}
        flooding = True
        if not dry:
            st["inbox"], st["inbox_flood"], all_seen[repo.key] = marker, True, seen
    else:
        flooding = bool(st.get("inbox_flood"))
        seen = all_seen.setdefault(repo.key, {}) if not dry else dict(all_seen.get(repo.key, {}))
    if dry:
        seen = {k: dict(v) for k, v in seen.items()}  # a dry run records nothing
    trig = Triggers(repo, me, flooding, seen, events if events is not None else [])
    last = st.get("last_sync")
    locals_, new_locals, errors = load_locals(repo)
    for e in errors:
        rep.add(repo.key, f"skipped (can't read) {e}")
    # issues whose file can't be read are left completely alone: writing GitLab's version
    # to that path would throw away whatever the user has in it
    unreadable = {int(m.group(1)) for e in errors if (m := re.match(r"(\d+)-", e))}
    bases = load_base(root, repo)

    fetched: dict[int, dict] = {}
    if listing is not None:  # catch-all repo: only the inbox finds, never the whole project
        fetched.update(listing)
    else:
        for js in gl.issues(repo.path, state="opened", **repo.query):
            fetched[js["iid"]] = js
        # Closed issues: the closed_days window, re-listed every time (a new comment doesn't change
        # updated_at, only user_notes_count), widened to the last sync if that's older.
        since = (dt.datetime.now(dt.UTC) - dt.timedelta(days=ws.closed_days)).isoformat()
        if last and last < since:
            since = last
        for js in gl.issues(repo.path, state="closed", updated_after=since, **repo.query):
            fetched[js["iid"]] = js
    max_upd = max([js["updated_at"] for js in fetched.values()] + ([last] if last else []), default=None)

    for iid, L in locals_.items():
        if iid not in fetched and (iid not in bases or changed_fields(L.rec, bases[iid]) or L.new_comment):
            try:
                fetched[iid] = gl.issue(repo.path, iid)
            except ApiError as e:
                rep.add(repo.key, f"#{iid}: can't fetch from GitLab ({e}); left alone")

    for iid in sorted(set(fetched) - unreadable):
        sync_issue(root, gl, repo, fetched[iid], locals_.get(iid), bases.get(iid), push, dry, rep, gate, trig)

    for L in new_locals:
        if root.key(L.path) in held:
            rep.add(repo.key, f"{L.path.name}: not created while its list copies disagree")
            continue
        if not push:
            rep.add(repo.key, f"{L.path.name}: new, will be created on `iss sync`")
            continue
        if not gate.admit(set(new_issue_labels(ws, L.rec)), L.path.name):
            continue
        if dry:
            rep.add(repo.key, f"{L.path.name}: would create “{L.rec['title']}”")
            continue
        create_issue(root, gl, repo, L, rep, renames)

    if gate.known is not None and not dry:
        root.state["labels"][repo.key] = sorted(gate.known)  # after the loop: includes labels created here
    if not dry and max_upd:
        st["last_sync"] = max_upd
    if not dry:
        st["inbox_flood"] = False  # a full pass: the flood is over


def inbox_server(
    root: Root,
    gl: GitLab,
    rname: str,
    push: bool,
    dry: bool,
    rep: Report,
    renames: dict,
    held: frozenset,
    policy: str,
    events: list,
    synced: frozenset = frozenset(),
):
    """Server-wide inbox queries of one remote (assigned: server, watch_groups, mentions: server).
    Finds in repos that aren't mirrored are synced into catch-all repos of inbox_workspace."""
    rc = root.remotes[rname] or {}
    ib, groups, me = rc.get("inbox") or {}, rc.get("watch_groups") or [], rc.get("username")
    if not (ib.get("assigned") == "server" or ib.get("mentions") == "server" or groups):
        return
    ws = root.workspaces[rc["inbox_workspace"]]
    rs = root.state.setdefault("inbox_remote", {}).setdefault(rname, {})
    new_rs: dict = {"groups": {}}
    hits: dict[tuple[str, int], dict] = {}
    where = f"remote {rname}"
    mirrored = {r.path for w in root.workspaces.values() for r in w.repos if r.remote == rname and not r.catchall}

    def delivered(js) -> bool:
        """A find in a mirrored repo that wasn't synced this time can't reach TODO.md yet:
        not recorded as seen, so it fires on the next sync that includes its repo."""
        path = issue_ref(js)[0]
        return path not in mirrored or path in synced

    def found(js, reason, first):
        path, iid = issue_ref(js)
        hits[(path, iid)] = js
        events.append(InboxEvent(rname, path, iid, reason, first))

    def refused(e: ApiError, what: str, perm: str, trigger: str) -> bool:
        if e.status in (401, 403):
            rep.add(where, f"can't list {what} (token needs {perm}); {trigger}: using mirrored repos only")
            return True
        rep.add(where, f"✗ listing {what}: {e}")
        return True

    if ib.get("assigned") == "server":
        if not me:
            rep.add(where, "inbox assigned: server needs username:; using mirrored repos only")
        else:
            try:
                lst = gl.assigned_issues()
            except ApiError as e:
                refused(e, "issues assigned to you server-wide", "user-level Work Item: Read", "assigned")
                lst = None
            if lst is not None:
                prev = rs.get("assigned")
                for js in lst:
                    ref = js["references"]["full"]
                    hits[issue_ref(js)] = js
                    if prev is None or ref not in prev:
                        found(js, "assigned to you", prev is None)
                new_rs["assigned"] = [js["references"]["full"] for js in lst if delivered(js)]
    for g in groups:
        try:
            lst = gl.group_issues(g)
        except ApiError as e:
            refused(e, f"issues of group {g}", "Work Item: Read on the group", "watch_groups")
            continue
        prev = (rs.get("groups") or {}).get(g)
        for js in lst:
            hits[issue_ref(js)] = js
            if prev is None or (
                js["references"]["full"] not in prev and (js.get("author") or {}).get("username") != me
            ):
                found(js, "new issue", prev is None)
        new_rs["groups"][g] = [js["references"]["full"] for js in lst if delivered(js)]
    if ib.get("mentions") == "server":
        try:
            todos = gl.todos()
        except ApiError as e:
            refused(e, "your GitLab to-dos", "Todo: Read", "mentions")
            todos = None
        if todos is not None:
            prev = rs.get("todos")
            for t in todos:
                if prev is None or t["id"] not in prev:
                    found(t["target"], "mentioned you", prev is None)
            new_rs["todos"] = sorted({t["id"] for t in todos if delivered(t["target"])} | set(prev or []))

    # catch-all: this sync's finds, plus issues already stored there that TODO.md links to
    by_path: dict[str, dict[int, dict]] = {}
    for (path, iid), js in hits.items():
        if path not in mirrored:
            by_path.setdefault(path, {})[iid] = js
    items = all_items(root)
    for k, _ in todo_keys(root, items):
        it = items[k]
        if it.repo.catchall and it.repo.remote == rname and it.meta.get("iid"):
            by_path.setdefault(it.repo.path, {})
            if it.meta["iid"] not in by_path[it.repo.path]:
                try:
                    by_path[it.repo.path][it.meta["iid"]] = gl.issue(it.repo.path, it.meta["iid"])
                except ApiError as e:
                    rep.add(it.repo.key, f"#{it.meta['iid']}: can't fetch from GitLab ({e}); left alone")
    for path, listing in sorted(by_path.items()):
        repo = add_catchall(ws, rname, path)
        sync_repo(root, gl, repo, push, dry, rep, renames, held, policy, events, listing=listing)
        if not dry:
            paths = root.state["catchall"].setdefault(rname, [])
            if path not in paths:
                paths.append(path)
    if not dry:
        for k in ("assigned", "todos"):
            if k not in new_rs and k in rs:
                new_rs[k] = rs[k]  # refused this time: keep what we knew
        new_rs["groups"] = {**{g: v for g, v in (rs.get("groups") or {}).items() if g in groups}, **new_rs["groups"]}
        root.state["inbox_remote"][rname] = new_rs


def retire_catchall(root: Root, rep: Report, renames: dict, dry: bool, remotes: set):
    """A project whose inbox finds were kept in the catch-all folder is mirrored now: point
    TODO.md at the mirrored files and delete the old copies (only those without local changes)."""
    for ws, rname, path in root.retired:
        if rname not in remotes:
            continue
        old = Repo(ws, CATCHALL, path.rpartition("/")[2], rname, path, {}, catchall=True)
        mrepo = next(r for w in root.workspaces.values() for r in w.repos if r.remote == rname and r.path == path)
        locals_, _, errors = load_locals(old)
        bases = load_base(root, old)
        kept = [Path(e.split(":")[0]).name for e in errors]
        for iid, L in locals_.items():
            new_f = next(mrepo.dir.glob(f"{iid}-*.md"), None) if mrepo.dir.exists() else None
            if new_f is None:
                kept.append(L.path.name)
                continue
            renames[root.key(L.path)] = root.key(new_f)
            if iid in bases and not changed_fields(L.rec, bases[iid]) and not L.new_comment:
                if not dry:
                    L.path.unlink()
            else:
                kept.append(L.path.name)
        where = old.key
        if kept:
            rep.add(
                where,
                f"{path} is mirrored now as {mrepo.key}; kept {', '.join(sorted(kept))} here "
                "(local changes, or not found there): move what you need over, then delete this folder",
            )
            continue
        rep.add(
            where, f"{path} is mirrored now as {mrepo.key}; {'would move' if dry else 'moved'} its inbox copies there"
        )
        if not dry:
            shutil.rmtree(old.dir, ignore_errors=True)
            shutil.rmtree(root.base_dir(old), ignore_errors=True)
            root.state["catchall"][rname].remove(path)
            root.state["bubbles"] = [renames.get(k, k) for k in root.state["bubbles"]]


def sync_issue(
    root, gl, repo, js, L: Local | None, B: dict | None, push, dry, rep, gate: LabelGate, trig: Triggers | None = None
):
    ws = repo.ws
    R = from_remote(js, ws)
    iid = R["meta"]["iid"]
    where = repo.key
    # a new comment does not change updated_at on gitlab.com, so compare the count too
    if (
        B
        and B["meta"].get("updated") == R["meta"]["updated"]
        and B["meta"].get("notes_count") == R["meta"]["notes_count"]
    ):
        notes = B.get("notes", [])
    else:
        notes = gl.notes(repo.path, iid)
    if trig:
        trig.check(R, L, notes)
    path = L.path if L else repo.dir / f"{iid}-{slug(R['title'])}.md"
    n_new = len(notes) - len(B.get("notes", [])) if B else 0
    new_notes = f"{n_new} new comment{'s' if n_new != 1 else ''}" if n_new > 0 else ""
    several = [l for l in R["meta"]["labels_raw"] if l in ws.columns.labels]
    if len(several) > 1:
        rep.add(
            where,
            f"#{iid}: has {len(several)} board labels ({', '.join(several)}); treated as "
            f"“{R['column']}”, the others go when you next change its column",
        )

    if L is None:
        if dry:
            rep.add(where, f"#{iid}: would download “{R['title']}”")
            return
        write_if_changed(path, render_issue(R, R["meta"], repo, notes))
        save_base(root, repo, R, notes)
        if not B or changed_fields(R, B):
            rep.add(where, f"#{iid}: ↓ {'new' if not B else 'restored'} “{R['title']}”")
        elif new_notes:
            rep.add(where, f"#{iid}: ↓ {new_notes}")
        return

    lrec = L.rec
    assert lrec is not None  # load_locals only hands over files that parsed
    if L.conflict or has_markers(lrec["description"]):
        rep.add(where, f"#{iid}: ⚠ unresolved conflict in {path.name}; fix it and remove the `conflict:` key")
        return

    base = B or {}
    merged, conflicts = merge(base, lrec, R)
    remote_changed = [f for f in changed_fields(R, base)] if B else []
    local_changed = changed_fields(lrec, B) if B else changed_fields(lrec, R)

    if conflicts:
        rep.add(where, f"#{iid}: ⚠ conflict in {', '.join(conflicts)}, edited on both sides; see {path.name}")
        if not dry:
            write_if_changed(path, render_issue(merged, R["meta"], repo, notes, L.new_comment, conflicts))
            save_base(root, repo, R, notes)
        return

    data, est = push_payload(merged, R, ws)
    refused = False
    if push and (data or est or L.new_comment):
        adding = {l for l in data.get("add_labels", "").split(",") if l}
        refused = bool(adding) and not gate.admit(adding, f"#{iid}")
    if push and not refused and (data or est or L.new_comment):
        what = describe_payload(data, est, merged)
        if L.new_comment:
            what = (what + ", " if what else "") + "comment"
        if dry:
            rep.add(where, f"#{iid}: would push {what}")
            return
        if data:
            gl.update(repo.path, iid, data)
        if est:
            gl.set_estimate(repo.path, iid, merged["estimate"])
        if L.new_comment:
            gl.add_note(repo.path, iid, L.new_comment)
        R = from_remote(gl.issue(repo.path, iid), ws)
        notes = gl.notes(repo.path, iid)
        write_if_changed(path, render_issue(R, R["meta"], repo, notes))
        save_base(root, repo, R, notes)
        rep.add(where, f"#{iid}: ↑ {what}")
        if remote_changed or new_notes:
            changed = [*remote_changed, new_notes] if new_notes else remote_changed
            rep.add(where, f"#{iid}: ↓ merged remote change in {', '.join(changed)}")
        return

    down = remote_changed + ([new_notes] if new_notes else [])
    if dry:
        if down:
            rep.add(where, f"#{iid}: would merge remote change in {', '.join(down)}")
        return
    meta = dict(R["meta"])
    write_if_changed(path, render_issue(merged, meta, repo, notes, L.new_comment))
    save_base(root, repo, R, notes)
    if down:
        rep.add(where, f"#{iid}: ↓ {', '.join(down)}")
    if local_changed and not push and not refused:
        rep.add(where, f"#{iid}: local change in {', '.join(local_changed)} (push with `iss sync`)")


def create_issue(root, gl, repo, L: Local, rep, renames):
    ws, rec = repo.ws, L.rec
    assert rec is not None  # load_locals only hands over files that parsed
    labels = new_issue_labels(ws, rec)
    data = {"title": rec["title"], "description": rec["description"], "labels": ",".join(labels)}
    if rec["due"]:
        data["due_date"] = rec["due"]
    js = gl.create(repo.path, data)
    iid = js["iid"]
    if rec["closed"]:
        gl.update(repo.path, iid, {"state_event": "close"})
    if rec["estimate"]:
        gl.set_estimate(repo.path, iid, rec["estimate"])
    if L.new_comment:
        gl.add_note(repo.path, iid, L.new_comment)
    R = from_remote(gl.issue(repo.path, iid), ws)
    notes = gl.notes(repo.path, iid)
    new_path = repo.dir / f"{iid}-{slug(R['title'])}.md"
    write_if_changed(new_path, render_issue(R, R["meta"], repo, notes))
    save_base(root, repo, R, notes)
    if new_path != L.path:
        renames[root.key(L.path)] = root.key(new_path)
        L.path.unlink()
    rep.add(repo.key, f"#{iid}: ↑ created “{R['title']}” ({L.path.name} → {new_path.name})")


# --------------------------------------------------------------------------- board / todo / index

LINE_RE = re.compile(r"^(\s*)- \[(.)\] (~~)?\[([^\]]*)\]\(([^)\s]+\.md)\)(.*)$")
META_RE = re.compile(r"^(#[^\s#]+|!{1,3}|\[\d{4}-\d{2}-\d{2}\]|est:\S+)$")
HEAD_RE = re.compile(r"^##\s+(\S+)\s*$")


BUBBLE = "💬"


def parse_line(s: str):
    # iss's "something new here" flag: only a 💬 at the very end; one inside a title is the title's
    s, n = re.subn(r"\s+" + BUBBLE + r"\s*$", "", s)
    bubble = n > 0
    m = LINE_RE.match(s)
    if not m:
        return None
    rest = m.group(6).rstrip()
    # crossed out (= closed) only when ~~ wraps everything after the checkbox.
    # Opening ~~ without the closing one at the very end (a tag added after it, or only the
    # title crossed out): drop that ~~ pair for parsing and leave open/closed alone (None).
    struck = None if m.group(3) else False
    if m.group(3) and rest.endswith("~~"):
        struck, rest = True, rest[:-2]
    elif m.group(3) and "~~" in rest:
        i = rest.rindex("~~")
        rest = rest[:i] + rest[i + 2 :]
    words = rest.split()
    meta = []
    while words and META_RE.match(words[-1]):
        meta.insert(0, words.pop())
    out = {
        "indent": m.group(1),
        "mark": m.group(2),
        "link": m.group(5),
        "title": " ".join(words),
        "struck": struck,
        "tags": [],
        "priority": 0,
        "due": None,
        "est": None,
        "bubble": bubble,
    }
    for t in meta:
        if t.startswith("#"):
            out["tags"].append(t[1:])
        elif t.startswith("!"):
            out["priority"] = len(t)
        elif t.startswith("["):
            out["due"] = t[1:-1]
        else:
            out["est"] = t[4:]
    return out


@dataclass
class Item:
    key: str
    path: Path
    repo: Repo
    rec: dict
    meta: dict
    conflict: bool


def collect(root: Root, ws: Workspace) -> dict[str, Item]:
    items = {}
    for repo in ws.repos:
        by_iid, new, _ = load_locals(repo)
        for L in [*by_iid.values(), *new]:
            k = root.key(L.path)
            items[k] = Item(k, L.path, repo, L.rec, L.meta, bool(L.conflict) or has_markers(L.rec["description"]))
    return items


def all_items(root: Root) -> dict[str, Item]:
    items: dict[str, Item] = {}
    for ws in root.workspaces.values():
        items.update(collect(root, ws))
    return items


def resolve_link(root: Root, base: Path, link: str, items: dict[str, Item]) -> tuple[str | None, str | None]:
    """Issue key for a TODO.md line's link -> (key, None), or (None, problem).
    A line copied from a BOARD.md or INDEX.md has a link relative to that file's folder;
    it is found by trying every workspace and project folder, and accepted only if unique."""
    key = root.key(base / link)
    if key in items:
        return key, None
    found: set[str] = set()
    for ws in root.workspaces.values():
        for d in [ws.dir] + [ws.dir / proj for proj in ws.projects]:
            k = root.key(d / link)
            if k in items:
                found.add(k)
    if len(found) == 1:
        return found.pop(), None
    if found:
        return None, f"matches several issues ({', '.join(sorted(found))}); use the full path"
    return None, "can't find an issue file for this link"


def line_attrs(it: Item) -> dict:
    r = it.rec
    return {
        "title": r["title"],
        "column": r["column"],
        "closed": r["closed"],
        "tags": r["tags"],
        "priority": r["priority"],
        "due": r["due"],
        "est": fmt_dur(r["estimate"]),
        "mark": it.repo.ws.marks.mark_of(r["column"]),
    }


def render_line(it: Item, start: Path, indent="") -> str:
    a = line_attrs(it)
    ref = f"{it.repo.name}#{it.meta.get('iid') or 'new'}" + (" ⚠" if it.conflict else "")
    strike = "~~" if a["closed"] else ""
    parts = [f"{indent}- [{a['mark']}] {strike}[{ref}]({rel(it.path, start)})", a["title"], "#" + a["column"]]
    parts += ["#" + tagify(t) for t in a["tags"]]
    if a["priority"]:
        parts.append("!" * a["priority"])
    if a["due"]:
        parts.append(f"[{a['due']}]")
    if a["est"]:
        parts.append(f"est:{a['est']}")
    return " ".join(parts) + strike


def update_frontmatter(path: Path, updates: dict):
    text = path.read_text(encoding="utf-8")
    fm, body = split_file(text)
    fm.update(updates)
    head = yaml.safe_dump(fm, sort_keys=False, allow_unicode=True, default_flow_style=None, width=1000)
    path.write_text(f"---\n{head}---\n{body}", encoding="utf-8")


def label_names(root: Root, items: dict | None = None) -> dict[str, str]:
    """`#front_end` → `front end`: labels seen at the last sync, column and priority labels, then tags in use."""
    known = {tagify(n): n for names in root.state["labels"].values() for n in names}
    for w in root.workspaces.values():
        known.update({tagify(n): n for n in [*w.columns.labels, *w.prio.rev]})
    for it in (items if items is not None else all_items(root)).values():
        known.update({tagify(t): t for t in it.rec["tags"]})
    return known


def tag_label(ws: Workspace, t: str, known: dict[str, str]) -> tuple[str, str | None]:
    """The label a typed `#tag` stands for, or a problem if it's a priority or column label."""
    lab = known.get(t, t)
    if lab in ws.prio.rev:
        return lab, f"#{t} is a priority label; use !, !! or !!! for priority"
    if lab in ws.columns.labels:
        return lab, f"#{t} is a column label; use the mark or #{ws.columns.by_label[lab]} for the column"
    return lab, None


def todo_keys(root: Root, items: dict) -> list[tuple[str, dict]]:
    """(issue key, parsed line) for every issue line of the root TODO.md that resolves."""
    todo = root.dir / "TODO.md"
    if not todo.exists():
        return []
    out = []
    for ln in todo.read_text(encoding="utf-8").splitlines():
        p = parse_line(ln)
        if p:
            k, _ = resolve_link(root, root.dir, p["link"], items)
            if k:
                out.append((k, p))
    return out


def clear_bubbles(root: Root, items: dict):
    """A 💬 the user deleted from a TODO.md line stays deleted."""
    gone = {k for k, p in todo_keys(root, items) if not p["bubble"]}
    root.state["bubbles"] = [k for k in root.state["bubbles"] if k not in gone]


@dataclass
class InboxEvent:
    remote: str
    path: str  # GitLab project path
    iid: int
    reason: str  # "assigned to you", "new issue", "new comment", "mentioned you"
    first: bool  # found by a first run: goes under "## New import"


INBOX_HEADING, IMPORT_HEADING = "## inbox", "## New import"
BUBBLE_ONLY = {"new comment"}  # reasons that never add a line of their own


def insert_under(lines: list[str], heading: str, new: list[str]) -> list[str]:
    """Append `new` at the end of the `heading` section (before its trailing blank lines);
    a missing heading goes before the first `## ` heading, or at the end."""
    if heading not in lines:
        at = next((i for i, l in enumerate(lines) if l.startswith("## ")), None)
        if at is None:
            if lines and lines[-1].strip():
                lines = [*lines, ""]
            return [*lines, heading, *new]
        return [*lines[:at], heading, *new, "", *lines[at:]]
    i = lines.index(heading) + 1
    while i < len(lines) and not lines[i].startswith("## "):
        i += 1
    while i > lines.index(heading) + 1 and not lines[i - 1].strip():
        i -= 1
    return lines[:i] + new + lines[i:]


def apply_inbox(root: Root, events: list[InboxEvent], rep: Report, dry: bool):
    """New lines under ## inbox / ## New import for issues not in TODO.md, 💬 for those that are."""
    if not events:
        return
    items = all_items(root)
    by_key: dict[str, list[InboxEvent]] = {}
    for ev in events:
        repo = next(
            (r for ws in root.workspaces.values() for r in ws.repos if r.remote == ev.remote and r.path == ev.path),
            None,
        )
        f = next(repo.dir.glob(f"{ev.iid}-*.md"), None) if repo and repo.dir.exists() else None
        if f is None or root.key(f) not in items:
            continue  # not downloaded (dry run, or its repo wasn't synced)
        by_key.setdefault(root.key(f), []).append(ev)
    listed = {k for k, _ in todo_keys(root, items)}
    todo = root.dir / "TODO.md"
    text = todo.read_text(encoding="utf-8") if todo.exists() else TODO_HEADER
    lines = text.splitlines()
    add: dict[str, list[str]] = {INBOX_HEADING: [], IMPORT_HEADING: []}
    for k, evs in by_key.items():
        reasons = ", ".join(dict.fromkeys(e.reason for e in evs))
        line = render_line(items[k], root.dir, "")
        m = LINE_RE.match(line)
        assert m  # render_line always writes a link line
        ref = m.group(4)
        if k in listed:
            if all(e.first for e in evs):
                continue  # a first run reports what matches now; you already have these listed
            if k not in root.state["bubbles"]:
                rep.add("TODO.md", f"{'would flag' if dry else BUBBLE} {ref} ({reasons})")
                if not dry:
                    root.state["bubbles"].append(k)
            continue
        if all(e.reason in BUBBLE_ONLY for e in evs):
            continue
        reasons = ", ".join(dict.fromkeys(e.reason for e in evs if e.reason not in BUBBLE_ONLY))
        heading = IMPORT_HEADING if all(e.first for e in evs) else INBOX_HEADING
        rep.add("TODO.md", f"{'would add' if dry else '+'} {ref} ({reasons})")
        add[heading].append(line)
        listed.add(k)
    if dry:
        return
    for heading, new in add.items():
        if new:
            lines = insert_under(lines, heading, new)
    write_if_changed(todo, "\n".join(lines) + "\n")


def ingest(root: Root, rep: Report, write=True) -> set[str]:
    """Apply edits made to issue lines in every workspace's BOARD.md and the root TODO.md back
    to the issue files. Always covers all workspaces, whatever a command was asked to sync:
    a list line that isn't read here would be overwritten by the next refresh.
    write=False (dry run): keep them in ws.pending, which read_local applies in memory.
    Returns the keys of issues held back (copies edited differently); empty for now."""
    rendered = root.state["rendered"]
    items = all_items(root)
    clear_bubbles(root, items)
    known = label_names(root, items)
    for w in root.workspaces.values():
        if (w.dir / "TODO.md").exists():
            rep.add(f"{w.name}/TODO.md", f"{w.name}/TODO.md is no longer used; move its lines to TODO.md")
    docs = [(w.dir / "BOARD.md", w) for w in root.workspaces.values()] + [(root.dir / "TODO.md", None)]
    proposals: dict[str, list[tuple[str, dict, Item]]] = {}
    for doc, board_ws in docs:
        if not doc.exists():
            continue
        is_board = board_ws is not None
        where = root.key(doc)
        heading = None
        for ln in doc.read_text(encoding="utf-8").splitlines():
            h = HEAD_RE.match(ln)
            if h:
                heading = h.group(1) if is_board and h.group(1) in board_ws.columns.label else None
                continue
            p = parse_line(ln)
            if not p:
                continue
            if is_board:
                key = root.key(doc.parent / p["link"])
            else:
                key, problem = resolve_link(root, doc.parent, p["link"], items)
                if key is None:
                    rep.add(where, f"{p['link']}: {problem}")
                    continue
            prev, it = rendered.get(key), items.get(key)
            if not prev or not it or "column" not in prev:  # "column": skip state from before phase 1
                continue
            ws, name = it.repo.ws, root.key(it.path)
            up = {}
            if p["title"] and p["title"] != " ".join(prev["title"].split()):
                up["title"] = p["title"]
            col_tags = [t for t in p["tags"] if t in ws.columns.label]
            moved = [t for t in col_tags if t != prev["column"]]
            if moved:
                up["column"] = moved[0]
            elif is_board and heading and heading != prev["column"]:
                up["column"] = heading
            elif p["mark"] != prev["mark"]:
                col = ws.columns.for_mark(p["mark"], ws.marks)
                if col is None:
                    rep.add(where, f"{name}: this workspace has no column for [{p['mark']}]; left as is")
                elif col != prev["column"]:
                    up["column"] = col
            if p["struck"] is None:
                rep.add(where, f"{name}: ~~ doesn't wrap the whole line; open/closed left as is")
            elif p["struck"] != prev["closed"]:
                up["closed"] = p["struck"]
            tags = set()
            for t in p["tags"]:
                if t in ws.columns.label:
                    continue
                lab, problem = tag_label(ws, t, known)
                if problem:
                    rep.add(where, f"{name}: {problem}")
                else:
                    tags.add(lab)
            tags = sorted(tags)
            if tags != sorted(prev["tags"]):
                up["tags"] = tags
            if p["priority"] != prev["priority"]:
                up["priority"] = p["priority"]
            if p["due"] != prev["due"]:
                up["due"] = p["due"]
            if p["est"] != prev["est"]:
                up["estimate"] = p["est"]
            if up:
                proposals.setdefault(key, []).append((where, up, it))
    # copies of one issue (TODO.md twice, BOARD.md + TODO.md...) must agree, or nothing is applied
    held = set()
    for key, props in proposals.items():
        where, up, it = props[0]
        if len({json.dumps(u, sort_keys=True) for _, u, _ in props}) > 1:
            held.add(key)
            rep.add(
                where,
                f"{key}: edited differently in {', '.join(sorted({w for w, _, _ in props}))}; "
                "nothing applied, make the copies agree",
            )
            continue
        if write:
            update_frontmatter(it.path, up)
        else:
            it.repo.ws.pending.setdefault(it.path.resolve(), {}).update(up)
        rep.add(where, f"{key}: {', '.join(up)} edited on the list")
    return held


def regen(root: Root, ws: Workspace, renames: dict | None = None, held: frozenset = frozenset()):
    renames = renames or {}
    items = collect(root, ws)
    cutoff = (dt.datetime.now(dt.UTC) - dt.timedelta(days=ws.closed_days)).isoformat()

    def recent(it):
        u = it.meta.get("updated")
        return not u or str(u) >= cutoff

    def sort_key(it):
        return (-it.rec["priority"], it.rec["due"] or "9999", int(it.meta.get("iid") or 10**9), it.key)

    # BOARD.md: keep your order inside each column, append newcomers
    board = ws.dir / "BOARD.md"
    entries: dict[str, list[tuple[str, str]]] = {}  # heading -> [(key, line as typed)]
    if board.exists():
        col = None
        for ln in board.read_text(encoding="utf-8").splitlines():
            h = HEAD_RE.match(ln)
            if h:
                col = h.group(1)
                continue
            p = parse_line(ln)
            if p and col:
                k = root.key(ws.dir / p["link"])
                entries.setdefault(col, []).append((renames.get(k, k), ln))
    # held (copies edited differently): each copy stays exactly as typed, in its place; one under a
    # heading that isn't a column goes to the end of the column it was last shown in
    held_here = {k for es in entries.values() for k, _ in es if k in held and k in items}
    rendered = root.state["rendered"]
    for hd, es in list(entries.items()):
        if hd not in ws.columns.label:
            for k, ln in es:
                if k in held_here:
                    target = (rendered.get(k) or {}).get("column") or items[k].rec["column"]
                    entries.setdefault(target, []).append((k, ln))
    out = [
        f"# {ws.name} board",
        "",
        "<!-- Generated by iss. Edit lines in place: move a line under another heading or change [ ]/[x]/... to",
        "     change its column, cross it out (~~...~~) to close it, edit #tags, !/!!/!!!, [YYYY-MM-DD], est:2h",
        "     or the title. Order inside a column is kept. -->",
        "",
    ]
    for cname in ws.columns.names:
        members = {
            k: it
            for k, it in items.items()
            if k not in held_here and it.rec["column"] == cname and (not it.rec["closed"] or recent(it))
        }
        lines, placed = [], set()
        for k, ln in entries.get(cname, []):
            if k in held_here:
                lines.append(ln)
            elif k in members:
                lines.append(render_line(items[k], ws.dir))
                placed.add(k)
        lines += [
            render_line(it, ws.dir)
            for it in sorted(
                (it for k, it in members.items() if k not in placed), key=lambda it: (it.rec["closed"], *sort_key(it))
            )
        ]
        out.append(f"## {cname}")
        out.append("")
        out += lines
        if lines:
            out.append("")
    write_if_changed(board, "\n".join(out).rstrip() + "\n")

    # INDEX.md per project
    for proj in ws.projects:
        pdir = ws.dir / proj
        pitems = [it for it in items.values() if it.repo.project == proj]
        out = [f"# {proj}", "", "<!-- Generated by iss; edits here are overwritten. -->", ""]
        for repo in [r for r in ws.repos if r.project == proj]:
            ri = [it for it in pitems if it.repo is repo]
            out += [f"## {repo.name} · `{repo.ref}`", ""]
            pos = {n: i for i, n in enumerate(ws.columns.names)}
            open_ = sorted(
                (it for it in ri if not it.rec["closed"]), key=lambda it: (pos[it.rec["column"]], *sort_key(it))
            )
            out += [render_line(it, pdir) for it in open_] or ["_no open issues_"]
            closed = [it for it in ri if it.rec["closed"] and recent(it)]
            if closed:
                out += ["", f"<details><summary>recently closed ({len(closed)})</summary>", ""]
                out += [render_line(it, pdir) for it in sorted(closed, key=sort_key)]
                out += ["", "</details>"]
            out.append("")
        tags: dict[str, list[Item]] = {}
        for it in pitems:
            if not it.rec["closed"]:
                for t in it.rec["tags"]:
                    tags.setdefault(t, []).append(it)
        if tags:
            out += ["## by tag", ""]
            for t in sorted(tags):
                refs = ", ".join(
                    f"[{it.repo.name}#{it.meta.get('iid') or 'new'}]({rel(it.path, pdir)})"
                    for it in sorted(tags[t], key=sort_key)
                )
                out.append(f"- #{tagify(t)}: {refs}")
            out.append("")
        write_if_changed(pdir / "INDEX.md", "\n".join(out).rstrip() + "\n")

    # remember what we rendered, so edits to lines can be detected next time
    rendered = root.state["rendered"]
    prefix = root.key(ws.dir) + "/"
    for k in [k for k in rendered if k.startswith(prefix) and k not in held]:
        del rendered[k]
    for k, it in items.items():
        if k not in held:  # held: keep the old state so the disagreement is found again next time
            rendered[k] = line_attrs(it)


# --------------------------------------------------------------------------- git

TODO_HEADER = (
    "# TODO\n\n<!-- Your list across all workspaces: headings, order and your own lines are yours. "
    "Copy issue lines here from any BOARD.md or INDEX.md; iss keeps them up to date and syncs "
    "edits to them. -->\n\n"
)


def regen_todo(root: Root, renames: dict | None = None, held: frozenset = frozenset()):
    """Refresh issue lines of the root TODO.md in place; every other line stays as it is."""
    renames = renames or {}
    todo = root.dir / "TODO.md"
    if not todo.exists():
        todo.write_text(TODO_HEADER, encoding="utf-8")
        return
    items = all_items(root)
    lines = []
    for ln in todo.read_text(encoding="utf-8").splitlines():
        p = parse_line(ln)
        if p:
            k, _ = resolve_link(root, root.dir, p["link"], items)
            k = renames.get(k, k)
            if k is None:  # renamed by this sync: the old path is no longer an item
                k0 = root.key(root.dir / p["link"])
                k = renames.get(k0)
            if k in items and k not in held:
                ln = render_line(items[k], root.dir, p["indent"])
                if k in root.state["bubbles"]:
                    ln += " " + BUBBLE
        lines.append(ln)
    write_if_changed(todo, "\n".join(lines) + "\n")


def warn_unknown_tags(root: Root, rep: Report, wss: list):
    """Offline: tags in issue files that weren't labels of their project at the last sync."""
    for ws in wss:
        for repo in ws.repos:
            cached = root.state["labels"].get(repo.key)
            if cached is None:
                continue
            by_iid, new, _ = load_locals(repo)
            for L in [*by_iid.values(), *new]:
                for t in L.rec["tags"]:
                    if t not in cached:
                        rep.add(
                            repo.key,
                            f"{root.key(L.path)}: #{tagify(t)} isn't a label in {repo.path} yet (as of the last sync)",
                        )


def refresh_lists(root: Root, renames: dict | None = None, held: frozenset = frozenset()):
    for ws in root.workspaces.values():
        regen(root, ws, renames, held)
    regen_todo(root, renames, held)


def git(root: Root, *args, check=True):
    return subprocess.run(["git", "-C", str(root.dir), *args], capture_output=True, text=True, check=check)


def git_commit(root: Root, msg: str):
    if not (root.dir / ".git").exists() or not shutil.which("git"):
        return
    git(root, "add", "-A")
    if git(root, "diff", "--cached", "--quiet", check=False).returncode == 0:
        return
    ident = (
        []
        if git(root, "config", "user.name", check=False).stdout.strip()
        else ["-c", "user.name=iss", "-c", "user.email=iss@localhost"]
    )
    git(root, *ident, "commit", "-q", "-m", msg)


# --------------------------------------------------------------------------- commands


def cmd_sync(args, push: bool):
    root = Root(find_root())
    wss = root.select(args.workspace)
    rep, renames = Report(), {}
    if not args.dry_run:
        git_commit(root, f"iss: snapshot before {'sync' if push else 'pull'}")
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
    server_inbox = {k for k, rc in root.remotes.items() if (rc or {}).get("inbox_workspace") in {w.name for w in wss}}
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
        for repo in repos:
            try:
                policy = getattr(args, "new_labels", None) or root.remotes[rname].get("new_labels", "refuse")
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
                )
                synced.add(repo.path)
            except Unreachable as e:
                rep.add(f"remote {rname}", f"✗ connection lost, stopping this remote: {e}")
                break
            except ApiError as e:
                rep.add(repo.key, f"✗ {e}")
        else:
            if rname in server_inbox:
                policy = getattr(args, "new_labels", None) or root.remotes[rname].get("new_labels", "refuse")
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
    if not args.dry_run:
        refresh_lists(root, renames, frozenset(held))
        root.save_state()
        git_commit(root, f"iss: {'sync' if push else 'pull'}")
    rep.show()


def cmd_status(args):
    root = Root(find_root())
    rep = Report()
    held = ingest(root, rep)
    refresh_lists(root, held=frozenset(held))
    warn_unknown_tags(root, rep, root.select(args.workspace))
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
            last = root.state["repos"].get(repo.key, {}).get("last_sync")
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
    root.save_state()
    rep.show()


def cmd_new(args):
    root = Root(find_root())
    try:
        wsn, proj, rname = args.where.split("/")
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
    rec = {
        "title": " ".join(title),
        "description": args.body or "",
        "column": column,
        "closed": False,
        "tags": sorted(tags),
        "priority": pr,
        "due": due,
        "estimate": est or 0,
    }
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
    cfg = load_yaml(find_root() / CONFIG)
    remotes, marks = cfg.get("remotes") or {}, Marks(cfg.get("marks"))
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
            print(f"✓ {name}  {cfg['url']}  GitLab {v.get('version', '?')}")
        except (Unreachable, ApiError) as e:
            print(f"✗ {name}  {cfg['url']}  {e}")
        if not cfg.get("username"):
            print(f"  {name}: no username: set, so assigned/mention triggers are off")


INIT_CONFIG = """\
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
# Repos in this project:  <folder name>: <remote>:<group/path>
# Long form allows a filter passed to the GitLab issues API, e.g. only yours:
#   web: {remote: work, path: group/web, query: {scope: assigned_to_me}}
repos:
  api: work:group/api
"""


def cmd_init(args):
    d = Path(args.dir).expanduser()
    if (d / CONFIG).exists():
        raise UserError(f"{d / CONFIG} already exists")
    (d / "work" / "example").mkdir(parents=True, exist_ok=True)
    (d / CONFIG).write_text(INIT_CONFIG)
    (d / "work" / "workspace.yaml").write_text(INIT_WORKSPACE)
    (d / "work" / "example" / "project.yaml").write_text(INIT_PROJECT)
    if not (d / ".git").exists() and shutil.which("git"):
        subprocess.run(["git", "init", "-q", str(d)], check=False)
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


if __name__ == "__main__":
    sys.exit(main())

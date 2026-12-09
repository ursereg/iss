from __future__ import annotations

import json
import re
from dataclasses import dataclass
from pathlib import Path
from typing import Any, TypedDict

import yaml
from pydantic import BaseModel, ConfigDict, Field, ValidationError, field_validator

from iss.config import Repo, Root, Workspace, format_errors
from iss.util import fmt_dur, norm_due, norm_tags, norm_text, parse_dur

MARK_COMMENTS = "<!-- iss:comments (read-only, refreshed on sync) -->"


MARK_NEW = "<!-- iss:new-comment (write below this heading; posted on next sync) -->"


class IssueRecord(TypedDict):
    """The fields iss syncs, normalised: the same shape for the file, GitLab and the base snapshot."""

    title: str
    description: str
    column: str
    closed: bool
    tags: list[str]
    priority: int  # 0-3
    due: str | None  # YYYY-MM-DD
    estimate: int  # seconds


class IssueMeta(TypedDict, total=False):
    """Read-only facts about an issue, refreshed from GitLab."""

    iid: int | None  # None in a local file until the issue is created
    url: str | None
    author: str | None
    assignees: list[str]
    milestone: str | None
    updated: str | None
    notes_count: int | None
    labels_raw: list[str]


class RemoteRecord(IssueRecord):
    meta: IssueMeta


class Note(TypedDict):
    id: int
    author: str
    created: str
    body: str


def _str_or_none(v: Any) -> Any:
    return None if v is None else str(v)


class FrontMatter(BaseModel):
    """The YAML front matter of an issue file."""

    model_config = ConfigDict(extra="forbid")

    iid: int | None = Field(None, description="Issue number in its repo (read-only; none until created).")
    repo: str | None = Field(None, description="remote:group/path (read-only).")
    title: str = Field("", description="Issue title.")
    column: str | None = Field(None, description="Board column; empty means the workspace's default_column.")
    closed: bool = Field(False, description="GitLab's closed state.")
    tags: list[str] = Field(default_factory=list, description="Labels other than column and priority labels.")
    priority: int = Field(0, description="0-3, or ! !! !!!.")
    due: str | None = Field(None, description="Due date, YYYY-MM-DD.")
    estimate: int = Field(0, description="Time estimate, e.g. 3h, 1h30m, 2d; a bare number is hours. Seconds here.")
    conflict: dict[str, Any] | None = Field(None, description="What GitLab has where both sides changed a field.")
    url: str | None = Field(None, description="Read-only.")
    author: str | None = Field(None, description="Read-only.")
    assignees: list[str] = Field(default_factory=list, description="Read-only.")
    milestone: str | None = Field(None, description="Read-only.")
    updated: str | None = Field(None, description="Read-only.")

    @field_validator("title", mode="before")
    @classmethod
    def _title(cls, v: Any) -> str:
        t = "" if v is None else str(v).strip()
        if not t:
            raise ValueError("title is empty")
        return t

    _column = field_validator("column", "url", "author", "milestone", "updated", mode="before")(_str_or_none)

    @field_validator("closed", mode="before")
    @classmethod
    def _closed(cls, v: Any) -> Any:
        if v is None:
            return False
        if not isinstance(v, bool):
            raise ValueError(f"closed must be true or false, not {v!r}")
        return v

    @field_validator("tags", mode="before")
    @classmethod
    def _tags(cls, v: Any) -> list[str]:
        return norm_tags(v)

    @field_validator("priority", mode="before")
    @classmethod
    def _priority(cls, v: Any) -> int:
        if not v:
            return 0
        if isinstance(v, str):
            v = len(v) if set(v) == {"!"} else int(v)
        return max(0, min(3, int(v)))

    @field_validator("due", mode="before")
    @classmethod
    def _due(cls, v: Any) -> str | None:
        return norm_due(v)

    @field_validator("estimate", mode="before")
    @classmethod
    def _estimate(cls, v: Any) -> int:
        return parse_dur(v)

    @field_validator("conflict", mode="before")
    @classmethod
    def _conflict(cls, v: Any) -> Any:
        return v or None


FIELDS = ["title", "description", "column", "closed", "tags", "priority", "due", "estimate"]


SCALARS = ["title", "column", "closed", "priority", "due", "estimate"]


def from_remote(js: dict, ws: Workspace) -> RemoteRecord:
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
    rec: IssueRecord | None
    meta: IssueMeta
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
        raw, body = split_file(path.read_text(encoding="utf-8"))
        raw.update(ws.pending.get(path.resolve(), {}))
        fm = FrontMatter.model_validate(raw)
        desc, new = parse_body(body)
        column = fm.column or ws.columns.default
        if column not in ws.columns.label:
            raise ValueError(f"column {column!r} is not a column of this workspace ({', '.join(ws.columns.names)})")
        rec = IssueRecord(
            title=fm.title,
            description=desc,
            column=column,
            closed=fm.closed,
            tags=fm.tags,
            priority=fm.priority,
            due=fm.due,
            estimate=fm.estimate,
        )
        meta = IssueMeta(
            iid=fm.iid,
            url=fm.url,
            author=fm.author,
            assignees=fm.assignees,
            milestone=fm.milestone,
            updated=fm.updated,
        )
        return Local(path, rec, meta, new, fm.conflict)
    except ValidationError as e:
        return Local(path, None, {}, "", None, f"{path.name}: {format_errors(e)}")
    except Exception as e:
        return Local(path, None, {}, "", None, f"{path.name}: {e}")


def render_issue(
    rec: IssueRecord,
    meta: IssueMeta,
    repo: Repo,
    notes: list[Note],
    new_comment: str = "",
    conflict: dict[str, Any] | None = None,
) -> str:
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


def load_base(root: Root, repo: Repo) -> dict[int, dict[str, Any]]:
    """Last-synced snapshots by iid: a RemoteRecord plus its notes."""
    d = root.base_dir(repo)
    return {int(p.stem): json.loads(p.read_text()) for p in d.glob("*.json")} if d.exists() else {}


def save_base(root: Root, repo: Repo, rec: RemoteRecord, notes: list[Note]):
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


def update_frontmatter(path: Path, updates: dict):
    text = path.read_text(encoding="utf-8")
    fm, body = split_file(text)
    fm.update(updates)
    head = yaml.safe_dump(fm, sort_keys=False, allow_unicode=True, default_flow_style=None, width=1000)
    path.write_text(f"---\n{head}---\n{body}", encoding="utf-8")

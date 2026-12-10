from __future__ import annotations

import copy
import functools
import hashlib
import json
import re
from collections.abc import Sequence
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


class Comment(TypedDict):
    """A comment as filed under `## Comments`."""

    author: str
    created: str  # as the file shows it: YYYY-MM-DD HH:MM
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


@functools.lru_cache(maxsize=16384)
def _load_front_matter(text: str) -> Any:
    """`yaml.safe_load` of a front matter text, kept: an operation reads every issue file
    several times (items, lists, labels), and parsing the YAML is most of that. Callers get a
    copy (`split_file`), as they change what they get."""
    return yaml.safe_load(text)


def split_file(text: str):
    if not text.startswith("---\n"):
        raise ValueError("missing front matter (file must start with ---)")
    end = text.find("\n---\n", 4)
    if end < 0:
        if text.rstrip().endswith("\n---"):
            end = len(text.rstrip()) - 4
        else:
            raise ValueError("front matter is not closed with ---")
    fm = copy.deepcopy(_load_front_matter(text[4:end])) or {}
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
        if ws.pending:  # edits typed on list lines, held by a dry run (keyed by resolved path)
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


def load_base_one(root: Root, repo: Repo, iid: int) -> dict[str, Any] | None:
    """One issue's last-synced snapshot, or None if it was never synced."""
    p = root.base_dir(repo) / f"{iid}.json"
    return json.loads(p.read_text()) if p.exists() else None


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


def update_frontmatter(path: Path, updates: dict, remove: Sequence[str] = ()) -> None:
    text = path.read_text(encoding="utf-8")
    fm, body = split_file(text)
    fm.update(updates)
    for k in remove:
        fm.pop(k, None)
    head = yaml.safe_dump(fm, sort_keys=False, allow_unicode=True, default_flow_style=None, width=1000)
    path.write_text(f"---\n{head}---\n{body}", encoding="utf-8")


_COMMENT_HEAD = re.compile(r"^### @(\S+) · (.+?)\s*$", re.M)


def read_comments(path: Path) -> list[Comment]:
    """The comments filed under `## Comments` (between MARK_COMMENTS and MARK_NEW or the end), in file order."""
    text = path.read_bytes().decode("utf-8").replace("\r\n", "\n")
    i = text.find(MARK_COMMENTS)
    if i < 0:
        return []
    j = text.find(MARK_NEW, i)
    section = text[i + len(MARK_COMMENTS) : j if j >= 0 else len(text)]
    heads = list(_COMMENT_HEAD.finditer(section))
    out: list[Comment] = []
    for k, m in enumerate(heads):
        end = heads[k + 1].start() if k + 1 < len(heads) else len(section)
        body = section[m.end() : end].strip("\n")
        body = re.sub(r"^(?:[ \t]*\n)+", "", body)
        body = re.sub(r"(?:\n[ \t]*)+$", "", body)
        out.append(Comment(author=m.group(1), created=m.group(2), body=body))
    return out


def revision(path: Path) -> str:
    """An issue's revision: a hash of its file's bytes."""
    return hashlib.sha256(path.read_bytes()).hexdigest()[:16]


def _split_raw(path: Path) -> tuple[str, str]:
    """The file as (front matter with its closing ---, body), bytes kept as they are (no newline translation)."""
    text = path.read_bytes().decode("utf-8")
    if not text.startswith("---\n"):
        raise ValueError(f"{path.name}: missing front matter (file must start with ---)")
    end = text.find("\n---\n", 4)
    if end >= 0:
        return text[: end + 5], text[end + 5 :]
    if text.rstrip().endswith("\n---"):
        return text, ""
    raise ValueError(f"{path.name}: front matter is not closed with ---")


def _write_raw(path: Path, head: str, body: str) -> None:
    path.write_bytes((head + body).encode("utf-8"))


def set_description(path: Path, text: str) -> None:
    """Replace the description (from the front matter to the first marker or the end); keep every other byte."""
    head, body = _split_raw(path)
    found = [i for i in (body.find(MARK_COMMENTS), body.find(MARK_NEW)) if i >= 0]
    if found:
        cut = min(found)
        body = "\n" + text + "\n\n" + body[cut:]
    else:
        body = "\n" + text + "\n"
    _write_raw(path, head, body)


def set_new_comment(path: Path, text: str) -> None:
    """Replace the text under `## New comment` (as render_issue writes it); keep every other byte."""
    head, body = _split_raw(path)
    i = body.find(MARK_NEW)
    if i < 0:
        if not text:
            return  # nothing waiting and nothing to write
        sep = "" if not body or body.endswith("\n") else "\n"
        _write_raw(path, head, body + sep + "\n" + MARK_NEW + "\n## New comment\n\n" + text + "\n")
        return
    after = i + len(MARK_NEW)
    m = re.compile(r"[ \t\r]*\n?\s*## New comment[ \t\r]*(\n|$)").match(body, after)
    if m:
        keep = body[: m.end()]
        if not m.group(1):
            keep += "\n"
    else:  # marker without its heading: put the heading back
        keep = body[:after] + "\n## New comment\n"
    _write_raw(path, head, keep + ("\n" + text + "\n" if text else "\n"))


def append_comment(path: Path, author: str, when: str, body: str) -> None:
    """File a comment under `## Comments` in render_issue's format; keep every other byte."""
    head, text = _split_raw(path)
    block = f"### @{author} · {when[:16].replace('T', ' ')}\n\n{body}\n"
    i_new = text.find(MARK_NEW)
    stop = i_new if i_new >= 0 else len(text)
    i_com = text.find(MARK_COMMENTS)
    if 0 <= i_com < stop:
        section = re.sub(r"\r?\n_none_[ \t]*\r?\n", "", text[i_com:stop], count=1)
        text = text[:i_com] + section + text[stop:]
        stop = i_com + len(section)
    else:
        block = f"{MARK_COMMENTS}\n## Comments\n\n{block}"
    if i_new >= 0:
        # same bytes as inserting "\n" + block before "\n" + MARK_NEW, without splitting a "\r\n"
        lead = "" if stop > 0 and text[stop - 1] == "\n" else "\n"
        text = text[:stop] + lead + block + "\n" + text[stop:]
    else:
        lead = "" if not text or text.endswith("\n") else "\n"
        text = text + lead + "\n" + block
    _write_raw(path, head, text)

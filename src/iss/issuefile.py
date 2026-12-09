from __future__ import annotations

import json
import re
from dataclasses import dataclass
from pathlib import Path

import yaml

from iss.config import Repo, Root, Workspace
from iss.util import fmt_dur, norm_due, norm_tags, norm_text, parse_dur

MARK_COMMENTS = "<!-- iss:comments (read-only, refreshed on sync) -->"


MARK_NEW = "<!-- iss:new-comment (write below this heading; posted on next sync) -->"


FIELDS = ["title", "description", "column", "closed", "tags", "priority", "due", "estimate"]


SCALARS = ["title", "column", "closed", "priority", "due", "estimate"]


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


def update_frontmatter(path: Path, updates: dict):
    text = path.read_text(encoding="utf-8")
    fm, body = split_file(text)
    fm.update(updates)
    head = yaml.safe_dump(fm, sort_keys=False, allow_unicode=True, default_flow_style=None, width=1000)
    path.write_text(f"---\n{head}---\n{body}", encoding="utf-8")

from __future__ import annotations

import re
import shutil
import subprocess
import tempfile
from collections.abc import Mapping
from pathlib import Path
from typing import Any, cast

from iss.config import Workspace
from iss.issuefile import FIELDS, SCALARS, IssueRecord, RemoteRecord
from iss.util import fmt_dur, norm_text


def changed_fields(a: Mapping[str, Any], b: Mapping[str, Any] | None) -> list[str]:
    b = b or {}
    return [f for f in FIELDS if a.get(f) != b.get(f)]


def has_markers(text: str) -> bool:
    return bool(re.search(r"^(<{7}|>{7})( |$)", text, re.M))


_OPEN, _BASE, _SEP, _CLOSE = (re.compile(rf"^{re.escape(c * 7)}( |$)") for c in "<|=>")


def split_markers(text: str) -> tuple[str, str] | None:
    """(local side, remote side) of a text with `<<<<<<<` / `=======` / `>>>>>>>` blocks; a
    `|||||||` base part is dropped and text outside blocks goes to both (there a `=======` line
    is text, e.g. a heading underline). None when there are no markers or they don't balance."""
    mine: list[str] = []
    theirs: list[str] = []
    state = "out"  # out, mine, base, theirs
    seen = False
    for line in text.split("\n"):
        if _OPEN.match(line):
            if state != "out":
                return None
            state, seen = "mine", True
        elif _BASE.match(line) and state in ("mine", "base"):
            state = "base"
        elif _SEP.match(line) and state in ("mine", "base"):
            state = "theirs"
        elif _CLOSE.match(line):
            if state != "theirs":
                return None
            state = "out"
        elif state == "out":
            mine.append(line)
            theirs.append(line)
        elif state == "mine":
            mine.append(line)
        elif state == "theirs":
            theirs.append(line)
    if not seen or state != "out":
        return None
    return "\n".join(mine), "\n".join(theirs)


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


def merge(b: Mapping[str, Any], l: Mapping[str, Any], r: Mapping[str, Any]) -> tuple[IssueRecord, dict[str, str]]:
    """Three-way merge of base, local and remote records -> (merged, {field: conflict note})."""
    out: dict[str, Any] = {}
    conflicts: dict[str, str] = {}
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
    return cast(IssueRecord, out), conflicts


def push_payload(merged: IssueRecord, remote: RemoteRecord, ws: Workspace) -> tuple[dict[str, str], bool]:
    """GitLab update payload that turns `remote` into `merged`, and whether the estimate changed."""
    data: dict[str, str] = {}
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


def describe_payload(data: dict[str, str], est: bool, merged: IssueRecord) -> str:
    parts = [f"{k}={'…' if k == 'description' else v}" for k, v in data.items()]
    if est:
        parts.append(f"estimate={fmt_dur(merged['estimate']) or 'none'}")
    return ", ".join(parts)

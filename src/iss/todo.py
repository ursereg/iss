"""TODO.md structure and line transforms.

Pure functions on the file's text or its list of lines: nothing here reads or writes files.
Every transform returns a new list and changes only the lines it is about.
"""

from __future__ import annotations

import re
from dataclasses import dataclass
from typing import Literal

from iss.lists import META_RE, parse_line

TODO_HEAD_RE = re.compile(r"^##\s+(.+?)\s*$")

TASK_RE = re.compile(r"^(\s*)- \[(.)\] (.*)$")

Kind = Literal["heading", "issue", "task", "other"]


@dataclass
class TodoLine:
    index: int
    kind: Kind
    text: str
    heading: str | None  # the section it is in; for a heading line, its own name
    parsed: dict | None
    key: str | None = None
    address: str | None = None


def parse_task(line: str) -> dict | None:
    """A plain task line (`- [ ] text`) that is not an issue line, with parse_line's rules
    for `~~` and the trailing meta (tags, priority, due, estimate)."""
    if parse_line(line) is not None:
        return None
    m = TASK_RE.match(line)
    if not m:
        return None
    rest = m.group(3).rstrip()
    struck: bool | None = False
    if rest.startswith("~~"):
        rest = rest[2:]
        struck = None
        if rest.endswith("~~"):
            struck, rest = True, rest[:-2]
        elif "~~" in rest:
            i = rest.rindex("~~")
            rest = rest[:i] + rest[i + 2 :]
    words = rest.split()
    meta: list[str] = []
    while words and META_RE.match(words[-1]):
        meta.insert(0, words.pop())
    out: dict = {
        "indent": m.group(1),
        "mark": m.group(2),
        "title": " ".join(words),
        "struck": struck,
        "tags": [],
        "priority": 0,
        "due": None,
        "est": None,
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


def render_task(t: dict) -> str:
    strike = "~~" if t.get("struck") else ""
    parts = [t["title"]] if t["title"] else []
    parts += ["#" + tag for tag in t.get("tags") or []]
    if t.get("priority"):
        parts.append("!" * t["priority"])
    if t.get("due"):
        parts.append(f"[{t['due']}]")
    if t.get("est"):
        parts.append(f"est:{t['est']}")
    return f"{t.get('indent', '')}- [{t.get('mark', ' ')}] {strike}{' '.join(parts)}{strike}"


def _heading_name(line: str) -> str | None:
    m = TODO_HEAD_RE.match(line)
    return m.group(1) if m else None


def _classify(line: str) -> tuple[Kind, dict | None]:
    if _heading_name(line) is not None:
        return "heading", None
    p = parse_line(line)
    if p is not None:
        return "issue", p
    p = parse_task(line)
    if p is not None:
        return "task", p
    return "other", None


def parse_todo(text: str) -> list[TodoLine]:
    out: list[TodoLine] = []
    heading: str | None = None
    for i, line in enumerate(text.splitlines()):
        kind, parsed = _classify(line)
        if kind == "heading":
            heading = _heading_name(line)
        out.append(TodoLine(i, kind, line, heading, parsed))
    return out


def _find_heading(lines: list[str], name: str) -> int:
    found = [i for i, line in enumerate(lines) if _heading_name(line) == name]
    if not found:
        raise ValueError(f"no heading “{name}” in TODO.md")
    if len(found) > 1:
        raise ValueError(f"several headings named “{name}” in TODO.md; rename one first")
    return found[0]


def _section_end(lines: list[str], start: int) -> int:
    """Index where a new line goes at the end of the section starting at `start` (a heading
    index, or -1 for the whole file): before the next heading and the blank lines before it."""
    i = start + 1
    if start >= 0:
        while i < len(lines) and _heading_name(lines[i]) is None:
            i += 1
    else:
        i = len(lines)
    while i > start + 1 and not lines[i - 1].strip():
        i -= 1
    return i


def _check_line(lines: list[str], i: int) -> None:
    if not isinstance(i, int) or isinstance(i, bool) or not 0 <= i < len(lines):
        raise ValueError(f"no line {i} in TODO.md (it has {len(lines)})")
    kind, _ = _classify(lines[i])
    if kind not in ("issue", "task"):
        raise ValueError(f"line {i} of TODO.md is not an issue or task line")


def _check_name(name: str) -> None:
    if not isinstance(name, str) or "\n" in name or "\r" in name or _heading_name(f"## {name}") != name:
        raise ValueError(f"“{name}” can't be a heading name (one line, not empty, no spaces around it)")


def insert_line(lines: list[str], heading: str | None, new: str) -> list[str]:
    """`new` at the end of the `heading` section, before its trailing blank lines;
    `heading=None` → the end of the file (before its trailing blank lines)."""
    start = -1 if heading is None else _find_heading(lines, heading)
    at = _section_end(lines, start)
    return [*lines[:at], new, *lines[at:]]


def move_line(lines: list[str], i: int, *, before: int | None = None, heading: str | None = None) -> list[str]:
    """Move line `i` (an issue or task line) to before line `before` (`len(lines)` = end of
    file) or to the end of section `heading`. Only that line moves."""
    if (before is None) == (heading is None):
        raise ValueError("move a TODO line with exactly one of: before a line, or to a heading")
    _check_line(lines, i)
    line = lines[i]
    rest = [*lines[:i], *lines[i + 1 :]]
    if heading is not None:
        return insert_line(rest, heading, line)
    assert before is not None
    if not isinstance(before, int) or isinstance(before, bool) or not 0 <= before <= len(lines):
        raise ValueError(f"no line {before} in TODO.md to move before (it has {len(lines)})")
    at = before - 1 if before > i else before
    return [*rest[:at], line, *rest[at:]]


def remove_line(lines: list[str], i: int) -> list[str]:
    _check_line(lines, i)
    return [*lines[:i], *lines[i + 1 :]]


def add_heading(lines: list[str], name: str, before: str | None = None) -> list[str]:
    """`## name` at the end of the file after one blank line, or right before heading
    `before` with a blank line after it."""
    _check_name(name)
    if any(_heading_name(line) == name for line in lines):
        raise ValueError(f"there is already a heading “{name}” in TODO.md")
    if before is not None:
        at = _find_heading(lines, before)
        return [*lines[:at], f"## {name}", "", *lines[at:]]
    if lines and lines[-1].strip():
        return [*lines, "", f"## {name}"]
    return [*lines, f"## {name}"]


def rename_heading(lines: list[str], name: str, new: str) -> list[str]:
    at = _find_heading(lines, name)
    _check_name(new)
    if new != name and any(_heading_name(line) == new for line in lines):
        raise ValueError(f"there is already a heading “{new}” in TODO.md")
    return [*lines[:at], f"## {new}", *lines[at + 1 :]]


def remove_heading(lines: list[str], name: str) -> list[str]:
    """Remove the heading line and one blank line right after it; its lines join the section above."""
    at = _find_heading(lines, name)
    end = at + 1
    if end < len(lines) and not lines[end].strip():
        end += 1
    return [*lines[:at], *lines[end:]]

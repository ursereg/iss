"""TODO.md structure, line transforms and the TODO operations (design 1.3, 2.5).

The transforms are pure functions on the file's list of lines: each returns a new list and
changes only the lines it is about. The operations below them read and write TODO.md in a
`session` and return the new structure.
"""

from __future__ import annotations

import re
from collections.abc import Callable
from dataclasses import dataclass
from pathlib import Path
from typing import Literal

from iss import oplog
from iss.address import repo_address
from iss.config import Root
from iss.errors import Refused, UserError
from iss.issuefile import IssueMeta, IssueRecord, render_issue, revision
from iss.lists import META_RE, Item, all_items, item_at, label_names, parse_line, render_line, resolve_link, tag_label
from iss.oplog import Target
from iss.report import Report
from iss.session import Origin, Session, next_local_iid, session, utc_now
from iss.util import norm_due, parse_dur, slug

revision_of = revision  # the operations have a parameter named revision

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


# --------------------------------------------------------------------------- operations


@dataclass
class TodoStructure:
    lines: list[TodoLine]
    revision: str  # of TODO.md; "" if it doesn't exist


@dataclass
class TodoResult:
    """An `ops.OpResult` (same fields) plus the new structure. Not a subclass: `ops` imports
    this module, so this one can't import `ops` at load time."""

    report: Report
    entry_id: str | None = None
    structure: TodoStructure | None = None


def _todo_path(root: Root) -> Path:
    return root.dir / "TODO.md"


def _revision(root: Root) -> str:
    path = _todo_path(root)
    return revision(path) if path.exists() else ""


def _structure(root: Root) -> TodoStructure:
    path = _todo_path(root)
    if not path.exists():
        return TodoStructure([], "")
    text = path.read_text(encoding="utf-8")
    lines = parse_todo(text)
    items = all_items(root)
    for tl in lines:
        if tl.kind == "issue" and tl.parsed is not None:
            key, _ = resolve_link(root, root.dir, tl.parsed["link"], items)
            if key is not None:
                tl.key, tl.address = key, root.address_of(items[key])
    return TodoStructure(lines, _revision(root))


def todo_read(root_dir: Path) -> TodoStructure:
    """TODO.md as it is in the file, issue lines with their key and address. No lock, no write."""
    return _structure(Root(root_dir))


def _check_revision(rev: str | None) -> Callable[[Root], None]:
    def check(root: Root) -> None:
        if rev is not None and _revision(root) != rev:
            raise Refused(f"TODO.md changed since revision {rev}; reload it")

    return check


def _read_lines(root: Root) -> tuple[list[str], bool]:
    text = _todo_path(root).read_text(encoding="utf-8")
    return text.splitlines(), text.endswith("\n") or not text


def _write_lines(root: Root, lines: list[str], newline: bool) -> None:
    _todo_path(root).write_text("\n".join(lines) + ("\n" if newline and lines else ""), encoding="utf-8")


def _line_address(root: Root, lines: list[str], i: int) -> list[str]:
    """[address] of line `i` if it is an issue line that resolves, else []."""
    if not 0 <= i < len(lines):
        return []
    p = parse_line(lines[i])
    if p is None:
        return []
    items = all_items(root)
    key, _ = resolve_link(root, root.dir, p["link"], items)
    return [root.address_of(items[key])] if key is not None else []


Change = Callable[[Session, list[str]], tuple[list[str], list[str], str]]


def _todo_op(
    root_dir: Path, what: str, change: Change, revision: str | None, origin: Origin, wait: float | None
) -> TodoResult:
    """Run `change(session, lines) -> (new lines, addresses, report text)` on TODO.md in a
    session; a transform's `ValueError` is refused. Logged as kind `todo` when the file changes."""
    with session(
        root_dir, origin, f"todo {what}", wait=wait, track_todo=True, before_external=_check_revision(revision)
    ) as s:
        lines, newline = _read_lines(s.root)
        try:
            new, addresses, msg = change(s, lines)
        except ValueError as e:
            raise Refused(str(e)) from None
        if new != lines:
            _write_lines(s.root, new, newline)
            s.rep.add("TODO.md", msg, address=addresses[0] if len(addresses) == 1 else None)
            s.entry = oplog.new_entry(origin, "todo", addresses=addresses)
    return TodoResult(s.rep, s.entry.id if s.entry is not None else None, _structure(s.root))


def _resolve_item(root: Root, address: str) -> Item:
    r = root.resolve(address)
    if r.key is None:
        found = f" ({', '.join(r.candidates)})" if r.candidates else ""
        raise Refused(f"{address}: {r.problem or 'no such issue'}{found}", candidates=r.candidates)
    it = item_at(root, root.dir / r.key)
    if it is None:
        raise Refused(f"{address}: can't read {r.key}")
    return it


def todo_add(
    root_dir: Path,
    address: str,
    heading: str | None = None,
    *,
    revision: str | None = None,
    origin: Origin = "cli",
    wait: float | None = None,
) -> TodoResult:
    """The issue's line at the end of section `heading` (None: the end of the file)."""

    def change(s: Session, lines: list[str]) -> tuple[list[str], list[str], str]:
        root = s.root
        it = _resolve_item(root, address)
        items = all_items(root)
        for ln in lines:
            p = parse_line(ln)
            if p is not None and resolve_link(root, root.dir, p["link"], items)[0] == it.key:
                raise Refused(f"{address} is already in TODO.md")
        addr = root.address_of(it)
        where = f" under {heading}" if heading is not None else ""
        return insert_line(lines, heading, render_line(it, root.dir)), [addr], f"added {addr}{where}"

    return _todo_op(root_dir, "add", change, revision, origin, wait)


def todo_move(
    root_dir: Path,
    line: int,
    *,
    before: int | None = None,
    heading: str | None = None,
    revision: str | None = None,
    origin: Origin = "cli",
    wait: float | None = None,
) -> TodoResult:
    """Move one issue or task line before line `before` or to the end of section `heading`."""

    def change(s: Session, lines: list[str]) -> tuple[list[str], list[str], str]:
        new = move_line(lines, line, before=before, heading=heading)
        return new, _line_address(s.root, lines, line), f"moved line {line}"

    return _todo_op(root_dir, "move", change, revision, origin, wait)


def todo_remove(
    root_dir: Path, line: int, *, revision: str | None = None, origin: Origin = "cli", wait: float | None = None
) -> TodoResult:
    """Remove one issue or task line; an issue's file is untouched."""

    def change(s: Session, lines: list[str]) -> tuple[list[str], list[str], str]:
        new = remove_line(lines, line)
        return new, _line_address(s.root, lines, line), f"removed line {line}"

    return _todo_op(root_dir, "remove", change, revision, origin, wait)


def todo_add_heading(
    root_dir: Path,
    name: str,
    *,
    before: str | None = None,
    revision: str | None = None,
    origin: Origin = "cli",
    wait: float | None = None,
) -> TodoResult:
    def change(s: Session, lines: list[str]) -> tuple[list[str], list[str], str]:
        return add_heading(lines, name, before), [], f"added heading {name}"

    return _todo_op(root_dir, "add heading", change, revision, origin, wait)


def todo_rename_heading(
    root_dir: Path,
    name: str,
    new: str,
    *,
    revision: str | None = None,
    origin: Origin = "cli",
    wait: float | None = None,
) -> TodoResult:
    def change(s: Session, lines: list[str]) -> tuple[list[str], list[str], str]:
        return rename_heading(lines, name, new), [], f"renamed heading {name} to {new}"

    return _todo_op(root_dir, "rename heading", change, revision, origin, wait)


def todo_remove_heading(
    root_dir: Path, name: str, *, revision: str | None = None, origin: Origin = "cli", wait: float | None = None
) -> TodoResult:
    """Remove a heading; its lines join the section above."""

    def change(s: Session, lines: list[str]) -> tuple[list[str], list[str], str]:
        return remove_heading(lines, name), [], f"removed heading {name}"

    return _todo_op(root_dir, "remove heading", change, revision, origin, wait)


def _one_line(v: str, what: str) -> str:
    if not isinstance(v, str) or "\n" in v or "\r" in v:
        raise ValueError(f"{what} must be one line")
    return v.strip()


def todo_add_task(
    root_dir: Path,
    text: str,
    heading: str | None = None,
    *,
    revision: str | None = None,
    origin: Origin = "cli",
    wait: float | None = None,
) -> TodoResult:
    """A plain task `- [ ] {text}` (task syntax, normalised) at the end of section `heading`."""

    def change(s: Session, lines: list[str]) -> tuple[list[str], list[str], str]:
        t = parse_task(f"- [ ] {_one_line(text, 'a task')}")
        if t is None:
            raise ValueError("that is an issue line, not a plain task")
        if not t["title"]:
            raise ValueError("a task needs a title")
        new = render_task(t)
        return insert_line(lines, heading, new), [], f"added task {t['title']}"

    return _todo_op(root_dir, "add task", change, revision, origin, wait)


def _plain_task(lines: list[str], line: int) -> dict:
    t = parse_task(lines[line]) if isinstance(line, int) and 0 <= line < len(lines) else None
    if t is None:
        raise Refused(f"line {line} is not a plain task")
    return t


def change_task(
    t: dict,
    *,
    mark: str | None = None,
    title: str | None = None,
    struck: bool | None = None,
    tags: list[str] | None = None,
    priority: int | None = None,
    due: str | None = None,
    est: str | None = None,
) -> str:
    """Change the parts of a parsed plain task (`parse_task`) in place and return its new line;
    `None` leaves a part as it is (`due=""`/`est=""` clear it). `ValueError` for a bad value."""
    if mark is not None:
        if not isinstance(mark, str) or len(mark) != 1 or mark in "[]\n\r":
            raise ValueError(f"a mark is one character, not {mark!r}")
        t["mark"] = mark
    if title is not None:
        t["title"] = " ".join(_one_line(title, "a title").split())
        if not t["title"]:
            raise ValueError("a task needs a title")
    if struck is not None:
        t["struck"] = bool(struck)
    if tags is not None:
        t["tags"] = [str(x).strip().lstrip("#") for x in tags if str(x).strip().lstrip("#")]
        bad = [x for x in t["tags"] if not META_RE.match("#" + x)]
        if bad:
            raise ValueError(f"bad tag {bad[0]!r} (one word, no #)")
    if priority is not None:
        if isinstance(priority, bool) or not isinstance(priority, int) or not 0 <= priority <= 3:
            raise ValueError(f"priority must be 0 to 3, not {priority!r}")
        t["priority"] = priority
    if due is not None:
        t["due"] = norm_due(due)
    if est is not None:
        e = str(est).strip().replace(" ", "")
        if e:
            parse_dur(e)
        t["est"] = e or None
    new = render_task(t)
    back = parse_task(new)
    if back is None or back["title"] != t["title"]:
        raise ValueError(f"title {t['title']!r} would not read back as it is; keep tags and dates out of it")
    return new


def todo_edit_task(
    root_dir: Path,
    line: int,
    *,
    mark: str | None = None,
    title: str | None = None,
    struck: bool | None = None,
    tags: list[str] | None = None,
    priority: int | None = None,
    due: str | None = None,
    est: str | None = None,
    revision: str | None = None,
    origin: Origin = "cli",
    wait: float | None = None,
) -> TodoResult:
    """Change a plain task line's parts; `None` leaves a part as it is (`due=""`/`est=""` clear
    it). An issue line is refused: edit the issue."""

    def change(s: Session, lines: list[str]) -> tuple[list[str], list[str], str]:
        if 0 <= line < len(lines) and parse_line(lines[line]) is not None:
            raise Refused(f"line {line} is an issue: edit the issue")
        t = _plain_task(lines, line)
        new = change_task(t, mark=mark, title=title, struck=struck, tags=tags, priority=priority, due=due, est=est)
        return [*lines[:line], new, *lines[line + 1 :]], [], f"edited task on line {line}"

    return _todo_op(root_dir, "edit task", change, revision, origin, wait)


def todo_task_to_issue(
    root_dir: Path,
    line: int,
    repo: str,
    *,
    revision: str | None = None,
    origin: Origin = "cli",
    wait: float | None = None,
) -> TodoResult:
    """Turn a plain task line into an issue of the local repo `repo` (as `ops.find_repo` takes
    it); the line is replaced in place by the issue's line, same index and indent."""
    from iss.ops import find_repo  # ops imports this module

    where = repo

    def find(root: Root):
        try:
            r = find_repo(root, where)
        except UserError as e:
            raise Refused(str(e)) from None
        if not r.local:
            raise Refused(f"{where} is not a local repo")
        return r

    def check(root: Root) -> None:  # before anything is applied: a refusal writes nothing
        _check_revision(revision)(root)
        find(root)
        path = _todo_path(root)
        _plain_task(_read_lines(root)[0] if path.exists() else [], line)

    with session(root_dir, origin, "todo task to issue", wait=wait, track_todo=True, before_external=check) as s:
        root = s.root
        r = find(root)
        lines, newline = _read_lines(root)
        t = _plain_task(lines, line)
        ws = r.ws
        if not t["title"]:
            raise Refused(f"line {line} has no title")
        known = label_names(root)
        column = ws.columns.for_mark(t["mark"], ws.marks) or ws.columns.default
        tags = []
        for tag in t["tags"]:
            if tag in ws.columns.label:  # `#doing` names the column, as in `iss new`
                column = tag
                continue
            lab, problem = tag_label(ws, tag, known)
            if problem:
                raise Refused(problem)
            tags.append(lab)
        try:
            rec = IssueRecord(
                title=t["title"],
                description="",
                column=column,
                closed=t["struck"] is True,
                tags=sorted(set(tags)),
                priority=t["priority"],
                due=norm_due(t["due"]),
                estimate=parse_dur(t["est"]),
            )
        except ValueError as e:
            raise Refused(str(e)) from None
        iid = next_local_iid(root, r)
        meta: IssueMeta = {"iid": iid, "author": root.remotes[r.remote].comment_author(), "updated": utc_now()}
        path = r.dir / f"{iid}-{slug(rec['title'])}.md"
        path.parent.mkdir(parents=True, exist_ok=True)
        path.write_text(render_issue(rec, meta, r, []), encoding="utf-8")
        it = item_at(root, path)
        assert it is not None  # just written
        lines[line] = render_line(it, root.dir, t["indent"])
        _write_lines(root, lines, newline)
        address = repo_address(root, r, iid)
        s.rep.add(r.key, f"created {root.key(path)} ({address}) from TODO.md line {line}", address=address)
        target = Target(address=address, key=root.key(path), repo=r.key, revision=revision_of(path))
        s.entry = oplog.new_entry(origin, "new", targets=[target])
    return TodoResult(s.rep, s.entry.id if s.entry is not None else None, _structure(root))

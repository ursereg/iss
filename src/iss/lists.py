from __future__ import annotations

import datetime as dt
import json
import re
from dataclasses import dataclass
from pathlib import Path
from typing import Any

from iss.address import repo_address
from iss.config import Repo, Root, Workspace
from iss.issuefile import Local, load_locals, read_local, update_frontmatter
from iss.merge import has_markers
from iss.report import Report
from iss.state import LineAttrs
from iss.util import fmt_dur, parse_dur, rel, tagify, write_if_changed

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


def in_conflict(repo: Repo, L: Local) -> bool:
    """A conflict to resolve: the `conflict:` key or conflict markers in the description. Never
    for a local repo's issue (design 1.1: nothing is merged, so markers are just text)."""
    if repo.local or L.rec is None:
        return False
    return bool(L.conflict) or has_markers(L.rec["description"])


def collect(root: Root, ws: Workspace) -> dict[str, Item]:
    items = {}
    for repo in ws.repos:
        by_iid, new, _ = load_locals(repo)
        for L in [*by_iid.values(), *new]:
            k = root.key(L.path)
            items[k] = Item(k, L.path, repo, L.rec, L.meta, in_conflict(repo, L))
    return items


def repo_of(root: Root, path: Path) -> Repo | None:
    """The repo whose folder holds the file at `path`."""
    folder = path.resolve().parent
    return next((r for ws in root.workspaces.values() for r in ws.repos if r.dir.resolve() == folder), None)


def item_at(root: Root, path: Path) -> Item | None:
    """The issue in the file at `path`, or None (not in a repo folder, missing or unreadable)."""
    repo = repo_of(root, path)
    if repo is None or not path.is_file():
        return None
    L = read_local(path, repo.ws)
    if L.rec is None:
        return None
    return Item(root.key(path), path, repo, dict(L.rec), dict(L.meta), in_conflict(repo, L))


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


def line_attrs(it: Item) -> LineAttrs:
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


def label_names(root: Root, items: dict | None = None) -> dict[str, str]:
    """`#front_end` → `front end`: labels seen at the last sync, column and priority labels, then tags in use."""
    known = {tagify(n): n for names in root.state.labels.values() for n in names}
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
    root.state.bubbles = [k for k in root.state.bubbles if k not in gone]


def ingest(
    root: Root, rep: Report, write=True, applied: dict[str, dict[str, tuple[Any, Any]]] | None = None
) -> set[str]:
    """Apply edits made to issue lines in every workspace's BOARD.md and the root TODO.md back
    to the issue files. Always covers all workspaces, whatever a command was asked to sync:
    a list line that isn't read here would be overwritten by the next refresh.
    write=False (dry run): keep them in ws.pending, which read_local applies in memory.
    Returns the keys of issues held back (copies edited differently); empty for now.
    applied: filled with {key: {field: (value in the file before, new value)}} for every
    proposal written (estimate in seconds)."""
    rendered = root.state.rendered
    items = all_items(root)
    clear_bubbles(root, items)
    known = label_names(root, items)
    for w in root.workspaces.values():
        if (w.dir / "TODO.md").exists():
            rep.add(f"{w.name}/TODO.md", f"{w.name}/TODO.md is no longer used; move its lines to TODO.md", "warning")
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
                    rep.add(where, f"{p['link']}: {problem}", "warning")
                    continue
            prev, it = rendered.get(key), items.get(key)
            if not prev or not it or "column" not in prev:  # "column": skip state from before phase 1
                continue
            ws, name = it.repo.ws, root.key(it.path)
            addr = root.address_of(it)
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
                    rep.add(
                        where, f"{name}: this workspace has no column for [{p['mark']}]; left as is", "refused", addr
                    )
                elif col != prev["column"]:
                    up["column"] = col
            if p["struck"] is None:
                rep.add(where, f"{name}: ~~ doesn't wrap the whole line; open/closed left as is", "warning", addr)
            elif p["struck"] != prev["closed"]:
                up["closed"] = p["struck"]
            tags = set()
            for t in p["tags"]:
                if t in ws.columns.label:
                    continue
                lab, problem = tag_label(ws, t, known)
                if problem:
                    rep.add(where, f"{name}: {problem}", "warning", addr)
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
                "refused",
                root.address_of(it),
            )
            continue
        if write:
            update_frontmatter(it.path, up)
            if applied is not None:
                applied[key] = {f: (it.rec[f], parse_dur(v) if f == "estimate" else v) for f, v in up.items()}
        else:
            it.repo.ws.pending.setdefault(it.path.resolve(), {}).update(up)
        rep.add(where, f"{key}: {', '.join(up)} edited on the list", address=root.address_of(it))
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
    rendered = root.state.rendered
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
    rendered = root.state.rendered
    prefix = root.key(ws.dir) + "/"
    for k in [k for k in rendered if k.startswith(prefix) and k not in held]:
        del rendered[k]
    for k, it in items.items():
        if k not in held:  # held: keep the old state so the disagreement is found again next time
            rendered[k] = line_attrs(it)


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
                if k in root.state.bubbles:
                    ln += " " + BUBBLE
        lines.append(ln)
    write_if_changed(todo, "\n".join(lines) + "\n")


def warn_unknown_tags(root: Root, rep: Report, wss: list) -> list[tuple[str, str]]:
    """Offline: tags in issue files that weren't labels of their project at the last sync.
    Returns them as (address, tag). Not for local repos: their tags are free."""
    found: list[tuple[str, str]] = []
    for ws in wss:
        for repo in ws.repos:
            cached = root.state.labels.get(repo.key)
            if cached is None or repo.local:
                continue
            by_iid, new, _ = load_locals(repo)
            for L in [*by_iid.values(), *new]:
                iid = L.meta.get("iid")
                ident = int(iid) if iid not in (None, "") else "new-" + L.path.stem.removeprefix("new-")
                for t in L.rec["tags"]:
                    if t not in cached:
                        addr = repo_address(root, repo, ident)
                        found.append((addr, t))
                        rep.add(
                            repo.key,
                            f"{root.key(L.path)}: #{tagify(t)} isn't a label in {repo.path} yet (as of the last sync)",
                            "warning",
                            addr,
                        )
    return found


def refresh_lists(root: Root, renames: dict | None = None, held: frozenset = frozenset()):
    for ws in root.workspaces.values():
        regen(root, ws, renames, held)
    regen_todo(root, renames, held)

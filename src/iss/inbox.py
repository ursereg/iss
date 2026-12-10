from __future__ import annotations

import re
from dataclasses import dataclass

from iss.config import Repo, Root
from iss.issuefile import Local, Note, RemoteRecord
from iss.lists import BUBBLE, LINE_RE, TODO_HEADER, all_items, render_line, todo_keys
from iss.report import Report
from iss.state import SeenIssue
from iss.util import write_if_changed


class Triggers:
    """Inbox triggers for one repo. What the inbox has seen of each issue (newest comment id,
    assignees, mention in the description) is kept in state.inbox_seen[repo key][iid] and
    recorded as soon as the issue is checked, so each trigger fires once, even if the issue's
    sync then fails. While a repo floods (first run: never checked, or username/watch changed),
    issues not seen yet fire on their current state; a flood that breaks off resumes next time."""

    def __init__(
        self, repo: Repo, me: str | None, flooding: bool, seen: dict[str, SeenIssue], events: list[InboxEvent]
    ):
        self.repo, self.me, self.flooding, self.seen, self.events = repo, me, flooding, seen, events

    def mentions(self, text) -> bool:
        return bool(self.me) and re.search(rf"(?<![\w@])@{re.escape(self.me)}(?![\w-])", text or "") is not None

    def check(self, R: RemoteRecord, L: Local | None, notes: list[Note]):
        me, why = self.me, []
        iid = R["meta"]["iid"]
        assert iid is not None  # always set on records from GitLab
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
            last = S.note if S else -1
            new = [n for n in others if S is not None and (n.get("id") or 0) > last]
            if is_open:
                if S is None and L is None and self.repo.watch and R["meta"].get("author") != me:
                    why.append("new issue")
                if assigned and (S is None or me not in S.assignees):
                    why.append("assigned to you")
                if (desc_mention and not (S and S.mention)) or any(self.mentions(n["body"]) for n in new):
                    why.append("mentioned you")
            if new:
                why.append("new comment")
        self.seen[str(iid)] = SeenIssue(
            note=max([n.get("id") or 0 for n in notes], default=0), assignees=assignees, mention=desc_mention
        )
        for w in why:
            self.events.append(InboxEvent(self.repo.remote, self.repo.path, iid, w, first))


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
            if k not in root.state.bubbles:
                rep.add(
                    "TODO.md", f"{'would flag' if dry else BUBBLE} {ref} ({reasons})", address=root.address_of(items[k])
                )
                if not dry:
                    root.state.bubbles.append(k)
            continue
        if all(e.reason in BUBBLE_ONLY for e in evs):
            continue
        reasons = ", ".join(dict.fromkeys(e.reason for e in evs if e.reason not in BUBBLE_ONLY))
        heading = IMPORT_HEADING if all(e.first for e in evs) else INBOX_HEADING
        rep.add("TODO.md", f"{'would add' if dry else '+'} {ref} ({reasons})", address=root.address_of(items[k]))
        add[heading].append(line)
        listed.add(k)
    if dry:
        return
    for heading, new in add.items():
        if new:
            lines = insert_under(lines, heading, new)
    write_if_changed(todo, "\n".join(lines) + "\n")

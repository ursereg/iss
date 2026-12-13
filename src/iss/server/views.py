"""Stage 1 data (`Item`, `Root`, `TodoStructure`, `OpEntry`, `Report`) turned into the API's
response models (`iss.server.models`)."""

from __future__ import annotations

import datetime as dt
import re
from dataclasses import dataclass
from pathlib import Path
from typing import Any

import yaml

from iss import checklist, ops
from iss.address import short_ref
from iss.config import CONFIG, Repo, Root
from iss.errors import UserError
from iss.issuefile import load_base_one, read_comments, read_local, revision
from iss.lists import Item
from iss.oplog import OpEntry
from iss.report import Report
from iss.server.models import (
    ColumnView,
    Comment,
    ConfigFile,
    ConfigView,
    IssueFull,
    IssueSummary,
    LabelColorView,
    LogEntryView,
    ProjectView,
    RemoteView,
    ReportEntry,
    RepoView,
    TodoLineView,
    TodoView,
    WorkspaceView,
)
from iss.todo import TodoStructure
from iss.util import fmt_dur, rel

# --------------------------------------------------------------------------- issues


@dataclass
class ItemFacts:
    """What a summary needs beyond the parsed `Item`: read from the file and the base snapshot."""

    revision: str
    comment_count: int
    comment_waiting: bool
    unpushed: list[str]


def item_facts(root: Root, it: Item) -> ItemFacts:
    return ItemFacts(
        revision=revision(it.path),
        comment_count=len(read_comments(it.path)),
        comment_waiting=read_local(it.path, it.repo.ws).new_comment != "",
        unpushed=ops.unpushed_fields(root, it),
    )


def _iid(it: Item) -> int | None:
    iid = it.meta.get("iid")
    return None if iid in (None, "") else int(iid)


def _recent(it: Item) -> bool:
    """BOARD.md's rule: open, or closed and updated within the workspace's closed_days."""
    if not it.rec["closed"]:
        return True
    cutoff = (dt.datetime.now(dt.UTC) - dt.timedelta(days=it.repo.ws.closed_days)).isoformat()
    u = it.meta.get("updated")
    return not u or str(u) >= cutoff


def _str(v: object) -> str | None:
    return None if v in (None, "") else str(v)


def issue_summary(
    root: Root,
    it: Item,
    facts: ItemFacts,
    *,
    todo_heading: str | None,
    on_todo: bool,
    bubble: bool,
    unknown_tags: list[str],
) -> IssueSummary:
    r, repo = it.rec, it.repo
    iid = _iid(it)
    return IssueSummary(
        address=root.address_of(it),
        key=it.key,
        short_ref=short_ref(root, it),
        workspace=repo.ws.name,
        project=repo.project,
        repo=repo.key,
        remote=repo.remote,
        local=repo.local,
        iid=iid,
        new_issue=iid is None and not repo.local,
        title=r["title"],
        checklist=checklist.progress(r["description"]),
        column=r["column"],
        mark=repo.ws.marks.mark_of(r["column"]),
        closed=r["closed"],
        recent=_recent(it),
        tags=list(r["tags"]),
        unknown_tags=list(unknown_tags),
        assignees=[] if repo.local else [str(a) for a in it.meta.get("assignees") or []],
        priority=r["priority"],
        due=_str(r["due"]),
        estimate=int(r["estimate"] or 0),
        estimate_text=fmt_dur(r["estimate"]),
        updated=_str(it.meta.get("updated")),
        conflict=it.conflict,
        unpushed=list(facts.unpushed),
        on_todo=on_todo,
        todo_heading=todo_heading,
        comment_count=facts.comment_count,
        comment_waiting=facts.comment_waiting,
        bubble=bubble,
        url=_str(it.meta.get("url")),
        path=it.key,
        revision=facts.revision,
    )


def issue_full(root: Root, it: Item, summary: IssueSummary) -> IssueFull:
    """`summary` plus what only the file has, read now; the revision is taken from the file too."""
    rev = revision(it.path)
    L = read_local(it.path, it.repo.ws)
    if L.rec is None:
        raise UserError(L.error or f"{it.key}: can't read the issue file")
    base: dict = {}
    iid = _iid(it)
    if summary.unpushed and iid is not None and not it.repo.local:
        snap = load_base_one(root, it.repo, iid) or {}
        base = {f: snap[f] for f in summary.unpushed if f in snap}
    # The file's assignees as read now (the summary's come from the index).
    fields: dict[str, Any] = summary.model_dump() | {"revision": rev, "assignees": list(L.meta.get("assignees") or [])}
    return IssueFull(
        **fields,
        description=L.rec["description"],
        new_comment=L.new_comment,
        comments=[Comment(**c) for c in read_comments(it.path)],
        milestone=_str(L.meta.get("milestone")),
        author=_str(L.meta.get("author")),
        base=base,
        conflict_notes=L.conflict or None,
    )


# --------------------------------------------------------------------------- TODO


_PARTS = ("indent", "mark", "title", "struck", "tags", "priority", "due", "est")


def todo_view(st: TodoStructure) -> TodoView:
    lines = []
    for tl in st.lines:
        parts = {k: tl.parsed.get(k) for k in _PARTS} if tl.parsed is not None else {}
        lines.append(
            TodoLineView(
                index=tl.index, kind=tl.kind, text=tl.text, heading=tl.heading, address=tl.address, key=tl.key, **parts
            )
        )
    return TodoView(revision=st.revision, lines=lines)


# --------------------------------------------------------------------------- config


def _label_colors(root: Root, repo: Repo) -> dict[str, LabelColorView] | None:
    colors = None if repo.local else root.state.label_colors.get(repo.key)
    if colors is None:
        return None
    return {name: LabelColorView(color=c.color, text_color=c.text_color) for name, c in colors.items()}


def config_view(root: Root) -> ConfigView:
    """The structured config; no token, token_env or token_cmd anywhere."""
    workspaces = []
    for ws in root.workspaces.values():
        projects = []
        for pname in ws.projects:
            repos = [
                RepoView(
                    name=r.name,
                    key=r.key,
                    ref=r.ref,
                    remote=r.remote,
                    path=r.path,
                    local=r.local,
                    catchall=r.catchall,
                    watch=r.watch,
                    labels=root.state.labels.get(r.key),
                    label_colors=_label_colors(root, r),
                )
                for r in ws.repos
                if r.project == pname
            ]
            projects.append(ProjectView(name=pname, repos=repos))
        workspaces.append(
            WorkspaceView(
                name=ws.name,
                columns=[
                    ColumnView(name=c, label=ws.columns.label[c], mark=ws.marks.mark_of(c)) for c in ws.columns.names
                ],
                default_column=ws.columns.default,
                closed_days=ws.closed_days,
                priorities=dict(ws.prio.label),
                projects=projects,
            )
        )
    remotes = [
        RemoteView(
            name=name,
            local=rc.local,
            url=rc.url,
            readonly=rc.readonly,
            username=rc.username,
            new_labels=rc.new_labels,
            timeout=rc.timeout,
        )
        for name, rc in root.remotes.items()
    ]
    return ConfigView(
        error=None,
        workspaces=workspaces,
        marks={m: list(cols) for m, cols in root.cfg.marks.items()},
        remotes=remotes,
        ignore_synced=root.cfg.ignore_synced,
    )


def config_error_view(error: str) -> ConfigView:
    return ConfigView(error=error)


_SECRET_KEY = re.compile(r"(?:.*[_-])?token|password|secret", re.IGNORECASE)  # not token_env, token_cmd
_ANCHOR = re.compile(r"(?:[&!]\S*\s+)+")
_MENTIONS_TOKEN = re.compile(r"token", re.IGNORECASE)
REDACTED = '"***"'
UNREADABLE = "# (redacted: this file doesn't parse and this line mentions a token)"


def _indent(line: str) -> int:
    return len(line) - len(line.lstrip())


def _secret_values(node: yaml.Node, out: list[yaml.Node], seen: set[int]) -> None:
    """Every value node under a secret-looking key, anywhere below `node` (aliases visited once)."""
    if id(node) in seen:
        return
    seen.add(id(node))
    if isinstance(node, yaml.MappingNode):
        for k, v in node.value:
            if isinstance(k, yaml.ScalarNode) and _SECRET_KEY.fullmatch(str(k.value).strip()):
                out.append(v)
            else:
                _secret_values(k, out, seen)
            _secret_values(v, out, seen)
    elif isinstance(node, yaml.SequenceNode):
        for v in node.value:
            _secret_values(v, out, seen)


def _redact_unparsed(text: str) -> str:
    """For a file yaml can't read: every line mentioning `token`, with the more-indented lines
    that continue it, replaced by a comment (line numbers stay, so a parse error still points
    at the right line)."""
    lines = text.split("\n")
    i = 0
    while i < len(lines):
        if not _MENTIONS_TOKEN.search(lines[i]):
            i += 1
            continue
        indent = _indent(lines[i])
        j = i + 1
        while j < len(lines) and (not lines[j].strip() or _indent(lines[j]) > indent):
            j += 1
        while j > i + 1 and not lines[j - 1].strip():  # trailing blank lines aren't part of it
            j -= 1
        for k in range(i, j):
            lines[k] = lines[k][: _indent(lines[k])] + (UNREADABLE if lines[k].strip() else "")
        i = j
    return "\n".join(lines)


def redact_tokens(text: str) -> str:
    """The text with the value of every `token:` key (and `password:`, `secret:`, `*_token:`)
    replaced by "***", wherever and however it is written: block or flow style, quoted, on the
    next line, continued on more-indented lines, a complex key (`? token`). The values are found
    by parsing the file and replaced at the parser's node positions, so every other byte stays.
    `token_env:` and `token_cmd:` are left as they are. A file that doesn't parse: each line
    mentioning `token`, and its more-indented continuation, is replaced by a comment."""
    try:
        docs = list(yaml.compose_all(text, Loader=yaml.SafeLoader))
    except (yaml.YAMLError, ValueError):
        return _redact_unparsed(text)
    found: list[yaml.Node] = []
    seen: set[int] = set()
    for doc in docs:
        if doc is not None:
            _secret_values(doc, found, seen)
    spans: list[tuple[int, int]] = []
    for node in sorted(found, key=lambda n: n.start_mark.index):
        start, end = node.start_mark.index, node.end_mark.index
        while end > start and text[end - 1].isspace():
            end -= 1
        if end == start or (spans and start < spans[-1][1]):  # empty, or inside a value already redacted
            continue
        spans.append((start, end))
    for start, end in reversed(spans):
        m = _ANCHOR.match(text, start, end)
        anchors = " ".join(t for t in (m.group().split() if m else []) if t.startswith("&"))
        text = text[:start] + (anchors + " " if anchors else "") + REDACTED + text[end:]
    return text


def config_files(root_dir: Path) -> list[ConfigFile]:
    """iss.yaml, then each workspace.yaml followed by its project.yaml files, as text with every
    `token:` value redacted; paths relative to the root. Read without loading the config, so a
    broken config can still be shown."""
    paths = [root_dir / CONFIG] if (root_dir / CONFIG).is_file() else []
    for wsfile in sorted(root_dir.glob("*/workspace.yaml")):
        paths.append(wsfile)
        paths += sorted(wsfile.parent.glob("*/project.yaml"))
    out = []
    for p in paths:
        try:
            text = p.read_text(encoding="utf-8")
        except (OSError, UnicodeDecodeError) as e:
            text = f"# can't read this file: {e}\n"
        out.append(ConfigFile(path=rel(p, root_dir), text=redact_tokens(text)))
    return out


# --------------------------------------------------------------------------- reports and log


def report_view(rep: Report) -> list[ReportEntry]:
    return [ReportEntry(where=e.where, msg=e.msg, kind=e.kind, address=e.address) for e in rep.entries]


def log_entry_view(e: OpEntry, refusal: str | None = None, checked: bool = False) -> LogEntryView:
    """`undoable` is None unless `checked` (then: `refusal` is None)."""
    return LogEntryView(
        id=e.id,
        time=e.time,
        origin=e.origin,
        kind=e.kind,
        addresses=list(e.addresses),
        targets=[t.model_dump() for t in e.targets],
        report=list(e.report),
        undoes=e.undoes,
        undoable=(refusal is None) if checked else None,
        undo_refusal=refusal,
    )

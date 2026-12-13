"""The API contract: pydantic request and response models. Field names are the JSON keys, and
`/openapi.json` is generated from these, so the frontend (stages 3-4) is written against them.

For the frontend: send `X-Iss: 1` on every API request. `GET /api/labels` and `GET /api/boards`
(which call GitLab) answer 403 without it, so a page on another site can't trigger them with an
`<img src>`; any `/api` request a browser marks `Sec-Fetch-Site` other than `same-origin` or
`none` is refused too (see `iss.server.security`)."""

from __future__ import annotations

from typing import Any, Literal

from pydantic import BaseModel

# --------------------------------------------------------------------------- issues


class IssueSummary(BaseModel):
    """One issue in the compact form every list and board uses."""

    address: str
    key: str  # file-path key, relative to the root
    short_ref: str
    workspace: str
    project: str
    repo: str  # repo key
    remote: str
    local: bool
    iid: int | None
    new_issue: bool  # not yet created in GitLab
    title: str
    checklist: tuple[int, int] | None  # [done, total] of the description's task list items; None: none
    column: str
    mark: str
    closed: bool
    recent: bool  # open, or closed within the workspace's closed_days (as BOARD.md)
    tags: list[str]
    unknown_tags: list[str]
    assignees: list[str]  # GitLab usernames, read-only; [] for local issues
    priority: int
    due: str | None
    estimate: int  # seconds
    estimate_text: str | None
    updated: str | None
    conflict: bool
    unpushed: list[str]
    on_todo: bool
    todo_heading: str | None
    comment_count: int
    comment_waiting: bool  # text under `## New comment`, not yet posted
    bubble: bool  # 💬: new comments from others (state.bubbles)
    url: str | None
    path: str  # relative to the root
    revision: str


class Comment(BaseModel):
    author: str
    created: str
    body: str


class IssueFull(IssueSummary):
    description: str
    new_comment: str
    comments: list[Comment]
    milestone: str | None
    author: str | None
    base: dict[str, Any]  # last-synced value of each field in `unpushed`
    conflict_notes: dict[str, Any] | None  # the `conflict:` key


class Problem(BaseModel):
    key: str
    error: str


class IssueList(BaseModel):
    issues: list[IssueSummary]
    problems: list[Problem]


# --------------------------------------------------------------------------- TODO


class TodoLineView(BaseModel):
    """One line of TODO.md; the parsed parts are null for headings and other lines."""

    index: int
    kind: str  # heading, issue, task, other
    text: str
    heading: str | None
    indent: str | None = None
    mark: str | None = None
    title: str | None = None
    struck: bool | None = None
    tags: list[str] | None = None
    priority: int | None = None
    due: str | None = None
    est: str | None = None
    address: str | None = None
    key: str | None = None


class TodoView(BaseModel):
    revision: str
    lines: list[TodoLineView]


# --------------------------------------------------------------------------- config


class ColumnView(BaseModel):
    name: str
    label: str | None
    mark: str


class LabelColorView(BaseModel):
    color: str
    text_color: str | None


class RepoView(BaseModel):
    name: str
    key: str
    ref: str
    remote: str
    path: str
    local: bool
    catchall: bool
    watch: bool
    labels: list[str] | None  # labels seen at the last sync; None if never synced
    # label name -> colours at the last sync; None if never synced or local (default: optional to the frontend)
    label_colors: dict[str, LabelColorView] | None = None


class ProjectView(BaseModel):
    name: str
    repos: list[RepoView]


class WorkspaceView(BaseModel):
    name: str
    columns: list[ColumnView]
    default_column: str
    closed_days: int
    priorities: dict[int, str]
    projects: list[ProjectView]


class RemoteView(BaseModel):
    name: str
    local: bool
    url: str | None
    readonly: bool
    username: str | None
    new_labels: str
    timeout: float


class ConfigView(BaseModel):
    error: str | None = None
    workspaces: list[WorkspaceView] = []
    marks: dict[str, list[str]] = {}
    remotes: list[RemoteView] = []
    ignore_synced: bool = False


class ConfigFile(BaseModel):
    path: str
    text: str


# --------------------------------------------------------------------------- operation results


class ReportEntry(BaseModel):
    where: str
    msg: str
    kind: str
    address: str | None = None


class OpResponse(BaseModel):
    report: list[ReportEntry] = []
    entry_id: str | None = None
    # old address -> new address of issues this write renamed (a hand-made local `new-*.md`
    # numbered); also sent as a `renamed` event, as are the renames of a sync
    renamed: dict[str, str] = {}


class IssueResponse(OpResponse):
    issue: IssueFull | None = None
    address: str = ""
    revision: str = ""


class PartResultView(BaseModel):
    address: str  # "" for a plain task line
    ok: bool
    reason: str | None = None
    line: int | None = None  # a plain task: its TODO.md line


class BulkResponse(OpResponse):
    results: list[PartResultView] = []


class TodoResponse(OpResponse):
    todo: TodoView


class SearchHit(BaseModel):
    address: str
    key: str
    fields: list[str]
    snippet: str


class SearchResponse(BaseModel):
    hits: list[SearchHit]
    truncated: bool


class PendingView(BaseModel):
    count: int
    addresses: list[str]
    messages: list[ReportEntry]


# --------------------------------------------------------------------------- log and conflicts


class LogEntryView(BaseModel):
    id: str
    time: str
    origin: str
    kind: str
    addresses: list[str]
    targets: list[dict]
    report: list[dict]
    undoes: str | None
    undoable: bool | None  # None: not checked
    undo_refusal: str | None


class LogPage(BaseModel):
    entries: list[LogEntryView]
    next_before: str | None


class ConflictFieldView(BaseModel):
    field: str
    mine: Any
    theirs: Any
    note: str | None = None


class ConflictView(BaseModel):
    address: str
    key: str
    revision: str
    fields: list[ConflictFieldView]


# --------------------------------------------------------------------------- sync, remotes, labels, boards


class SyncProgressView(BaseModel):
    phase: str
    remote: str | None = None
    repo: str | None = None
    done: int = 0
    total: int = 0


class SyncOutcomeView(BaseModel):
    params: dict
    started: str
    finished: str
    ok: bool
    error: str | None
    report: list[dict]
    renames: dict[str, str]
    entry_id: str | None


class SyncStateView(BaseModel):
    running: bool
    params: dict | None = None
    started: str | None = None
    progress: SyncProgressView | None = None
    last: SyncOutcomeView | None = None


class RemoteStateView(BaseModel):
    name: str
    local: bool
    url: str | None
    readonly: bool
    state: Literal["local", "ok", "down", "unknown"]
    message: str | None = None
    checked: str | None = None


class CheckView(BaseModel):
    name: str
    url: str | None
    local: bool
    ok: bool
    version: str | None
    error: str | None
    username: str | None


class RepoLabelsView(BaseModel):
    repo: str
    missing: list[str]
    project_only: list[str]
    created: list[str]


class LabelsView(OpResponse):
    repos: list[RepoLabelsView] = []


class BoardView(BaseModel):
    name: str
    id: int | None
    scope: list[str]
    other_lists: int
    columns: dict[str, str | None]
    default_column: str
    unmarked: list[str]


class BoardsView(BaseModel):
    kind: str
    path: str
    boards: list[BoardView]


class StateView(BaseModel):
    version: str
    root: str
    config_error: str | None
    frontend: bool
    todo_revision: str
    pending: int
    sync: SyncStateView
    remotes: list[RemoteStateView]


class ErrorBody(BaseModel):
    error: str
    config_error: bool = False
    issue: IssueFull | None = None
    candidates: list[str] = []  # an address that fits several issues (409): their addresses; left out when none

    def as_json(self) -> dict[str, Any]:
        out = self.model_dump(mode="json")
        if not self.candidates:
            del out["candidates"]
        return out


class ResolveResponse(BaseModel):
    """Go-to: `address` when the text names one issue; else `candidates` (it fits several)."""

    address: str | None = None
    candidates: list[str] = []


# --------------------------------------------------------------------------- requests


class EditRequest(BaseModel):
    address: str
    revision: str | None = None
    changes: dict[str, Any] = {}
    add_tags: list[str] = []
    remove_tags: list[str] = []
    new_comment: str | None = None


class NewRequest(BaseModel):
    where: str
    line: str
    body: str = ""


class AddressRequest(BaseModel):
    address: str


class MoveRequest(BaseModel):
    """Move a local issue to another local repo; `to` as `iss move` takes it
    (`workspace/project/repo` or `remote:name`)."""

    address: str
    to: str
    revision: str | None = None


class ChangeSetModel(BaseModel):
    fields: dict[str, Any] = {}
    add_tags: list[str] = []
    remove_tags: list[str] = []
    todo_heading: str | None = None
    todo_remove: bool = False
    delete: bool = False


class BulkRequest(BaseModel):
    """A selection of issues and (from the TODO) plain task lines; one entry, one undo. Plain
    tasks take close/reopen (strike), priority, due, estimate, tags, and remove from TODO;
    other changes skip them with the reason. `todo_revision`: refused (409) if TODO.md changed."""

    addresses: list[str] = []
    todo_lines: list[int] = []
    todo_revision: str | None = None
    change: ChangeSetModel


class TodoAddRequest(BaseModel):
    address: str
    heading: str | None = None
    revision: str | None = None


class TodoMoveRequest(BaseModel):
    line: int
    before: int | None = None
    heading: str | None = None
    revision: str | None = None


class TodoLineRequest(BaseModel):
    line: int
    revision: str | None = None


class TodoHeadingRequest(BaseModel):
    name: str
    before: str | None = None
    revision: str | None = None


class TodoRenameRequest(BaseModel):
    name: str
    new: str
    revision: str | None = None


class TodoTaskRequest(BaseModel):
    text: str
    heading: str | None = None
    revision: str | None = None


class TodoEditTaskRequest(BaseModel):
    line: int
    mark: str | None = None
    title: str | None = None
    struck: bool | None = None
    tags: list[str] | None = None
    priority: int | None = None
    due: str | None = None
    est: str | None = None
    revision: str | None = None


class TodoToIssueRequest(BaseModel):
    line: int
    repo: str
    revision: str | None = None


class UndoRequest(BaseModel):
    entry_id: str


class ResolveRequest(BaseModel):
    address: str
    field: str
    take: Literal["mine", "theirs", "value"]
    value: Any = None
    revision: str | None = None


class SyncStartRequest(BaseModel):
    push: bool = True
    workspaces: list[str] | None = None
    remotes: list[str] | None = None
    dry_run: bool = False
    new_labels: Literal["refuse", "project", "group"] | None = None
    all_closed: bool = False


class CreateGroupRequest(BaseModel):
    remote: str

"""`.sync/state.json`: what iss remembers between runs (internal; not for editing)."""

from __future__ import annotations

import json
from pathlib import Path
from typing import TypedDict

from pydantic import BaseModel, ConfigDict, Field


class LineAttrs(TypedDict, total=False):
    """An issue line as last rendered on BOARD.md/TODO.md, to tell the user's edits from ours.
    Not total: entries from before columns existed lack `column` and are skipped."""

    title: str
    column: str
    closed: bool
    tags: list[str]
    priority: int
    due: str | None
    est: str | None
    mark: str


class StateModel(BaseModel):
    """Keys this version doesn't know are dropped, so older and newer state files still load."""

    model_config = ConfigDict(extra="ignore")


class RepoState(StateModel):
    last_sync: str | None = Field(None, description="Newest issue update seen; the next pull asks for newer.")
    inbox: list[str | bool | None] | None = Field(
        None, description="[username, watch] the inbox last ran with; a change starts a first run."
    )
    inbox_flood: bool = Field(False, description="A first run that hasn't completed a full pass yet.")
    next_iid: int | None = Field(None, description="Local repos: the number the next new issue gets.")


class SeenIssue(StateModel):
    """What the inbox has seen of one issue, so each trigger fires once."""

    note: int = Field(description="Newest comment id.")
    assignees: list[str] = Field(default_factory=list)
    mention: bool = Field(False, description="The description mentions the user.")


class InboxRemoteState(StateModel):
    """Results of a remote's server-wide inbox queries; None = never fetched (or refused)."""

    assigned: list[str] | None = Field(None, description="Full references of issues assigned to the user.")
    todos: list[int] | None = Field(None, description="Ids of mention todos already delivered.")
    groups: dict[str, list[str]] = Field(default_factory=dict, description="Watched group -> issue references.")


class LabelColor(StateModel):
    color: str = Field(description="GitLab's label colour, as GitLab gives it (usually #rrggbb).")
    text_color: str | None = None


class SyncState(StateModel):
    repos: dict[str, RepoState] = Field(default_factory=dict, description="Repo key -> its sync state.")
    rendered: dict[str, LineAttrs] = Field(default_factory=dict, description="Issue key -> line as last rendered.")
    labels: dict[str, list[str]] = Field(
        default_factory=dict, description="Repo key -> label names the project could use at the last sync."
    )
    label_colors: dict[str, dict[str, LabelColor]] = Field(
        default_factory=dict, description="Repo key -> label name -> its colours at the last sync."
    )
    bubbles: list[str] = Field(default_factory=list, description="Issue keys whose TODO.md lines show 💬.")
    catchall: dict[str, list[str]] = Field(
        default_factory=dict, description="Remote -> project paths with inbox finds stored locally."
    )
    inbox_seen: dict[str, dict[str, SeenIssue]] = Field(
        default_factory=dict, description="Repo key -> iid (as string) -> what the inbox has seen."
    )
    inbox_remote: dict[str, InboxRemoteState] = Field(default_factory=dict, description="Remote -> query results.")
    groups: dict[str, list[str]] = Field(
        default_factory=dict, description="Group ref (<remote>:<path>) -> project paths found at the last listing."
    )

    @classmethod
    def load(cls, path: Path) -> SyncState:
        return cls.model_validate_json(path.read_text()) if path.exists() else cls()

    def save(self, path: Path) -> None:
        path.parent.mkdir(parents=True, exist_ok=True)
        path.write_text(json.dumps(self.model_dump(mode="json"), indent=1, sort_keys=True))

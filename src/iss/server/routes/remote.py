"""The sync, check, labels, boards and remotes API. The GitLab calls run in FastAPI's thread pool
(plain `def` endpoints); none takes the write lock (sync takes it in its own worker thread)."""

from dataclasses import asdict
from typing import Annotated

from fastapi import APIRouter, Depends, Query

from iss import remote_ops
from iss.server.context import ServerContext, get_ctx
from iss.server.jobs import SyncParams
from iss.server.models import (
    BoardsView,
    CheckView,
    CreateGroupRequest,
    LabelsView,
    RemoteStateView,
    RepoLabelsView,
    SyncStartRequest,
    SyncStateView,
)
from iss.server.views import report_view

router = APIRouter(prefix="/api")

Ctx = Annotated[ServerContext, Depends(get_ctx)]


@router.post("/sync", status_code=202)
def sync_start(ctx: Ctx, body: SyncStartRequest) -> SyncStateView:
    """Starts a sync in the worker thread; 409 while one runs. Progress goes out as `sync` events."""
    params = SyncParams(**body.model_dump())
    return SyncStateView.model_validate(ctx.sync.start(params))


@router.get("/sync")
def sync_state(ctx: Ctx) -> SyncStateView:
    """Whether a sync runs, its progress, and the last one's outcome and report."""
    return SyncStateView.model_validate(ctx.sync.as_dict())


@router.get("/remotes")
def remotes(ctx: Ctx) -> list[RemoteStateView]:
    return [RemoteStateView.model_validate(r) for r in ctx.remotes.as_list()]


@router.post("/check")
def check(ctx: Ctx) -> list[CheckView]:
    """Which servers answer now; updates the remote states (and publishes `remotes`)."""
    results = remote_ops.check(ctx.root_dir)
    ctx.remotes.from_check(results)
    return [CheckView.model_validate(asdict(r)) for r in results]


def _labels_view(res: remote_ops.LabelsResult) -> LabelsView:
    return LabelsView(
        report=report_view(res.report),
        entry_id=res.entry_id,
        repos=[RepoLabelsView.model_validate(asdict(r)) for r in res.repos],
    )


@router.get("/labels")
def labels(
    ctx: Ctx,
    workspace: Annotated[list[str] | None, Query()] = None,
    remote: Annotated[list[str] | None, Query()] = None,
) -> LabelsView:
    """The column and priority labels each mirrored repo lacks. Calls GitLab, writes nothing."""
    return _labels_view(remote_ops.labels(ctx.root_dir, workspace or None, remote or None))


@router.post("/labels/create-group")
def labels_create_group(ctx: Ctx, body: CreateGroupRequest) -> LabelsView:
    """Creates the missing labels as group labels on one remote (design 2.5, Dock: Labels)."""
    return _labels_view(remote_ops.labels(ctx.root_dir, None, [body.remote], create_group=True))


@router.get("/boards")
def boards(ctx: Ctx, path: str, remote: str | None = None) -> BoardsView:
    """A group's or repo's GitLab boards as columns. Reads only `iss.yaml`, so it answers while a
    workspace file is broken."""
    return BoardsView.model_validate(asdict(remote_ops.boards(ctx.root_dir, path, remote)))

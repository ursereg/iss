"""The read API: state, config, issues, one issue, search, TODO, pending list edits, and the
event stream. Reads only; nothing here takes the write lock."""

from typing import Annotated

from fastapi import APIRouter, Depends, Query
from fastapi.responses import StreamingResponse

import iss
from iss.server.context import ServerContext, get_ctx
from iss.server.events import sse_stream
from iss.server.index import NotFound
from iss.server.models import (
    ConfigFile,
    ConfigView,
    ErrorBody,
    IssueFull,
    IssueList,
    PendingView,
    RemoteStateView,
    ResolveResponse,
    SearchResponse,
    StateView,
    SyncStateView,
    TodoView,
)
from iss.server.static import frontend_present
from iss.server.views import config_error_view, config_files, config_view

router = APIRouter(prefix="/api")

Ctx = Annotated[ServerContext, Depends(get_ctx)]


@router.get("/state")
def state(ctx: Ctx) -> StateView:
    """Works with a broken config (then `config_error` says why)."""
    return StateView(
        version=iss.__version__,
        root=str(ctx.root_dir),
        config_error=ctx.index.config_error,
        frontend=frontend_present(ctx.static_dir),
        todo_revision=ctx.index.todo().revision,
        pending=ctx.index.pending().count,
        sync=SyncStateView.model_validate(ctx.sync.as_dict()),
        remotes=[RemoteStateView.model_validate(r) for r in ctx.remotes.as_list()],
    )


@router.get("/config")
def config(ctx: Ctx) -> ConfigView:
    """The structured config, never with token keys; the error view (status 200) when broken."""
    error = ctx.index.config_error
    if error is not None:
        return config_error_view(error)
    return config_view(ctx.index.root())


@router.get("/config/files")
def config_files_(ctx: Ctx) -> list[ConfigFile]:
    """The config files as text, `token:` values redacted; works with a broken config."""
    return config_files(ctx.root_dir)


@router.get("/issues")
def issues(ctx: Ctx) -> IssueList:
    ctx.index.root()  # 503 when the config is broken
    return IssueList(issues=ctx.index.summaries(), problems=ctx.index.problems())


@router.get("/issue")
def issue(ctx: Ctx, address: str) -> IssueFull:
    return ctx.index.issue_full(address)


@router.get("/resolve", responses={404: {"model": ErrorBody}})
def resolve(ctx: Ctx, q: str) -> ResolveResponse:
    """Go-to (design 2.4): an address, short ref (`api#12`), file path or GitLab issue URL →
    `{address}`, or `{candidates}` when it fits several issues; 404 when it fits none."""
    r = ctx.index.resolve(q)
    if r.key is None and not r.candidates:
        raise NotFound(r.problem or f"no issue {q}")
    return ResolveResponse(address=r.address, candidates=r.candidates)


@router.get("/search")
def search(ctx: Ctx, q: str, limit: Annotated[int, Query(ge=1, le=1000)] = 200) -> SearchResponse:
    ctx.index.root()
    return ctx.index.search(q, limit)


@router.get("/todo")
def todo(ctx: Ctx) -> TodoView:
    ctx.index.root()
    return ctx.index.todo()


@router.get("/pending")
def pending(ctx: Ctx) -> PendingView:
    ctx.index.root()
    return ctx.index.pending()


@router.get("/events", response_class=StreamingResponse)
async def events(ctx: Ctx) -> StreamingResponse:
    """The server-sent-events stream: `hello` first, then every event (see `iss.server.events`)."""
    return StreamingResponse(
        sse_stream(ctx.bus, {"server": ctx.instance, "version": iss.__version__}, ctx.heartbeat),
        media_type="text/event-stream",
        headers={"Cache-Control": "no-cache", "X-Accel-Buffering": "no"},
    )

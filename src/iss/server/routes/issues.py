"""The issue write API: edit, new, delete, move, bulk, and "Apply list edits". Every write is a stage 1
operation run through the write queue (`ctx.write`) with `origin="app"` and `wait=math.inf`
(queued behind the lock, in arrival order); the routes are async and hold no thread meanwhile."""

import math
from typing import Annotated

from fastapi import APIRouter, Depends
from fastapi.responses import JSONResponse
from starlette.concurrency import run_in_threadpool

from iss import ops
from iss.errors import Refused
from iss.server.context import ServerContext, get_ctx
from iss.server.index import ConfigBroken, NotFound
from iss.server.models import (
    AddressRequest,
    BulkRequest,
    BulkResponse,
    EditRequest,
    ErrorBody,
    IssueFull,
    IssueResponse,
    MoveRequest,
    NewRequest,
    OpResponse,
    PartResultView,
)
from iss.server.views import report_view

router = APIRouter(prefix="/api")

Ctx = Annotated[ServerContext, Depends(get_ctx)]

# The texts `ops.edit_issue` refuses with when the file is not the revision the editor read.
_STALE = ("changed since revision", "changed outside the app")


def _issue_response(ctx: ServerContext, res: ops.ItemResult) -> IssueResponse:
    return IssueResponse(
        report=report_view(res.report),
        entry_id=res.entry_id,
        issue=ctx.index.issue_full(res.address),
        address=res.address,
        revision=res.revision,
    )


def _op_response(res: ops.OpResult) -> OpResponse:
    return OpResponse(report=report_view(res.report), entry_id=res.entry_id)


def _current(ctx: ServerContext, address: str) -> IssueFull | None:
    try:
        return ctx.index.issue_full(address)
    except (NotFound, ConfigBroken):
        return None


@router.post("/issue/edit", response_model=IssueResponse, responses={409: {"model": ErrorBody}})
async def edit(ctx: Ctx, req: EditRequest) -> IssueResponse | JSONResponse:
    """A stale `revision` → 409 with the current issue in `issue`, so the editor can show both
    versions (design 2.5)."""
    try:
        return await ctx.write(
            lambda: ops.edit_issue(
                ctx.root_dir,
                req.address,
                req.changes,
                add_tags=req.add_tags,
                remove_tags=req.remove_tags,
                new_comment=req.new_comment,
                revision=req.revision,
                origin="app",
                wait=math.inf,
            ),
            lambda res: _issue_response(ctx, res),
        )
    except Refused as e:
        if not any(s in str(e) for s in _STALE):
            raise
        body = ErrorBody(error=str(e), issue=await run_in_threadpool(_current, ctx, req.address))
        return JSONResponse(body.as_json(), status_code=409)


@router.post("/issue/new")
async def new(ctx: Ctx, req: NewRequest) -> IssueResponse:
    """`where`: `workspace/project/repo` or `remote:path`; `line` as `iss new` takes it."""
    return await ctx.write(
        lambda: ops.new_issue(ctx.root_dir, req.where, req.line, body=req.body, origin="app", wait=math.inf),
        lambda res: _issue_response(ctx, res),
    )


@router.post("/issue/delete")
async def delete(ctx: Ctx, req: AddressRequest) -> OpResponse:
    """Local issues and ones not yet in GitLab; GitLab issues → 409."""
    return await ctx.write(
        lambda: ops.delete_issue(ctx.root_dir, req.address, origin="app", wait=math.inf), _op_response
    )


@router.post("/issue/move", responses={400: {"model": ErrorBody}, 409: {"model": ErrorBody}})
async def move(ctx: Ctx, req: MoveRequest) -> IssueResponse:
    """A local issue to another local repo under its next number; the response is the moved
    issue, `renamed` maps the old address to the new one. Stale `revision`, a GitLab issue or
    repo, or the same repo → 409; unknown repo → 400."""
    return await ctx.write(
        lambda: ops.move_issue(ctx.root_dir, req.address, req.to, revision=req.revision, origin="app", wait=math.inf),
        lambda res: _issue_response(ctx, res),
    )


@router.post("/issues/bulk")
async def bulk(ctx: Ctx, req: BulkRequest) -> BulkResponse:
    """One change set over many issues and plain TODO task lines; those that can't take it are
    skipped with the reason."""
    change = ops.ChangeSet(**req.change.model_dump())

    def respond(res: ops.BulkResult) -> BulkResponse:
        return BulkResponse(
            report=report_view(res.report),
            entry_id=res.entry_id,
            results=[PartResultView(address=p.address, ok=p.ok, reason=p.reason, line=p.line) for p in res.results],
        )

    return await ctx.write(
        lambda: ops.bulk_edit(
            ctx.root_dir,
            req.addresses,
            change,
            todo_lines=req.todo_lines,
            todo_revision=req.todo_revision,
            origin="app",
            wait=math.inf,
        ),
        respond,
    )


@router.post("/apply-list-edits")
async def apply_list_edits(ctx: Ctx) -> OpResponse:
    """Apply the edits typed on BOARD.md / TODO.md lines (design 1.3), and refresh the lists."""
    return await ctx.write(lambda: ops.refresh(ctx.root_dir, origin="app", wait=math.inf), _op_response)

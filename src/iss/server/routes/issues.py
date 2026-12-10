"""The issue write API: edit, new, delete, bulk, and "Apply list edits". Every write is a stage 1
operation run through `ctx.run_op` with `origin="app"` and `wait=math.inf` (queued behind the lock)."""

import math
from typing import Annotated

from fastapi import APIRouter, Depends
from fastapi.responses import JSONResponse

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


def _current(ctx: ServerContext, address: str) -> IssueFull | None:
    try:
        return ctx.index.issue_full(address)
    except (NotFound, ConfigBroken):
        return None


@router.post("/issue/edit", response_model=IssueResponse, responses={409: {"model": ErrorBody}})
def edit(ctx: Ctx, req: EditRequest) -> IssueResponse | JSONResponse:
    """A stale `revision` → 409 with the current issue in `issue`, so the editor can show both
    versions (design 2.5)."""
    try:
        res = ctx.run_op(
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
            )
        )
    except Refused as e:
        if not any(s in str(e) for s in _STALE):
            raise
        body = ErrorBody(error=str(e), issue=_current(ctx, req.address))
        return JSONResponse(body.model_dump(mode="json"), status_code=409)
    return _issue_response(ctx, res)


@router.post("/issue/new")
def new(ctx: Ctx, req: NewRequest) -> IssueResponse:
    """`where`: `workspace/project/repo` or `remote:path`; `line` as `iss new` takes it."""
    res = ctx.run_op(
        lambda: ops.new_issue(ctx.root_dir, req.where, req.line, body=req.body, origin="app", wait=math.inf)
    )
    return _issue_response(ctx, res)


@router.post("/issue/delete")
def delete(ctx: Ctx, req: AddressRequest) -> OpResponse:
    """Local issues and ones not yet in GitLab; GitLab issues → 409."""
    res = ctx.run_op(lambda: ops.delete_issue(ctx.root_dir, req.address, origin="app", wait=math.inf))
    return OpResponse(report=report_view(res.report), entry_id=res.entry_id)


@router.post("/issues/bulk")
def bulk(ctx: Ctx, req: BulkRequest) -> BulkResponse:
    """One change set over many issues; those that can't take it are skipped with the reason."""
    change = ops.ChangeSet(**req.change.model_dump())
    res = ctx.run_op(lambda: ops.bulk_edit(ctx.root_dir, req.addresses, change, origin="app", wait=math.inf))
    return BulkResponse(
        report=report_view(res.report),
        entry_id=res.entry_id,
        results=[PartResultView(address=p.address, ok=p.ok, reason=p.reason) for p in res.results],
    )


@router.post("/apply-list-edits")
def apply_list_edits(ctx: Ctx) -> OpResponse:
    """Apply the edits typed on BOARD.md / TODO.md lines (design 1.3), and refresh the lists."""
    res = ctx.run_op(lambda: ops.refresh(ctx.root_dir, origin="app", wait=math.inf))
    return OpResponse(report=report_view(res.report), entry_id=res.entry_id)

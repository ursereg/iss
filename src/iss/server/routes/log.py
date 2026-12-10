"""The log, undo and conflicts API: log pages with each entry's "undoable?" flag, undo one entry,
the conflicts list (mine and theirs per field) and resolving one field."""

import math
from typing import Annotated

from fastapi import APIRouter, Depends, HTTPException, Query

from iss import ops, undo
from iss.lists import item_at
from iss.server.context import ServerContext, get_ctx
from iss.server.index import LogFilter, NotFound
from iss.server.models import (
    ConflictFieldView,
    ConflictView,
    IssueResponse,
    LogPage,
    OpResponse,
    ResolveRequest,
    UndoRequest,
)
from iss.server.views import log_entry_view, report_view

router = APIRouter(prefix="/api")

Ctx = Annotated[ServerContext, Depends(get_ctx)]


@router.get("/log")
def log(
    ctx: Ctx,
    filter: LogFilter = "all",
    address: str | None = None,
    before: str | None = None,
    limit: Annotated[int, Query(ge=1, le=500)] = 100,
) -> LogPage:
    """Newest first. `filter=issue` needs `address`. Every entry carries `undoable` and
    `undo_refusal`, from one `undo_status` call over the page."""
    if filter == "issue" and not address:
        raise HTTPException(400, "filter=issue needs an address")
    ctx.index.root()  # 503 when the config is broken
    entries, next_before = ctx.index.log(filter, address, before, limit)
    status = undo.undo_status(ctx.root_dir, entries) if entries else {}
    return LogPage(
        entries=[log_entry_view(e, status[e.id], checked=True) for e in entries],
        next_before=next_before,
    )


@router.post("/undo")
async def undo_(ctx: Ctx, req: UndoRequest) -> OpResponse:
    """Through the write queue, like every write (see `routes.issues`)."""
    return await ctx.write(
        lambda: undo.undo(ctx.root_dir, req.entry_id, origin="app", wait=math.inf),
        lambda res: OpResponse(report=report_view(res.report), entry_id=res.entry_id),
    )


@router.get("/conflicts")
def conflicts(ctx: Ctx) -> list[ConflictView]:
    """Every issue the index has with a conflict, each read from disk now (so `revision` matches
    the bytes a resolve will be checked against)."""
    root = ctx.index.root()
    out = []
    for s in ctx.index.summaries():
        if not s.conflict:
            continue
        try:
            it = item_at(root, ctx.index.find(s.address).path)
        except NotFound:
            continue
        if it is None or not it.conflict:
            continue
        info = ops.conflict_info(root, it)
        out.append(
            ConflictView(
                address=info.address,
                key=info.key,
                revision=info.revision,
                fields=[
                    ConflictFieldView(field=f.field, mine=f.mine, theirs=f.theirs, note=f.note) for f in info.fields
                ],
            )
        )
    return out


@router.post("/issue/resolve")
async def resolve(ctx: Ctx, req: ResolveRequest) -> IssueResponse:
    def respond(res: ops.ItemResult) -> IssueResponse:
        return IssueResponse(
            report=report_view(res.report),
            entry_id=res.entry_id,
            issue=ctx.index.issue_full(res.address),
            address=res.address,
            revision=res.revision,
        )

    return await ctx.write(
        lambda: ops.resolve_conflict(
            ctx.root_dir,
            req.address,
            req.field,
            req.take,
            req.value,
            revision=req.revision,
            origin="app",
            wait=math.inf,
        ),
        respond,
    )

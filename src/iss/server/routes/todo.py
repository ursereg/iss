"""The TODO API: every TODO.md operation, each answering with the new structure. Each runs the
stage 1 operation through the write queue with `origin="app"` and `wait=math.inf` (queued behind
the lock, in arrival order; the routes are async), and a stale `revision` is refused (409)
without writing."""

import math
from collections.abc import Callable
from pathlib import Path
from typing import Annotated

from fastapi import APIRouter, Depends

from iss import todo
from iss.server.context import ServerContext, get_ctx
from iss.server.models import (
    TodoAddRequest,
    TodoEditTaskRequest,
    TodoHeadingRequest,
    TodoLineRequest,
    TodoMoveRequest,
    TodoRenameRequest,
    TodoResponse,
    TodoTaskRequest,
    TodoToIssueRequest,
)
from iss.server.views import report_view, todo_view

router = APIRouter(prefix="/api/todo")

Ctx = Annotated[ServerContext, Depends(get_ctx)]


async def _run(ctx: ServerContext, fn: Callable[[Path], todo.TodoResult]) -> TodoResponse:
    def op() -> todo.TodoResult:
        ctx.index.root()  # 503 when the config is broken
        return fn(ctx.root_dir)

    def respond(res: todo.TodoResult) -> TodoResponse:
        st = res.structure if res.structure is not None else todo.todo_read(ctx.root_dir)
        return TodoResponse(report=report_view(res.report), entry_id=res.entry_id, todo=todo_view(st))

    return await ctx.write(op, respond)


@router.post("/add")
async def add(ctx: Ctx, req: TodoAddRequest) -> TodoResponse:
    return await _run(
        ctx, lambda d: todo.todo_add(d, req.address, req.heading, revision=req.revision, origin="app", wait=math.inf)
    )


@router.post("/move")
async def move(ctx: Ctx, req: TodoMoveRequest) -> TodoResponse:
    return await _run(
        ctx,
        lambda d: todo.todo_move(
            d, req.line, before=req.before, heading=req.heading, revision=req.revision, origin="app", wait=math.inf
        ),
    )


@router.post("/remove")
async def remove(ctx: Ctx, req: TodoLineRequest) -> TodoResponse:
    return await _run(ctx, lambda d: todo.todo_remove(d, req.line, revision=req.revision, origin="app", wait=math.inf))


@router.post("/add-heading")
async def add_heading(ctx: Ctx, req: TodoHeadingRequest) -> TodoResponse:
    return await _run(
        ctx,
        lambda d: todo.todo_add_heading(
            d, req.name, before=req.before, revision=req.revision, origin="app", wait=math.inf
        ),
    )


@router.post("/rename-heading")
async def rename_heading(ctx: Ctx, req: TodoRenameRequest) -> TodoResponse:
    return await _run(
        ctx,
        lambda d: todo.todo_rename_heading(d, req.name, req.new, revision=req.revision, origin="app", wait=math.inf),
    )


@router.post("/remove-heading")
async def remove_heading(ctx: Ctx, req: TodoHeadingRequest) -> TodoResponse:
    """`before` is ignored."""
    return await _run(
        ctx, lambda d: todo.todo_remove_heading(d, req.name, revision=req.revision, origin="app", wait=math.inf)
    )


@router.post("/add-task")
async def add_task(ctx: Ctx, req: TodoTaskRequest) -> TodoResponse:
    return await _run(
        ctx, lambda d: todo.todo_add_task(d, req.text, req.heading, revision=req.revision, origin="app", wait=math.inf)
    )


@router.post("/edit-task")
async def edit_task(ctx: Ctx, req: TodoEditTaskRequest) -> TodoResponse:
    """A part left null stays as it is; `due: ""` / `est: ""` clear it."""
    return await _run(
        ctx,
        lambda d: todo.todo_edit_task(
            d,
            req.line,
            mark=req.mark,
            title=req.title,
            struck=req.struck,
            tags=req.tags,
            priority=req.priority,
            due=req.due,
            est=req.est,
            revision=req.revision,
            origin="app",
            wait=math.inf,
        ),
    )


@router.post("/task-to-issue")
async def task_to_issue(ctx: Ctx, req: TodoToIssueRequest) -> TodoResponse:
    """Into a local repo only; a GitLab repo is refused (409) and nothing is written."""
    return await _run(
        ctx,
        lambda d: todo.todo_task_to_issue(d, req.line, req.repo, revision=req.revision, origin="app", wait=math.inf),
    )

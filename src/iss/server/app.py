"""The FastAPI app: the Host/Origin guard around everything, the API routers, the frontend last;
the start-up and shutdown order; errors as `ErrorBody` JSON."""

from __future__ import annotations

import logging
import threading
import uuid
from collections.abc import AsyncGenerator, Sequence
from contextlib import asynccontextmanager
from pathlib import Path
from typing import cast

from fastapi import FastAPI, Request
from fastapi.exceptions import RequestValidationError
from fastapi.responses import JSONResponse
from starlette.exceptions import HTTPException as StarletteHTTPException
from starlette.types import ASGIApp, Message, Receive, Scope, Send

import iss
from iss import remote_ops
from iss.errors import Refused, UserError
from iss.server import DEFAULT_PORT
from iss.server.context import ServerContext
from iss.server.events import EventBus, EventType
from iss.server.index import ConfigBroken, Index, NotFound
from iss.server.jobs import RemoteStates, SyncOutcome, SyncRunner
from iss.server.models import ErrorBody
from iss.server.routes import issues, read, remote, todo
from iss.server.routes import log as log_routes
from iss.server.security import LocalOnly, allowed_hosts, allowed_origins
from iss.server.static import STATIC_DIR, frontend_router
from iss.server.watcher import Watcher

log = logging.getLogger("iss.server")

READY_TIMEOUT = 10.0
WRITES_TIMEOUT = 60.0  # at shutdown: how long queued writes may still take


def _error(status: int, error: str, *, config_error: bool = False, candidates: Sequence[str] = ()) -> JSONResponse:
    body = ErrorBody(error=error, config_error=config_error, candidates=list(candidates))
    return JSONResponse(body.as_json(), status_code=status)


def _internal(exc: BaseException) -> JSONResponse:
    log.error("request failed", exc_info=exc)
    return _error(500, f"internal error: {type(exc).__name__}: {exc}")


class _CatchAll:
    """Any exception a handler raises becomes a 500 `ErrorBody` (and is logged), instead of
    Starlette's plain-text page. Once a response has started (a stream), it is re-raised."""

    def __init__(self, app: ASGIApp) -> None:
        self.app = app

    async def __call__(self, scope: Scope, receive: Receive, send: Send) -> None:
        if scope["type"] != "http":
            await self.app(scope, receive, send)
            return
        started = False

        async def tracking_send(message: Message) -> None:
            nonlocal started
            started |= message["type"] == "http.response.start"
            await send(message)

        try:
            await self.app(scope, receive, tracking_send)
        except Exception as exc:
            if started:
                raise
            await _internal(exc)(scope, receive, send)


def _install_error_handlers(app: FastAPI) -> None:
    @app.exception_handler(NotFound)
    async def not_found(request: Request, exc: NotFound) -> JSONResponse:
        return _error(409 if exc.candidates else 404, str(exc), candidates=exc.candidates)

    @app.exception_handler(ConfigBroken)
    async def config_broken(request: Request, exc: ConfigBroken) -> JSONResponse:
        return _error(503, str(exc), config_error=True)

    @app.exception_handler(Refused)
    async def refused(request: Request, exc: Refused) -> JSONResponse:
        return _error(409, str(exc), candidates=exc.candidates)

    @app.exception_handler(UserError)
    async def user_error(request: Request, exc: UserError) -> JSONResponse:
        return _error(400, str(exc))

    @app.exception_handler(RequestValidationError)
    async def invalid(request: Request, exc: RequestValidationError) -> JSONResponse:
        parts = []
        for e in exc.errors():
            where = ".".join(str(x) for x in e.get("loc", ()))
            parts.append(f"{where}: {e.get('msg', 'invalid')}")
        return _error(422, "invalid request: " + "; ".join(parts))

    @app.exception_handler(StarletteHTTPException)
    async def http_error(request: Request, exc: StarletteHTTPException) -> JSONResponse:
        return JSONResponse(
            ErrorBody(error=str(exc.detail)).as_json(),
            status_code=exc.status_code,
            headers=getattr(exc, "headers", None),
        )


def _check_remotes(ctx: ServerContext) -> None:
    """The start-up reachability check (in a daemon thread: it may wait on timeouts)."""
    try:
        ctx.remotes.from_check(remote_ops.check(ctx.root_dir))
    except Exception:
        log.exception("remote check at start failed")


def startup(ctx: ServerContext, *, watch: bool, debounce_ms: int, check_at_start: bool) -> None:
    if watch:

        def on_change(reload: bool) -> None:
            ctx.rescan(reload)

        ctx.watcher = Watcher(ctx.root_dir, on_change, debounce_ms)
        ctx.watcher.start()
        # The first full scan must come after watching has begun: `start()` returns before
        # watchfiles has registered its watches, and a file changed in between would be seen by
        # neither. Once `ready` is set, every change is either read by the scan below or reported
        # by the watcher (a change read by both is published once: scans compare with the last).
        if not ctx.watcher.ready.wait(READY_TIMEOUT):
            log.warning("the file watcher is slow to start; changes made now may be seen late")
    ctx.rescan(reload=True)  # the full load; publishes `config`, which also sets the remotes
    if check_at_start and ctx.index.config_error is None:
        threading.Thread(target=_check_remotes, args=(ctx,), name="iss-check", daemon=True).start()


def shutdown(ctx: ServerContext) -> None:
    if ctx.watcher is not None:
        ctx.watcher.stop()
    if ctx.sync.running:
        # a sync stopped half-way leaves pushed issues without their snapshot (decision 16)
        log.info("waiting for the running sync to finish")
        ctx.sync.wait()
    ctx.writes.stop(WRITES_TIMEOUT)  # the writes already queued are applied first


def create_app(
    root_dir: Path,
    *,
    port: int = DEFAULT_PORT,
    allow_origins: Sequence[str] = (),
    any_port: bool = False,
    watch: bool = True,
    debounce_ms: int = 200,
    check_at_start: bool = True,
    static_dir: Path | None = None,
    heartbeat: float = 15.0,
) -> FastAPI:
    bus = EventBus()
    holder: list[ServerContext] = []

    def publish(type: str, data: dict) -> None:
        bus.publish(cast(EventType, type), data)

    def after_sync(out: SyncOutcome) -> None:
        ctx = holder[0]
        ctx.rescan(reload=True, renamed=out.renames)
        if out.ok and ctx.index.config_error is None:
            ctx.remotes.from_sync(out.params, out.report, list(ctx.index.root().remotes))

    ctx = ServerContext(
        root_dir=root_dir,
        index=Index(root_dir),
        bus=bus,
        sync=SyncRunner(root_dir, publish, after_sync),
        remotes=RemoteStates(publish),
        static_dir=static_dir or STATIC_DIR,
        heartbeat=heartbeat,
        instance=uuid.uuid4().hex,
    )
    holder.append(ctx)

    @asynccontextmanager
    async def lifespan(app: FastAPI) -> AsyncGenerator[None]:
        startup(ctx, watch=watch, debounce_ms=debounce_ms, check_at_start=check_at_start)
        try:
            yield
        finally:
            shutdown(ctx)

    app = FastAPI(title="iss", version=iss.__version__, lifespan=lifespan)
    app.state.ctx = ctx
    _install_error_handlers(app)
    for module in (read, issues, todo, log_routes, remote):
        app.include_router(module.router)
    app.include_router(frontend_router(ctx.static_dir))
    app.add_middleware(_CatchAll)
    app.add_middleware(
        LocalOnly, hosts=allowed_hosts(port), origins=allowed_origins(port, allow_origins), any_port=any_port
    )
    return app

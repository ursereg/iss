"""Host and Origin guard: the server answers only requests addressed to itself (DNS rebinding,
other sites' pages calling the local API, `Origin: null`)."""

import re
from collections.abc import Sequence

from starlette.responses import JSONResponse
from starlette.types import ASGIApp, Receive, Scope, Send

from iss.errors import UserError

_DEV_ORIGIN = re.compile(r"http://(127\.0\.0\.1|localhost):\d{1,5}")


def allowed_hosts(port: int) -> frozenset[str]:
    return frozenset({f"127.0.0.1:{port}", f"localhost:{port}"})


def check_dev_origin(origin: str) -> str:
    """A loopback origin for `--allow-origin` (a dev server), or UserError."""
    if not _DEV_ORIGIN.fullmatch(origin):
        raise UserError(f"--allow-origin takes a loopback origin like http://localhost:5173, not {origin}")
    return origin


def allowed_origins(port: int, extra: Sequence[str] = ()) -> frozenset[str]:
    return frozenset({f"http://127.0.0.1:{port}", f"http://localhost:{port}", *map(check_dev_origin, extra)})


class LocalOnly:
    """ASGI middleware: 403 for a missing or foreign Host, or an Origin not in `origins`.
    No Origin is allowed (same-origin GET, curl). WebSockets are closed: none are served."""

    def __init__(self, app: ASGIApp, hosts: frozenset[str], origins: frozenset[str]) -> None:
        self.app = app
        self.hosts = hosts
        self.origins = origins

    async def __call__(self, scope: Scope, receive: Receive, send: Send) -> None:
        if scope["type"] == "lifespan":
            await self.app(scope, receive, send)
            return
        if scope["type"] == "websocket":
            await send({"type": "websocket.close", "code": 1008})
            return
        headers = {k.decode("latin-1"): v.decode("latin-1") for k, v in scope["headers"] if k in (b"host", b"origin")}
        host = headers.get("host", "")
        origin = headers.get("origin")
        error = None
        if host not in self.hosts:
            error = f"host not allowed: {host}"
        elif origin is not None and origin not in self.origins:
            error = f"origin not allowed: {origin}"
        if error is not None:
            await JSONResponse({"error": error}, status_code=403)(scope, receive, send)
            return
        await self.app(scope, receive, send)

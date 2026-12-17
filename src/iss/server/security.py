"""Host and Origin guard: the server answers only requests addressed to itself (DNS rebinding,
other sites' pages calling the local API, `Origin: null`), and only to its own pages (an
`<img src>` on another site sends the right Host and no Origin). With `--host` other than
loopback (a container whose port is published under another number) the port in Host may be
any, the name must still be loopback, and an Origin must be that same Host's."""

import re
from collections.abc import Sequence

from starlette.responses import JSONResponse
from starlette.types import ASGIApp, Receive, Scope, Send

from iss.errors import UserError

# Sec-Fetch-Site values a request from the app's own page (or typed in the address bar) carries.
_OWN_SITE = ("same-origin", "none")
# GETs that call GitLab: they also need `X-Iss: 1`, which a page on another site can't add
# without a CORS preflight (refused), and which the frontend sends on every API request.
CUSTOM_HEADER = ("x-iss", "1")
NEEDS_CUSTOM_HEADER = frozenset({"/api/labels", "/api/boards"})
_HEADERS = (b"host", b"origin", b"sec-fetch-site", CUSTOM_HEADER[0].encode())

_LOOPBACK_HOST = re.compile(r"(127\.0\.0\.1|localhost):\d{1,5}")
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
    No Origin is allowed (same-origin GET, curl). Under `/api`: 403 when `Sec-Fetch-Site` is
    there and says another site sent it (unless with an allowed Origin: a `--allow-origin` dev
    server), and for the paths in `NEEDS_CUSTOM_HEADER` without `X-Iss: 1` (browsers without
    Sec-Fetch-Site). WebSockets are closed: none are served.

    `any_port`: the server is reached through a published port it can't know. Host may then be
    127.0.0.1 or localhost with any port, and an Origin must be `http://<that Host>` (or in
    `origins`): another local port's page is still refused."""

    def __init__(self, app: ASGIApp, hosts: frozenset[str], origins: frozenset[str], any_port: bool = False) -> None:
        self.app = app
        self.hosts = hosts
        self.origins = origins
        self.any_port = any_port

    async def __call__(self, scope: Scope, receive: Receive, send: Send) -> None:
        if scope["type"] == "lifespan":
            await self.app(scope, receive, send)
            return
        if scope["type"] == "websocket":
            await send({"type": "websocket.close", "code": 1008})
            return
        headers = {k.decode("latin-1"): v.decode("latin-1") for k, v in scope["headers"] if k in _HEADERS}
        host = headers.get("host", "")
        origin = headers.get("origin")
        site = headers.get("sec-fetch-site")
        path: str = scope.get("path", "")
        api = path == "/api" or path.startswith("/api/")
        error = None
        published = self.any_port and _LOOPBACK_HOST.fullmatch(host) is not None
        if host not in self.hosts and not published:
            error = f"host not allowed: {host}"
        elif origin is not None and origin not in self.origins and not (published and origin == f"http://{host}"):
            error = f"origin not allowed: {origin}"
        elif api and site is not None and site not in _OWN_SITE and origin is None:
            error = f"cross-site request not allowed: {site}"
        elif path in NEEDS_CUSTOM_HEADER and headers.get(CUSTOM_HEADER[0]) != CUSTOM_HEADER[1]:
            error = "this request needs the header X-Iss: 1"
        if error is not None:
            await JSONResponse({"error": error}, status_code=403)(scope, receive, send)
            return
        await self.app(scope, receive, send)

"""Serving the built frontend (`src/iss/static/`, written by `npm run build` in web/), and the page
that says it is missing."""

import html
from pathlib import Path

from fastapi import APIRouter
from fastapi.responses import FileResponse, HTMLResponse, JSONResponse, Response

import iss

STATIC_DIR: Path = Path(iss.__file__).parent / "static"
FRONTEND_MISSING = (
    "The iss web frontend is not built: run `npm ci && npm run build` in web/ (it writes src/iss/static/), "
    "then restart iss serve. The API is served under /api."
)
ASSET_CACHE = "public, max-age=31536000, immutable"


def frontend_present(static_dir: Path) -> bool:
    return (static_dir / "index.html").is_file()


def _missing_page() -> HTMLResponse:
    text = html.escape(FRONTEND_MISSING)
    body = f"<!doctype html>\n<meta charset=utf-8>\n<title>iss: frontend not built</title>\n<p>{text}</p>\n"
    return HTMLResponse(body, status_code=503, headers={"Cache-Control": "no-cache"})


def _inside(static_dir: Path, path: str) -> Path | None:
    """The file `path` names inside `static_dir`, or None (absent, not a file, or outside it)."""
    root = static_dir.resolve()
    try:
        target = (root / path).resolve()
    except (OSError, RuntimeError, ValueError):
        return None
    if not target.is_relative_to(root) or not target.is_file():
        return None
    return target


def frontend_router(static_dir: Path) -> APIRouter:
    """One catch-all route; include it after every other router."""
    router = APIRouter()

    @router.get("/{path:path}", include_in_schema=False)
    def frontend(path: str) -> Response:
        if path == "api" or path.startswith("api/"):
            return JSONResponse({"error": "no such API path"}, status_code=404)
        if ".." in Path(path).parts:
            return JSONResponse({"error": "not found"}, status_code=404)
        target = _inside(static_dir, path) if path else None
        if target is not None:
            rel = target.relative_to(static_dir.resolve())
            cache = ASSET_CACHE if rel.parts[0] == "assets" else "no-cache"
            return FileResponse(target, headers={"Cache-Control": cache})
        if not frontend_present(static_dir):
            return _missing_page()
        return FileResponse(static_dir / "index.html", media_type="text/html", headers={"Cache-Control": "no-cache"})

    return router

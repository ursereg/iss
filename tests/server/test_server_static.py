import asyncio

import pytest

pytest.importorskip("fastapi")

from fastapi import FastAPI
from fastapi.testclient import TestClient

from iss.server.static import FRONTEND_MISSING, frontend_present, frontend_router

INDEX = "<!doctype html><title>iss</title><div id=app></div>"
APP_JS = "console.log('iss')"
SECRET = "token: hunter2"


@pytest.fixture
def static_dir(tmp_path):
    d = tmp_path / "static"
    (d / "assets").mkdir(parents=True)
    (d / "index.html").write_text(INDEX)
    (d / "assets" / "app.js").write_text(APP_JS)
    (tmp_path / "iss.yaml").write_text(SECRET)
    (tmp_path / "x").write_text(SECRET)
    return d


def client_for(static_dir):
    app = FastAPI()
    app.include_router(frontend_router(static_dir))
    return TestClient(app)


def raw_get(app, path):
    """GET with `path` exactly as given (httpx would normalise `..` segments away)."""
    sent = []

    async def receive():
        return {"type": "http.request", "body": b"", "more_body": False}

    async def send(message):
        sent.append(message)

    scope = {
        "type": "http",
        "asgi": {"version": "3.0"},
        "http_version": "1.1",
        "method": "GET",
        "scheme": "http",
        "path": path,
        "raw_path": path.encode(),
        "root_path": "",
        "query_string": b"",
        "headers": [(b"host", b"testserver")],
        "client": ("127.0.0.1", 1),
        "server": ("testserver", 80),
    }
    asyncio.run(app(scope, receive, send))
    start = next(m for m in sent if m["type"] == "http.response.start")
    body = b"".join(m.get("body", b"") for m in sent if m["type"] == "http.response.body")
    return start["status"], body


def test_root_serves_index(static_dir):
    r = client_for(static_dir).get("/")
    assert r.status_code == 200
    assert r.text == INDEX
    assert r.headers["content-type"].startswith("text/html")
    assert r.headers["cache-control"] == "no-cache"
    assert frontend_present(static_dir)


def test_asset_served_with_type_and_cache(static_dir):
    r = client_for(static_dir).get("/assets/app.js")
    assert r.status_code == 200
    assert r.text == APP_JS
    assert "javascript" in r.headers["content-type"]
    assert r.headers["cache-control"] == "public, max-age=31536000, immutable"


def test_client_route_falls_back_to_index(static_dir):
    r = client_for(static_dir).get("/todo/a")
    assert r.status_code == 200
    assert r.text == INDEX
    assert r.headers["cache-control"] == "no-cache"


def test_traversal_refused(static_dir):
    client = client_for(static_dir)
    r = client.get("/..%2Fiss.yaml")
    assert r.status_code == 404
    assert SECRET not in r.text
    status, body = raw_get(client.app, "/assets/../../x")
    assert status == 404
    assert SECRET.encode() not in body
    status, body = raw_get(client.app, "/../iss.yaml")
    assert status == 404
    assert SECRET.encode() not in body


def test_unknown_api_path_is_json_404(static_dir):
    client = client_for(static_dir)
    for path in ("/api", "/api/", "/api/nope", "/api/issues/x"):
        r = client.get(path)
        assert r.status_code == 404, path
        assert r.json() == {"error": "no such API path"}
    assert client.get("/apiary").text == INDEX


def test_missing_frontend_page(tmp_path):
    empty = tmp_path / "static"
    empty.mkdir()
    assert not frontend_present(empty)
    assert not frontend_present(tmp_path / "absent")
    client = client_for(empty)
    for path in ("/", "/todo/a", "/assets/app.js"):
        r = client.get(path)
        assert r.status_code == 503, path
        assert r.headers["content-type"].startswith("text/html")
        assert "npm run build" in r.text
        assert FRONTEND_MISSING.split(":")[0] in r.text
    assert client.get("/api/x").json() == {"error": "no such API path"}

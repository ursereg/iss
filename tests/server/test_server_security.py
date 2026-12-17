import pytest

pytest.importorskip("fastapi")

from starlette.applications import Starlette
from starlette.responses import PlainTextResponse
from starlette.routing import Route
from starlette.testclient import TestClient

from iss.errors import UserError
from iss.server.security import LocalOnly, allowed_hosts, allowed_origins, check_dev_origin

PORT = 8777


def _client(extra=(), any_port=False):
    async def ok(request):
        return PlainTextResponse("ok")

    inner = Starlette(routes=[Route("/get", ok, methods=["GET"]), Route("/post", ok, methods=["POST"])])
    app = LocalOnly(inner, allowed_hosts(PORT), allowed_origins(PORT, extra), any_port=any_port)
    return TestClient(app, base_url=f"http://127.0.0.1:{PORT}")


def test_own_host_allowed():
    r = _client().get("/get")
    assert r.status_code == 200
    assert r.text == "ok"


def test_localhost_host_allowed():
    r = _client().get("/get", headers={"host": f"localhost:{PORT}"})
    assert r.status_code == 200


def test_foreign_host_403():
    r = _client().get("/get", headers={"host": f"evil.example:{PORT}"})
    assert r.status_code == 403
    assert r.json() == {"error": f"host not allowed: evil.example:{PORT}"}


def test_host_without_port_403():
    r = _client().get("/get", headers={"host": "localhost"})
    assert r.status_code == 403


def test_foreign_origin_403_on_get_and_post():
    c = _client()
    for r in (
        c.get("/get", headers={"origin": "http://evil.example"}),
        c.post("/post", headers={"origin": "http://evil.example"}),
    ):
        assert r.status_code == 403
        assert r.json() == {"error": "origin not allowed: http://evil.example"}


def test_null_origin_403():
    r = _client().post("/post", headers={"origin": "null"})
    assert r.status_code == 403
    assert r.json() == {"error": "origin not allowed: null"}


def test_own_origin_allowed():
    c = _client()
    assert c.post("/post", headers={"origin": f"http://127.0.0.1:{PORT}"}).status_code == 200
    assert c.post("/post", headers={"origin": f"http://localhost:{PORT}"}).status_code == 200


def test_no_origin_allowed():
    assert _client().post("/post").status_code == 200


def test_dev_origin_allowed_when_given():
    assert _client().post("/post", headers={"origin": "http://localhost:5173"}).status_code == 403
    c = _client(extra=["http://localhost:5173"])
    assert c.post("/post", headers={"origin": "http://localhost:5173"}).status_code == 200


def test_check_dev_origin_accepts_loopback():
    assert check_dev_origin("http://localhost:5173") == "http://localhost:5173"
    assert check_dev_origin("http://127.0.0.1:5173") == "http://127.0.0.1:5173"


def test_check_dev_origin_refuses_remote():
    for bad in ("http://example.com:5173", "https://localhost:5173", "http://localhost:5173/", "http://localhost"):
        with pytest.raises(UserError) as e:
            check_dev_origin(bad)
        assert str(e.value) == f"--allow-origin takes a loopback origin like http://localhost:5173, not {bad}"


def test_websocket_closed():
    from starlette.websockets import WebSocketDisconnect

    with pytest.raises(WebSocketDisconnect), _client().websocket_connect("/get") as ws:
        ws.receive_text()


def _api_client(extra=()):
    async def ok(request):
        return PlainTextResponse("ok")

    routes = [Route(p, ok, methods=["GET"]) for p in ("/api/state", "/api/labels", "/api/boards", "/app")]
    app = LocalOnly(Starlette(routes=routes), allowed_hosts(PORT), allowed_origins(PORT, extra))
    return TestClient(app, base_url=f"http://127.0.0.1:{PORT}")


def test_cross_site_fetch_of_the_api_403():
    c = _api_client()
    for site in ("cross-site", "same-site"):
        r = c.get("/api/state", headers={"sec-fetch-site": site})
        assert r.status_code == 403
        assert r.json() == {"error": f"cross-site request not allowed: {site}"}
    for site in ("same-origin", "none"):
        assert c.get("/api/state", headers={"sec-fetch-site": site}).status_code == 200
    assert c.get("/api/state").status_code == 200  # no header: curl, older browsers
    assert c.get("/app", headers={"sec-fetch-site": "cross-site"}).status_code == 200  # a link to the app


def test_cross_site_fetch_from_an_allowed_dev_origin_passes():
    c = _api_client(extra=["http://localhost:5173"])
    r = c.get("/api/state", headers={"sec-fetch-site": "same-site", "origin": "http://localhost:5173"})
    assert r.status_code == 200


def test_gitlab_calling_gets_need_the_x_iss_header():
    c = _api_client()
    for path in ("/api/labels", "/api/boards"):
        r = c.get(path)  # what an <img src> on another site sends, in a browser without Sec-Fetch-Site
        assert r.status_code == 403
        assert r.json() == {"error": "this request needs the header X-Iss: 1"}
        assert c.get(path, headers={"x-iss": "1"}).status_code == 200
    assert c.get("/api/state").status_code == 200


# --host other than loopback: the port is published under another number (a container)
PUBLISHED = 10042


def test_published_port_refused_by_default():
    assert _client().get("/get", headers={"host": f"localhost:{PUBLISHED}"}).status_code == 403


def test_any_port_accepts_a_loopback_host_on_the_published_port():
    c = _client(any_port=True)
    assert c.get("/get", headers={"host": f"localhost:{PUBLISHED}"}).status_code == 200
    assert c.get("/get", headers={"host": f"127.0.0.1:{PUBLISHED}"}).status_code == 200


def test_any_port_still_refuses_foreign_hosts():
    c = _client(any_port=True)
    for host in (f"evil.example:{PUBLISHED}", "localhost", f"localhost.evil.example:{PUBLISHED}", "0.0.0.0:8765"):
        assert c.get("/get", headers={"host": host}).status_code == 403, host


def test_any_port_accepts_the_origin_of_the_host_it_was_asked_as():
    c = _client(any_port=True)
    h = {"host": f"localhost:{PUBLISHED}", "origin": f"http://localhost:{PUBLISHED}"}
    assert c.post("/post", headers=h).status_code == 200


def test_any_port_refuses_another_loopback_origin():
    c = _client(any_port=True)
    for origin in ("http://localhost:9999", f"http://127.0.0.1:{PUBLISHED}", "http://evil.example", "null"):
        r = c.post("/post", headers={"host": f"localhost:{PUBLISHED}", "origin": origin})
        assert r.status_code == 403, origin

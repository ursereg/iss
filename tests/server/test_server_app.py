import json
import logging

import pytest

pytest.importorskip("fastapi")

from fastapi.testclient import TestClient
from helpers import fm_edit
from srv_seed import API1, PORT, wait_until

import iss
from iss import ops
from iss.errors import Refused
from iss.server import app as app_mod
from iss.server.app import create_app
from iss.server.index import Index
from iss.server.jobs import SyncRunner
from iss.server.models import ConfigFile, ConfigView, IssueFull, IssueList, PendingView, SearchResponse, TodoView


def test_state(srv):
    r = srv.client.get("/api/state")
    assert r.status_code == 200
    body = r.json()
    assert body["version"] == iss.__version__
    assert body["root"] == str(srv.root)
    assert body["config_error"] is None
    assert body["frontend"] is False
    assert body["pending"] == 0
    assert body["sync"]["running"] is False
    assert body["todo_revision"] == srv.ctx.index.todo().revision
    assert {r["name"]: r["state"] for r in body["remotes"]} == {
        "a": "unknown",
        "b": "unknown",
        "hidden": "unknown",
        "me": "local",
    }


def test_issues_and_issue(srv):
    r = srv.client.get("/api/issues")
    assert r.status_code == 200
    lst = IssueList.model_validate(r.json())
    assert len(lst.issues) == 6
    assert lst.problems == []

    r = srv.client.get("/api/issue", params={"address": API1})
    assert r.status_code == 200
    full = IssueFull.model_validate(r.json())
    assert full.address == API1
    assert [c.body.strip() for c in full.comments] == ["Seen it too."]
    assert full.comments[0].author == "bob"

    r = srv.client.get("/api/issue", params={"address": f"{API1}@work/example/api"})
    assert r.status_code == 200
    assert r.json()["address"] == API1

    r = srv.client.get("/api/issue", params={"address": "a:group/api#99"})
    assert r.status_code == 404
    assert r.json()["error"]
    assert r.json()["config_error"] is False


def test_search_todo_pending_config_files(srv):
    r = srv.client.get("/api/search", params={"q": "mondays"})
    assert r.status_code == 200
    hits = SearchResponse.model_validate(r.json())
    assert [h.address for h in hits.hits] == [API1]
    assert srv.client.get("/api/search", params={"q": "e", "limit": 1}).json()["truncated"] is True

    todo = TodoView.model_validate(srv.client.get("/api/todo").json())
    assert any(line.address == API1 for line in todo.lines)

    pending = PendingView.model_validate(srv.client.get("/api/pending").json())
    assert pending.count == 0

    cfg = ConfigView.model_validate(srv.client.get("/api/config").json())
    assert cfg.error is None
    assert {r.name for r in cfg.remotes} == {"a", "b", "hidden", "me"}

    r = srv.client.get("/api/config/files")
    assert r.status_code == 200
    files = [ConfigFile.model_validate(f) for f in r.json()]
    assert files[0].path == "iss.yaml"
    assert all("secret" not in f.text for f in files)


def test_config_error_served_not_crash(seeded, tmp_path):
    cfg = seeded / "iss.yaml"
    good = cfg.read_text()
    cfg.write_text("remotes: [\n")
    app = create_app(seeded, port=PORT, watch=False, check_at_start=False, static_dir=tmp_path)
    with TestClient(app, base_url=f"http://127.0.0.1:{PORT}") as client:
        ctx = app.state.ctx
        events = []
        ctx.bus.subscribe(events.append)

        r = client.get("/api/state")
        assert r.status_code == 200
        assert r.json()["config_error"]
        assert r.json()["remotes"] == []
        r = client.get("/api/config")
        assert r.status_code == 200
        assert r.json()["error"]
        assert client.get("/api/config/files").status_code == 200
        for path in ("/api/issues", "/api/todo", "/api/pending", "/api/search?q=x"):
            r = client.get(path)
            assert r.status_code == 503, path
            assert r.json()["config_error"] is True

        cfg.write_text(good)
        ctx.rescan(reload=True)
        assert client.get("/api/issues").status_code == 200
        assert client.get("/api/state").json()["config_error"] is None
        assert [e.data for e in events if e.type == "config"] == [{"error": None}]


def test_guard_wired_on_api_and_static(srv):
    evil = {"Origin": "http://evil.example"}
    assert srv.client.get("/api/state", headers=evil).status_code == 403
    assert srv.client.get("/", headers=evil).status_code == 403
    assert srv.client.get("/api/events", headers=evil).status_code == 403
    assert srv.client.get("/api/state", headers={"Origin": "null"}).status_code == 403
    assert srv.client.get("/api/state", headers={"Host": f"evil.example:{PORT}"}).status_code == 403
    assert srv.client.get("/api/state", headers={"Origin": f"http://localhost:{PORT}"}).status_code == 200


def test_cross_site_guard_wired(srv):
    """An <img src> on another site: the right Host, no Origin; Sec-Fetch-Site in new browsers."""
    assert srv.client.get("/api/labels", headers={"Sec-Fetch-Site": "cross-site"}).status_code == 403
    for path in ("/api/labels", "/api/boards?path=group"):
        r = srv.client.get(path, headers={"X-Iss": ""})
        assert r.status_code == 403 and "X-Iss" in r.json()["error"]
    assert srv.client.get("/api/state", headers={"X-Iss": "", "Sec-Fetch-Site": "same-origin"}).status_code == 200


def test_frontend_missing_page(srv):
    r = srv.client.get("/")
    assert r.status_code == 503
    assert "npm run build" in r.text
    r = srv.client.get("/api/nope")
    assert r.status_code == 404
    assert r.json()["error"]


def test_run_op_rescans_and_publishes(srv):
    res = srv.ctx.run_op(lambda: ops.edit_issue(srv.root, API1, {"title": "X"}, origin="app"))
    assert res.entry_id
    kinds = [e.type for e in srv.events]
    assert "issues" in kinds and "log" in kinds
    assert kinds.index("issues") < kinds.index("log")
    issues = next(e for e in srv.events if e.type == "issues")
    assert [s["title"] for s in issues.data["changed"] if s["address"] == API1] == ["X"]
    log = next(e for e in srv.events if e.type == "log")
    assert log.data["entries"][-1]["id"] == res.entry_id
    assert log.data["entries"][-1]["undoable"] is None


def test_run_op_rescans_when_the_operation_fails(srv):
    path = srv.ctx.index.find(API1).path
    fm_edit(path, title="Edited by hand")

    def failing():
        raise Refused("no")

    with pytest.raises(Refused):
        srv.ctx.run_op(failing)
    issues = [e for e in srv.events if e.type == "issues"]
    assert [s["title"] for s in issues[-1].data["changed"]] == ["Edited by hand"]


def test_internal_error_is_500_json(srv, monkeypatch):
    def boom(self):
        raise RuntimeError("kaputt")

    monkeypatch.setattr(Index, "pending", boom)
    r = srv.client.get("/api/pending")
    assert r.status_code == 500
    assert r.json() == {"error": "internal error: RuntimeError: kaputt", "config_error": False, "issue": None}


def test_validation_error_is_error_body(srv):
    r = srv.client.get("/api/issue")
    assert r.status_code == 422
    assert "address" in r.json()["error"]


def test_events_route_streams_hello(srv, monkeypatch):
    """The route itself; the live stream is tested against a real server (`iss serve`)."""
    seen = {}

    async def fake_stream(bus, hello, heartbeat):
        seen.update(hello=hello, heartbeat=heartbeat)
        yield "id: 0\nevent: hello\ndata: {}\n\n"

    monkeypatch.setattr(app_mod.read, "sse_stream", fake_stream)
    r = srv.client.get("/api/events")
    assert r.status_code == 200
    assert r.headers["content-type"].startswith("text/event-stream")
    assert r.headers["cache-control"] == "no-cache"
    assert r.headers["x-accel-buffering"] == "no"
    assert "event: hello" in r.text
    assert seen["hello"] == {"server": srv.ctx.instance, "version": iss.__version__}
    assert seen["heartbeat"] == srv.ctx.heartbeat


def test_first_scan_runs_after_the_watcher_is_ready(seeded, tmp_path, monkeypatch):
    """No change made while the server starts is missed: the full scan reads the files only
    once the watcher sees changes, so a change is either read by the scan or reported."""
    seen = []
    real_load = Index.load

    def load(self):
        seen.append(app.state.ctx.watcher.ready.is_set())
        return real_load(self)

    monkeypatch.setattr(Index, "load", load)
    app = create_app(seeded, port=PORT, watch=True, debounce_ms=30, check_at_start=False, static_dir=tmp_path)
    with TestClient(app, base_url=f"http://127.0.0.1:{PORT}") as client:
        ctx = app.state.ctx
        assert seen == [True]
        fm_edit(ctx.index.find(API1).path, title="Edited while running")
        wait_until(lambda: client.get("/api/issue", params={"address": API1}).json()["title"] == "Edited while running")
        wait_until(lambda: any(s.title == "Edited while running" for s in ctx.index.summaries()))
    assert ctx.watcher is not None and ctx.watcher._thread is None  # stopped on shutdown


def test_shutdown_waits_for_running_sync(srv, monkeypatch, caplog):
    calls = []
    monkeypatch.setattr(SyncRunner, "running", property(lambda self: True))
    monkeypatch.setattr(srv.ctx.sync, "wait", lambda timeout=None: calls.append(timeout) or True)
    with caplog.at_level(logging.INFO, logger="iss.server"):
        app_mod.shutdown(srv.ctx)
    assert calls == [None]
    assert "waiting for the running sync to finish" in caplog.text


def test_srv_net_has_the_pulled_issue(srv_net):
    r = srv_net.client.get("/api/issues")
    assert [s["title"] for s in r.json()["issues"]] == ["Fix login"]


def test_check_at_start_sets_remote_states(local_env, tmp_path):
    root, _a, _b = local_env
    app = create_app(root, port=PORT, watch=False, static_dir=tmp_path)
    with TestClient(app, base_url=f"http://127.0.0.1:{PORT}") as client:

        def states():
            got = {r["name"]: r["state"] for r in client.get("/api/state").json()["remotes"]}
            return got if "unknown" not in got.values() else None

        assert wait_until(states) == {"a": "ok", "b": "ok", "hidden": "down", "me": "local"}


def test_config_change_resets_only_the_changed_remotes(srv):
    from iss.remote_ops import RemoteCheck

    srv.ctx.remotes.from_check(
        [
            RemoteCheck("a", "http://127.0.0.1:1", False, True, "17", None, None),
            RemoteCheck("b", "http://127.0.0.1:1", False, False, None, "refused", None),
        ]
    )

    def states() -> dict[str, str]:
        return {r["name"]: r["state"] for r in srv.ctx.remotes.as_list()}

    assert states() == {"a": "ok", "b": "down", "hidden": "unknown", "me": "local"}
    state = srv.root / ".sync" / "state.json"  # a sync refreshing labels: config view changes
    data = json.loads(state.read_text())
    data["labels"]["work/example/api"] = ["backend", "frontend"]
    state.write_text(json.dumps(data))
    assert srv.ctx.rescan().config
    assert states() == {"a": "ok", "b": "down", "hidden": "unknown", "me": "local"}
    cfg = srv.root / "iss.yaml"
    cfg.write_text(cfg.read_text().replace("token_env: TOK, timeout: 3}\n  b:", "token_env: TOK, timeout: 5}\n  b:"))
    assert srv.ctx.rescan().config
    assert states() == {"a": "unknown", "b": "down", "hidden": "unknown", "me": "local"}


def test_label_colour_change_is_a_config_change(srv):
    state = srv.root / ".sync" / "state.json"
    srv.ctx.rescan()
    data = json.loads(state.read_text())
    data["label_colors"] = {"work/example/api": {"backend": {"color": "#d9534f", "text_color": "#FFFFFF"}}}
    state.write_text(json.dumps(data))
    assert srv.ctx.rescan().config
    cfg = srv.client.get("/api/config").json()
    repos = {r["key"]: r for ws in cfg["workspaces"] for p in ws["projects"] for r in p["repos"]}
    assert repos["work/example/api"]["label_colors"] == {"backend": {"color": "#d9534f", "text_color": "#FFFFFF"}}

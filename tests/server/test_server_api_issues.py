import threading

import pytest

pytest.importorskip("fastapi")

from helpers import fm_edit
from srv_seed import API1, INFRA1, MGMT1

from iss import lock, oplog
from iss.server.models import BulkResponse, IssueResponse, OpResponse, PendingView, TodoView


def _path(srv, address):
    return srv.ctx.index.find(address).path


def _revision(srv, address):
    return srv.client.get("/api/issue", params={"address": address}).json()["revision"]


def test_edit_writes_logs_and_publishes(srv):
    rev = _revision(srv, API1)
    r = srv.client.post("/api/issue/edit", json={"address": API1, "revision": rev, "changes": {"title": "Fix logout"}})
    assert r.status_code == 200, r.text
    res = IssueResponse.model_validate(r.json())
    assert res.address == API1
    assert res.revision != rev
    assert res.issue is not None and res.issue.title == "Fix logout"
    assert res.issue.revision == res.revision
    assert res.entry_id is not None
    assert "title: Fix logout\n" in _path(srv, API1).read_text()
    last = oplog.read(srv.root, limit=1)[0]
    assert last.origin == "app" and last.id == res.entry_id
    changed = [s for e in srv.events if e.type == "issues" for s in e.data["changed"]]
    assert any(s["address"] == API1 and s["title"] == "Fix logout" for s in changed)


def test_edit_stale_revision_409_with_current(srv):
    before = _path(srv, API1).read_bytes()
    r = srv.client.post("/api/issue/edit", json={"address": API1, "revision": "0" * 16, "changes": {"title": "Nope"}})
    assert r.status_code == 409
    body = r.json()
    assert "changed since revision" in body["error"]
    assert body["issue"]["title"] == "Fix login"
    assert body["issue"]["revision"] == _revision(srv, API1)
    assert _path(srv, API1).read_bytes() == before


def test_edit_other_refusal_409_without_issue(srv):
    r = srv.client.post("/api/issue/edit", json={"address": API1, "changes": {"nonsense": 1}})
    assert r.status_code == 409
    assert r.json()["issue"] is None


def test_edit_waits_behind_held_lock(srv):
    rev = _revision(srv, API1)
    out = {}

    def send():
        out["r"] = srv.client.post(
            "/api/issue/edit", json={"address": API1, "revision": rev, "changes": {"title": "Waited"}}
        )

    with lock.hold(srv.root, "test"):
        t = threading.Thread(target=send)
        t.start()
        t.join(0.3)
        assert t.is_alive()
        assert "r" not in out
    t.join(5)
    assert not t.is_alive()
    assert out["r"].status_code == 200, out["r"].text
    assert out["r"].json()["issue"]["title"] == "Waited"


def test_new_on_gitlab_and_local_repo(srv):
    r = srv.client.post("/api/issue/new", json={"where": "work/example/api", "line": "Cache tokens", "body": "Why."})
    assert r.status_code == 200, r.text
    res = IssueResponse.model_validate(r.json())
    assert res.address == "a:group/api#new-cache-tokens"
    assert res.issue is not None and res.issue.new_issue and res.issue.description.strip() == "Why."

    r = srv.client.post("/api/issue/new", json={"where": "work/mgmt/mgmt", "line": "Note #x !"})
    assert r.status_code == 200, r.text
    res = IssueResponse.model_validate(r.json())
    assert res.address == "me:mgmt#3"
    assert res.issue is not None and res.issue.priority == 1 and res.issue.title == "Note"
    assert res.revision == res.issue.revision
    addresses = {i["address"] for i in srv.client.get("/api/issues").json()["issues"]}
    assert {"a:group/api#new-cache-tokens", "me:mgmt#3"} <= addresses


def test_new_unknown_repo_refused(srv):
    r = srv.client.post("/api/issue/new", json={"where": "work/nowhere", "line": "X"})
    assert r.status_code in (400, 409)
    assert r.json()["error"]


def test_delete_local_and_refuse_gitlab(srv):
    def todo_addresses():
        view = TodoView.model_validate(srv.client.get("/api/todo").json())
        return [ln.address for ln in view.lines if ln.address]

    assert MGMT1 in todo_addresses()
    path = _path(srv, MGMT1)
    r = srv.client.post("/api/issue/delete", json={"address": MGMT1})
    assert r.status_code == 200, r.text
    res = OpResponse.model_validate(r.json())
    assert res.entry_id is not None
    assert not path.exists()
    assert MGMT1 not in todo_addresses()
    assert any(e.type == "issues" and e.data["removed"] for e in srv.events)

    before = _path(srv, API1).read_bytes()
    r = srv.client.post("/api/issue/delete", json={"address": API1})
    assert r.status_code == 409
    assert "close it instead" in r.json()["error"]
    assert _path(srv, API1).read_bytes() == before


def test_bulk_partial(srv):
    fm_edit(_path(srv, INFRA1), conflict={"title": "Theirs"})
    n = len(oplog.read(srv.root))
    r = srv.client.post(
        "/api/issues/bulk", json={"addresses": [API1, MGMT1, INFRA1], "change": {"fields": {"priority": 3}}}
    )
    assert r.status_code == 200, r.text
    res = BulkResponse.model_validate(r.json())
    assert [(p.address, p.ok) for p in res.results] == [(API1, True), (MGMT1, True), (INFRA1, False)]
    assert res.results[2].reason and "conflict" in res.results[2].reason
    log = oplog.read(srv.root)
    assert len(log) == n + 1
    assert log[0].kind == "bulk" and log[0].id == res.entry_id and log[0].origin == "app"
    summaries = {i["address"]: i for i in srv.client.get("/api/issues").json()["issues"]}
    assert summaries[API1]["priority"] == 3 and summaries[MGMT1]["priority"] == 3


def test_apply_list_edits(srv):
    todo = srv.root / "TODO.md"
    todo.write_text(todo.read_text().replace(") Fix login #doing", ") Fix login today #doing"))
    srv.ctx.rescan()
    assert PendingView.model_validate(srv.client.get("/api/pending").json()).count == 1

    r = srv.client.post("/api/apply-list-edits")
    assert r.status_code == 200, r.text
    OpResponse.model_validate(r.json())
    assert "title: Fix login today\n" in _path(srv, API1).read_text()
    assert srv.client.get("/api/pending").json()["count"] == 0
    assert any(e.origin == "external" for e in oplog.read(srv.root, limit=3))


def test_bad_body_422(srv):
    r = srv.client.post("/api/issue/edit", json={"changes": {"title": "X"}})
    assert r.status_code == 422
    assert "address" in r.json()["error"]
    assert srv.client.post("/api/issues/bulk", json={"addresses": [API1]}).status_code == 422


def test_resolve_endpoint_and_candidates_in_error_bodies(srv):
    from test_server_index import _map_twice

    both = _map_twice(srv.root)
    srv.ctx.rescan(reload=True)
    r = srv.client.get("/api/resolve", params={"q": API1})
    assert r.status_code == 200 and r.json() == {"address": None, "candidates": both}
    r = srv.client.get("/api/resolve", params={"q": "mgmt#1"})
    assert r.json() == {"address": MGMT1, "candidates": []}
    r = srv.client.get("/api/resolve", params={"q": "api#99"})
    assert r.status_code == 404 and "candidates" not in r.json()
    r = srv.client.get("/api/issue", params={"address": API1})
    assert r.status_code == 409 and r.json()["candidates"] == both
    r = srv.client.post("/api/issue/edit", json={"address": API1, "changes": {"priority": 1}})
    assert r.status_code == 409 and r.json()["candidates"] == both
    r = srv.client.post("/api/todo/add", json={"address": API1})
    assert r.status_code == 409 and r.json()["candidates"] == both


def test_numbering_a_hand_made_local_file_publishes_the_rename(srv):
    from srv_seed import MGMT2

    (srv.root / "work" / "mgmt" / "mgmt" / "new-idea.md").write_text("---\ntitle: Idea\n---\n")
    srv.ctx.rescan()
    r = srv.client.post("/api/issue/edit", json={"address": MGMT2, "changes": {"priority": 1}})
    assert r.status_code == 200, r.text
    assert r.json()["renamed"] == {"me:mgmt#new-idea": "me:mgmt#3"}
    (ev,) = [e for e in srv.events if e.type == "renamed"]
    assert ev.data == {"renamed": {"me:mgmt#new-idea": "me:mgmt#3"}}
    assert srv.client.get("/api/issue", params={"address": "me:mgmt#3"}).status_code == 200
    r = srv.client.post("/api/issue/edit", json={"address": MGMT2, "changes": {"priority": 2}})
    assert r.json()["renamed"] == {}
    assert len([e for e in srv.events if e.type == "renamed"]) == 1


def test_a_watcher_scan_during_a_renaming_write_waits_for_its_rename(srv, monkeypatch):
    """A watcher scan between a write's file moves and the write's own rescan would publish the
    old address as removed before `renamed`, and a client would refetch it (404)."""
    from srv_seed import MGMT2

    from iss import ops

    (srv.root / "work" / "mgmt" / "mgmt" / "new-idea.md").write_text("---\ntitle: Idea\n---\n")
    srv.ctx.rescan()
    edit = ops.edit_issue

    def edit_then_watcher_scans(*args, **kwargs):
        res = edit(*args, **kwargs)
        watcher = threading.Thread(target=srv.ctx.rescan)
        watcher.start()
        watcher.join(0.3)  # what it publishes, if it can publish now
        return res

    monkeypatch.setattr(ops, "edit_issue", edit_then_watcher_scans)
    r = srv.client.post("/api/issue/edit", json={"address": MGMT2, "changes": {"priority": 1}})
    assert r.status_code == 200, r.text
    assert r.json()["renamed"] == {"me:mgmt#new-idea": "me:mgmt#3"}
    gone = [
        i
        for i, e in enumerate(srv.events)
        if e.type == "issues" and any(x["address"] == "me:mgmt#new-idea" for x in e.data["removed"])
    ]
    (renamed,) = [i for i, e in enumerate(srv.events) if e.type == "renamed"]
    assert gone and renamed < gone[0]


def test_bulk_with_plain_tasks_one_entry_one_undo(srv):
    todo = srv.client.get("/api/todo").json()
    task = next(ln for ln in todo["lines"] if ln["kind"] == "task")
    before = (srv.root / "TODO.md").read_bytes()
    body = {
        "addresses": [MGMT1],
        "todo_lines": [task["index"]],
        "todo_revision": todo["revision"],
        "change": {"fields": {"closed": True}},
    }
    r = srv.client.post("/api/issues/bulk", json=body)
    assert r.status_code == 200, r.text
    res = BulkResponse.model_validate(r.json())
    assert [(p.address, p.line, p.ok) for p in res.results] == [("", task["index"], True), (MGMT1, None, True)]
    lines = srv.client.get("/api/todo").json()["lines"]
    assert lines[task["index"]]["struck"] is True
    log = oplog.read(srv.root)
    assert log[0].id == res.entry_id and log[0].kind == "bulk" and log[0].todo_diff
    r = srv.client.post("/api/undo", json={"entry_id": res.entry_id})
    assert r.status_code == 200, r.text
    assert (srv.root / "TODO.md").read_bytes() == before
    # a stale TODO revision: refused, nothing written
    r = srv.client.post("/api/issues/bulk", json={**body, "todo_revision": "0" * 16})
    assert r.status_code == 409 and "TODO.md changed" in r.json()["error"]
    assert (srv.root / "TODO.md").read_bytes() == before

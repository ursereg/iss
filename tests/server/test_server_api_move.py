"""`POST /api/issue/move`: moving a local issue to another local repo through the app, and the
compact list's `checklist` progress."""

import pytest

pytest.importorskip("fastapi")

from srv_seed import API1, MGMT1

from iss import oplog
from iss.server.models import IssueResponse, LogPage, OpResponse

NEW = "me:notes#1"


@pytest.fixture
def lab(srv):
    """A second workspace with the local repo `me:notes` (no issues, no folder yet)."""
    (srv.root / "lab").mkdir()
    (srv.root / "lab" / "workspace.yaml").write_text('columns: {todo: "status::todo", doing: "status::doing"}\n')
    (srv.root / "lab" / "proj").mkdir()
    (srv.root / "lab" / "proj" / "project.yaml").write_text("repos:\n  notes: me:notes\n")
    srv.ctx.rescan()
    return srv


def _path(srv, address):
    return srv.ctx.index.find(address).path


def _revision(srv, address):
    return srv.client.get("/api/issue", params={"address": address}).json()["revision"]


def _move(srv, address, to, revision=None):
    return srv.client.post("/api/issue/move", json={"address": address, "to": to, "revision": revision})


def test_move_returns_new_issue_and_publishes_rename(lab):
    srv = lab
    rev = _revision(srv, MGMT1)
    seen = len(srv.events)
    r = _move(srv, MGMT1, "lab/proj/notes", rev)
    assert r.status_code == 200, r.text
    res = IssueResponse.model_validate(r.json())
    assert res.address == NEW
    assert res.issue is not None and res.issue.address == NEW and res.issue.title == "Review on-call"
    assert res.revision and res.issue.revision == res.revision
    assert res.renamed == {MGMT1: NEW}
    (ev,) = [e for e in srv.events if e.type == "renamed"]
    assert ev.data == {"renamed": {MGMT1: NEW}}
    # the rename goes out before the rescan's issue list, which no longer has the old address
    types = [e.type for e in srv.events[seen:]]
    assert types.index("renamed") < types.index("issues") < types.index("lists")
    assert srv.client.get("/api/issue", params={"address": MGMT1}).status_code == 404
    lines = srv.client.get("/api/todo").json()["lines"]
    (line,) = [l for l in lines if l["kind"] == "issue" and l["title"] == "Review on-call"]
    assert line["heading"] == "Now" and line["address"] == NEW


def test_move_stale_revision_409(lab):
    srv = lab
    before = _path(srv, MGMT1).read_bytes()
    r = _move(srv, MGMT1, "lab/proj/notes", "0" * 16)
    assert r.status_code == 409
    assert "changed since revision" in r.json()["error"]
    assert _path(srv, MGMT1).read_bytes() == before
    assert not (srv.root / "lab" / "proj" / "notes").exists()


def test_move_gitlab_issue_409(lab):
    srv = lab
    before = _path(srv, API1).read_bytes()
    r = _move(srv, API1, "lab/proj/notes")
    assert r.status_code == 409
    assert "only local issues can be moved" in r.json()["error"]
    assert _path(srv, API1).read_bytes() == before


def test_move_unknown_repo_400(lab):
    srv = lab
    r = _move(srv, MGMT1, "lab/proj/nope")
    assert r.status_code == 400
    assert r.json()["error"] == "no repo lab/proj/nope"
    assert srv.ctx.index.find(MGMT1).path.exists()


def test_move_logged_and_undoable(lab):
    srv = lab
    res = IssueResponse.model_validate(_move(srv, MGMT1, "lab/proj/notes").json())
    page = LogPage.model_validate(srv.client.get("/api/log").json())
    newest = page.entries[0]
    assert newest.id == res.entry_id
    assert newest.kind == "move" and newest.undoable is True
    r = srv.client.post("/api/undo", json={"entry_id": res.entry_id})
    assert r.status_code == 200, r.text
    body = OpResponse.model_validate(r.json())
    assert body.renamed == {NEW: MGMT1}
    assert srv.client.get("/api/issue", params={"address": MGMT1}).status_code == 200
    assert srv.client.get("/api/issue", params={"address": NEW}).status_code == 404
    assert oplog.read(srv.root, limit=1)[0].kind == "undo"


def test_issue_list_has_checklist(srv):
    r = srv.client.post("/api/issue/edit", json={"address": MGMT1, "changes": {"description": "- [x] a\n- [ ] b"}})
    assert r.status_code == 200, r.text
    summaries = {i["address"]: i for i in srv.client.get("/api/issues").json()["issues"]}
    assert summaries[MGMT1]["checklist"] == [1, 2]
    assert all(s["checklist"] is None for a, s in summaries.items() if a != MGMT1)

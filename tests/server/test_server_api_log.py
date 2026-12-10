import math

import pytest

pytest.importorskip("fastapi")

from helpers import fm_edit, issue_file
from srv_seed import API1, API2

from iss import ops, remote_ops
from iss.issuefile import read_local
from iss.server.models import ConflictView, IssueResponse, LogPage, OpResponse

ADDR = "a:group/api#1"


def _page(srv, **params) -> LogPage:
    r = srv.client.get("/api/log", params=params)
    assert r.status_code == 200, r.text
    return LogPage.model_validate(r.json())


def test_log_paging_and_filters(srv):
    first = _page(srv, limit=2)
    assert len(first.entries) == 2
    assert first.next_before == first.entries[-1].id
    second = _page(srv, limit=2, before=first.next_before)
    assert second.entries
    assert not {e.id for e in first.entries} & {e.id for e in second.entries}

    sync = _page(srv, filter="sync")
    assert sync.entries
    assert all(e.kind in {"sync-push", "sync-pull", "conflict", "skipped"} for e in sync.entries)

    mine = _page(srv, filter="issue", address=API2)
    assert any(e.kind == "edit" and API2 in e.addresses for e in mine.entries)

    r = srv.client.get("/api/log", params={"filter": "issue"})
    assert r.status_code == 400
    assert "address" in r.json()["error"]
    assert srv.client.get("/api/log", params={"limit": 0}).status_code == 422
    assert srv.client.get("/api/log", params={"limit": 501}).status_code == 422


def test_log_undoable_flags_and_undo(srv):
    path = srv.ctx.index.find(API1).path

    def title() -> str:
        rec = read_local(path, srv.ctx.index.find(API1).repo.ws).rec
        assert rec is not None
        return rec["title"]

    old_title = title()
    res = srv.ctx.run_op(lambda: ops.edit_issue(srv.root, API1, {"title": "Fixed title"}, origin="app", wait=math.inf))
    assert res.entry_id is not None

    entries = _page(srv).entries
    newest = entries[0]
    assert newest.id == res.entry_id
    assert newest.undoable is True and newest.undo_refusal is None
    pull = next(e for e in entries if e.kind == "sync-pull")
    assert pull.undoable is False and pull.undo_refusal

    r = srv.client.post("/api/undo", json={"entry_id": res.entry_id})
    assert r.status_code == 200, r.text
    body = OpResponse.model_validate(r.json())
    assert body.entry_id is not None and body.report
    assert title() == old_title

    entries = {e.id: e for e in _page(srv).entries}
    assert entries[res.entry_id].undoable is False
    assert entries[res.entry_id].undo_refusal == "already undone"
    assert entries[body.entry_id].kind == "undo"
    assert entries[body.entry_id].undoable is False

    again = srv.client.post("/api/undo", json={"entry_id": res.entry_id})
    assert again.status_code == 409


def test_conflicts_list_and_resolve(srv_net, local_env):
    srv = srv_net
    root, a, _b = local_env
    assert srv.client.get("/api/conflicts").json() == []
    fm_edit(issue_file(root, "api", 1), title="Fix login (local)")
    a.edit("group/api", 1, title="Fix login (remote)")
    remote_ops.sync(root, push=True, remotes=["a"])
    srv.ctx.rescan(reload=True)

    r = srv.client.get("/api/conflicts")
    assert r.status_code == 200, r.text
    found = [ConflictView.model_validate(c) for c in r.json()]
    assert len(found) == 1
    c = found[0]
    assert c.address == ADDR
    assert c.fields[0].field == "title"
    assert (c.fields[0].mine, c.fields[0].theirs) == ("Fix login (local)", "Fix login (remote)")

    stale = srv.client.post(
        "/api/issue/resolve", json={"address": ADDR, "field": "title", "take": "theirs", "revision": "stale"}
    )
    assert stale.status_code == 409

    r = srv.client.post(
        "/api/issue/resolve", json={"address": ADDR, "field": "title", "take": "theirs", "revision": c.revision}
    )
    assert r.status_code == 200, r.text
    body = IssueResponse.model_validate(r.json())
    assert body.address == ADDR
    assert body.issue is not None and body.issue.title == "Fix login (remote)" and body.issue.conflict is False
    assert body.revision == body.issue.revision

    assert srv.client.get("/api/conflicts").json() == []
    issues = {i["address"]: i for i in srv.client.get("/api/issues").json()["issues"]}
    assert issues[ADDR]["conflict"] is False
    newest = _page(srv, limit=1).entries[0]
    assert newest.id == body.entry_id
    assert newest.kind == "conflict" and newest.undoable is False

import pytest

pytest.importorskip("fastapi")

from srv_seed import INFRA1, MGMT1


def _todo(srv) -> dict:
    r = srv.client.get("/api/todo")
    assert r.status_code == 200
    return r.json()


def _post(srv, verb: str, body: dict, status: int = 200) -> dict:
    r = srv.client.post(f"/api/todo/{verb}", json=body)
    assert r.status_code == status, r.text
    return r.json()


def _line(todo: dict, **match) -> dict:
    found = [ln for ln in todo["lines"] if all(ln.get(k) == v for k, v in match.items())]
    assert len(found) == 1, (match, todo["lines"])
    return found[0]


def _headings(todo: dict) -> list[str]:
    return [ln["heading"] for ln in todo["lines"] if ln["kind"] == "heading"]


def test_add_then_issue_shows_heading(srv):
    rev = _todo(srv)["revision"]
    body = _post(srv, "add", {"address": INFRA1, "heading": "Later", "revision": rev})
    line = _line(body["todo"], address=INFRA1)
    assert line["heading"] == "Later"
    assert body["entry_id"]
    assert body["report"]
    assert body["todo"]["revision"] != rev
    issues = {s["address"]: s for s in srv.client.get("/api/issues").json()["issues"]}
    assert issues[INFRA1]["todo_heading"] == "Later"


def test_move_remove_headings(srv):
    todo = _todo(srv)
    rev = todo["revision"]
    line = _line(todo, address=MGMT1)["index"]

    todo = _post(srv, "move", {"line": line, "heading": "Later", "revision": rev})["todo"]
    assert _line(todo, address=MGMT1)["heading"] == "Later"

    todo = _post(srv, "rename-heading", {"name": "Later", "new": "Soon", "revision": todo["revision"]})["todo"]
    assert _headings(todo) == ["Now", "Soon"]
    assert _line(todo, address=MGMT1)["heading"] == "Soon"

    todo = _post(srv, "add-heading", {"name": "Done", "before": "Soon", "revision": todo["revision"]})["todo"]
    assert _headings(todo) == ["Now", "Done", "Soon"]

    todo = _post(srv, "remove-heading", {"name": "Done", "before": "ignored", "revision": todo["revision"]})["todo"]
    assert _headings(todo) == ["Now", "Soon"]

    line = _line(todo, address=MGMT1)["index"]
    todo = _post(srv, "remove", {"line": line, "revision": todo["revision"]})["todo"]
    assert not [ln for ln in todo["lines"] if ln["address"] == MGMT1]
    assert _todo(srv) == todo


def test_task_add_and_edit(srv):
    rev = _todo(srv)["revision"]
    todo = _post(srv, "add-task", {"text": "buy milk !", "revision": rev})["todo"]
    line = _line(todo, kind="task", title="buy milk")
    assert line["priority"] == 1
    body = _post(
        srv, "edit-task", {"line": line["index"], "mark": "/", "due": "2026-12-24", "revision": todo["revision"]}
    )
    edited = body["todo"]["lines"][line["index"]]
    assert edited["text"] == "- [/] buy milk ! [2026-12-24]"
    assert edited["mark"] == "/"
    assert edited["due"] == "2026-12-24"


def test_task_to_local_issue(srv):
    todo = _todo(srv)
    line = _line(todo, kind="task", title="call bob")
    body = _post(srv, "task-to-issue", {"line": line["index"], "repo": "work/mgmt/mgmt", "revision": todo["revision"]})
    new = body["todo"]["lines"][line["index"]]
    assert new["kind"] == "issue"
    assert new["address"] == "me:mgmt#3"
    assert new["heading"] == "Later"
    assert body["entry_id"]
    issue = srv.client.get("/api/issue", params={"address": "me:mgmt#3"}).json()
    assert "phone" in issue["tags"]


def test_task_to_gitlab_repo_refused(srv):
    todo = _todo(srv)
    before = (srv.root / "TODO.md").read_bytes()
    line = _line(todo, kind="task", title="call bob")
    body = _post(
        srv,
        "task-to-issue",
        {"line": line["index"], "repo": "work/example/api", "revision": todo["revision"]},
        status=409,
    )
    assert "local" in body["error"]
    assert (srv.root / "TODO.md").read_bytes() == before


def test_stale_todo_revision_409(srv):
    rev = _todo(srv)["revision"]
    _post(srv, "add-heading", {"name": "Someday", "revision": rev})
    before = (srv.root / "TODO.md").read_bytes()
    body = _post(srv, "add-task", {"text": "too late", "revision": rev}, status=409)
    assert "changed" in body["error"]
    assert (srv.root / "TODO.md").read_bytes() == before

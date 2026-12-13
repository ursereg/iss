import math

import pytest

pytest.importorskip("fastapi")

from srv_seed import wait_until

from iss import lock, oplog, ops

API1 = "a:group/api#1"


def _sync_done(srv) -> dict:
    """The sync state once no sync runs."""
    wait_until(lambda: not srv.client.get("/api/sync").json()["running"], 15)
    return srv.client.get("/api/sync").json()


def _summary(srv, address: str) -> dict:
    return next(s for s in srv.client.get("/api/issues").json()["issues"] if s["address"] == address)


def test_sync_pushes_and_reports(srv_net, local_env):
    srv, (_, fake, _) = srv_net, local_env
    # the edit goes through the stage 1 operation, as the edit route (Task 13) does
    srv.ctx.run_op(
        lambda: ops.edit_issue(srv.root, API1, {"title": "Fix login on Mondays"}, origin="app", wait=math.inf)
    )
    assert _summary(srv, API1)["unpushed"] == ["title"]

    r = srv.client.post("/api/sync", json={})
    assert r.status_code == 202
    assert r.json()["running"] is True
    last = _sync_done(srv)["last"]
    assert last["ok"] is True and last["entry_id"]
    assert any(e.get("address") == API1 for e in last["report"])
    assert fake.issue("group/api", 1)["title"] == "Fix login on Mondays"
    assert _summary(srv, API1)["unpushed"] == []
    syncs = [e.data for e in srv.events if e.type == "sync"]
    assert any(d["progress"] for d in syncs)
    assert syncs[-1]["running"] is False


def test_second_sync_start_is_409(srv_net):
    srv = srv_net
    with lock.hold(srv.root, "test"):
        r1 = srv.client.post("/api/sync", json={"push": False, "remotes": ["a"]})
        assert r1.status_code == 202
        r2 = srv.client.post("/api/sync", json={})
        assert r2.status_code == 409
        assert "already running" in r2.json()["error"]
        assert srv.client.get("/api/sync").json()["running"] is True
    assert _sync_done(srv)["last"]["ok"] is True


def test_dry_run_writes_nothing(srv_net):
    srv = srv_net
    before = len(oplog.read(srv.root))
    assert srv.client.post("/api/sync", json={"dry_run": True, "remotes": ["a"]}).status_code == 202
    last = _sync_done(srv)["last"]
    assert last["ok"] is True
    assert last["entry_id"] is None
    assert last["params"]["dry_run"] is True
    assert len(oplog.read(srv.root)) == before


def test_sync_bad_request_is_422(srv_net):
    r = srv_net.client.post("/api/sync", json={"new_labels": "everywhere"})
    assert r.status_code == 422


def test_check_and_remote_states(srv_net):
    srv = srv_net
    r = srv.client.post("/api/check")
    assert r.status_code == 200
    checks = {c["name"]: c for c in r.json()}
    assert checks["hidden"]["ok"] is False and checks["hidden"]["error"]
    assert checks["a"]["ok"] is True
    assert checks["me"]["local"] is True
    states = {s["name"]: s for s in srv.client.get("/api/remotes").json()}
    assert states["hidden"]["state"] == "down"
    assert states["a"]["state"] == "ok"
    assert states["me"]["state"] == "local"
    assert all("token" not in k for s in states.values() for k in s)
    remotes_events = [e.data for e in srv.events if e.type == "remotes"]
    assert remotes_events
    assert {s["name"]: s["state"] for s in remotes_events[-1]["remotes"]}["hidden"] == "down"


def test_labels_and_create_group(srv_net, local_env):
    srv, (_, fake, _) = srv_net, local_env
    r = srv.client.get("/api/labels", params={"remote": "a"})
    assert r.status_code == 200
    repos = {x["repo"]: x for x in r.json()["repos"]}
    api = repos["work/example/api"]
    missing = api["missing"]
    assert "status::todo" in missing
    assert missing and api["created"] == []
    assert not any(k.startswith("work/second") for k in repos)  # only remote a

    r = srv.client.post("/api/labels/create-group", json={"remote": "a"})
    assert r.status_code == 200
    api = {x["repo"]: x for x in r.json()["repos"]}["work/example/api"]
    assert api["created"] == missing
    assert set(missing) <= fake.labels[("groups", "group")]
    assert any("created group label" in e["msg"] for e in r.json()["report"])
    again = {x["repo"]: x for x in srv.client.get("/api/labels", params={"remote": "a"}).json()["repos"]}
    assert again["work/example/api"]["missing"] == []


def test_labels_unknown_workspace_is_400(srv_net):
    r = srv_net.client.get("/api/labels", params={"workspace": "nope"})
    assert r.status_code == 400


def test_boards(srv_net, local_env):
    srv, (_, fake, _) = srv_net, local_env

    def lst(name, pos):
        return {"id": pos, "label": {"name": name}, "position": pos}

    fake.boards[("groups", "group")] = [
        {"id": 7, "name": "Dev", "hide_backlog_list": False, "lists": [lst("status::doing", 1), lst("To Do", 0)]}
    ]
    r = srv.client.get("/api/boards", params={"path": "group", "remote": "a"})
    assert r.status_code == 200
    body = r.json()
    assert body["kind"] == "group" and body["path"] == "group"
    (board,) = body["boards"]
    assert board["name"] == "Dev" and board["id"] == 7
    assert board["columns"] == {"open": None, "to_do": "To Do", "doing": "status::doing"}


def test_boards_answers_with_broken_workspace(srv_net, local_env):
    srv, (_, fake, _) = srv_net, local_env
    fake.boards[("groups", "group")] = []
    (srv.root / "work" / "workspace.yaml").write_text("columns: [unclosed\n")
    srv.ctx.rescan(reload=True)
    assert srv.client.get("/api/issues").status_code == 503
    r = srv.client.get("/api/boards", params={"path": "group", "remote": "a"})
    assert r.status_code == 200 and r.json()["boards"] == []


def test_boards_local_remote_is_400(srv_net):
    r = srv_net.client.get("/api/boards", params={"path": "mgmt", "remote": "me"})
    assert r.status_code == 400
    assert "local remote" in r.json()["error"]


def test_sync_publishes_the_renames(srv_net):
    srv = srv_net
    r = srv.client.post("/api/issue/new", json={"where": "work/example/api", "line": "Write docs"})
    assert r.json()["address"] == "a:group/api#new-write-docs"
    assert srv.client.post("/api/sync", json={"remotes": ["a"]}).status_code == 202
    last = _sync_done(srv)["last"]
    assert last["ok"] is True and last["renames"] == {"a:group/api#new-write-docs": "a:group/api#2"}
    (ev,) = [e for e in srv.events if e.type == "renamed"]
    assert ev.data == {"renamed": {"a:group/api#new-write-docs": "a:group/api#2"}}
    final = [i for i, e in enumerate(srv.events) if e.type == "sync"][-1]
    assert srv.events.index(ev) < final  # the issue is in the index before the sync says it is done


def test_issue_list_carries_assignees(srv_net, local_env):
    srv, (_, fake, _) = srv_net, local_env
    assert _summary(srv, API1)["assignees"] == []
    fake.assign("group/api", 1, "jdoe", "max")
    assert srv.client.post("/api/sync", json={"push": False, "remotes": ["a"]}).status_code == 202
    assert _sync_done(srv)["last"]["ok"] is True
    r = srv.client.post("/api/issue/new", json={"where": "work/mgmt/mgmt", "line": "Local note"})
    assert r.status_code == 200, r.text
    issues = srv.client.get("/api/issues").json()["issues"]
    by = {s["address"]: s for s in issues}
    assert by[API1]["assignees"] == ["jdoe", "max"]
    local = [s for s in issues if s["local"]]
    assert local and all(s["assignees"] == [] for s in local)
    full = srv.client.get("/api/issue", params={"address": API1}).json()
    assert full["assignees"] == ["jdoe", "max"]

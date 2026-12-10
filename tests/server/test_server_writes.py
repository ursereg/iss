"""Writes queue in arrival order behind the lock, without holding request threads, and an edit
costs the index only what changed (review findings 1-3)."""

import inspect
import json
import os
import threading
import time
from pathlib import Path

import pytest

pytest.importorskip("fastapi")

from srv_seed import MGMT1, MGMT2

import iss.issuefile
from iss import lock, ops
from iss.server import index as index_mod
from iss.server.context import get_ctx
from iss.server.index import Index
from iss.server.routes import issues as issues_routes


def _app_edits(root: Path) -> list[str]:
    out = []
    for line in (root / ".sync" / "oplog.jsonl").read_text().splitlines():
        e = json.loads(line)
        if e["kind"] == "edit" and e["origin"] == "app":
            out.append(e["targets"][0]["fields"]["title"]["new"])
    return out


def test_queued_edits_apply_in_arrival_order(srv):
    threads = []
    with lock.hold(srv.root, "test sync"):
        for i in range(8):
            t = threading.Thread(
                target=srv.client.post,
                args=("/api/issue/edit",),
                kwargs={"json": {"address": MGMT1, "changes": {"title": f"T{i}"}}},
            )
            t.start()
            threads.append(t)
            time.sleep(0.1)
        time.sleep(0.3)
    for t in threads:
        t.join(30)
    assert _app_edits(srv.root) == [f"T{i}" for i in range(8)]
    assert srv.client.get("/api/issue", params={"address": MGMT1}).json()["title"] == "T7"


def test_waiting_writes_do_not_block_reads(srv):
    """More queued writes than FastAPI's thread pool (40) has threads; reads still answer."""
    writers: list[threading.Thread] = []
    answers: dict[str, int] = {}

    def read() -> None:
        for path in ("/api/state", "/api/issues", "/api/todo"):
            answers[path] = srv.client.get(path).status_code

    with lock.hold(srv.root, "test sync"):
        for i in range(45):
            t = threading.Thread(
                target=srv.client.post,
                args=("/api/issue/edit",),
                kwargs={"json": {"address": MGMT2, "changes": {"title": f"W{i}"}}},
            )
            t.start()
            writers.append(t)
        time.sleep(1.0)
        reader = threading.Thread(target=read)
        reader.start()
        reader.join(10)
        done = not reader.is_alive()
    reader.join(60)
    for t in writers:
        t.join(60)
    assert done, "reads waited on the queued writes"
    assert inspect.iscoroutinefunction(get_ctx)  # /api/events needs no pool thread either
    assert answers == {"/api/state": 200, "/api/issues": 200, "/api/todo": 200}
    assert sorted(_app_edits(srv.root)) == sorted(f"W{i}" for i in range(45))  # sent all at once


# ---------------------------------------------------------------- index cost of a write

N_GENERATED = 300


def _generate(root: Path, n: int = N_GENERATED) -> None:
    src = next((root / "work" / "mgmt" / "mgmt").glob("2-*.md")).read_text()
    assert "iid: 2" in src
    for i in range(3, n + 3):
        (root / "work" / "mgmt" / "mgmt" / f"{i}-t.md").write_text(src.replace("iid: 2", f"iid: {i}"))
    ops.refresh(root)


@pytest.fixture
def parses(monkeypatch):
    """Counts issue-file parses (the index's own and those of the stage 1 helpers it calls)."""
    calls: list[Path] = []

    def counting(real):
        def f(path, ws):
            calls.append(path)
            return real(path, ws)

        return f

    monkeypatch.setattr(index_mod, "read_local", counting(index_mod.read_local))
    monkeypatch.setattr(iss.issuefile, "read_local", counting(iss.issuefile.read_local))
    return calls


def test_scan_after_an_edit_parses_only_the_changed_file(seeded, parses):
    _generate(seeded)
    idx = Index(seeded)
    idx.load()
    ops.edit_issue(seeded, "me:mgmt#7", {"priority": 3}, origin="app")  # also saves state.json and the lists
    parses.clear()
    t = time.perf_counter()
    ch = idx.scan()
    took = time.perf_counter() - t
    assert [s.address for s in ch.changed] == ["me:mgmt#7"]
    assert [p.name for p in parses] == ["7-t.md"]
    assert idx.pending().count == 0
    assert took < 0.5, f"scan took {took:.2f}s"


def test_state_json_change_reparses_nothing(seeded, parses):
    idx = Index(seeded)
    idx.load()
    state = seeded / ".sync" / "state.json"
    data = json.loads(state.read_text())
    data["labels"]["work/example/api"] = ["backend", "frontend"]
    state.write_text(json.dumps(data))
    parses.clear()
    ch = idx.scan()
    assert parses == []
    assert ch.config  # labels are part of the config view
    assert idx.root().state.labels["work/example/api"] == ["backend", "frontend"]
    os.utime(state)
    assert idx.scan().empty


def test_board_line_moved_under_another_heading_is_pending(seeded):
    idx = Index(seeded)
    idx.load()
    board = seeded / "work" / "BOARD.md"
    lines = board.read_text().splitlines()
    i = next(n for n, ln in enumerate(lines) if "api#1" in ln)
    line = lines.pop(i)
    j = lines.index("## todo") + 1
    lines.insert(j, line)
    board.write_text("\n".join(lines) + "\n")
    ch = idx.scan()
    assert ch.lists
    assert idx.pending().addresses == ["a:group/api#1"]


def test_edit_round_trip_server_cost(seeded, tmp_path, monkeypatch):
    """The API round trip of one edit over 300 issues, minus the stage 1 operation itself."""
    from fastapi.testclient import TestClient
    from srv_seed import PORT

    from iss.server.app import create_app

    _generate(seeded)
    op_time: list[float] = []
    real_edit = ops.edit_issue

    def timed_edit(*a, **kw):
        t = time.perf_counter()
        try:
            return real_edit(*a, **kw)
        finally:
            op_time.append(time.perf_counter() - t)

    monkeypatch.setattr(issues_routes.ops, "edit_issue", timed_edit)
    static = tmp_path / "static"
    static.mkdir()
    app = create_app(seeded, port=PORT, watch=False, check_at_start=False, static_dir=static)
    with TestClient(app, base_url=f"http://127.0.0.1:{PORT}") as client:
        costs = []
        for p in (1, 2, 3):
            t = time.perf_counter()
            r = client.post("/api/issue/edit", json={"address": "me:mgmt#5", "changes": {"priority": p}})
            costs.append(time.perf_counter() - t - op_time[-1])
            assert r.status_code == 200
            assert r.json()["issue"]["priority"] == p
    assert min(costs) < 0.4, f"server cost per edit: {[round(c, 2) for c in costs]}"


def test_broken_state_json_is_a_config_error_until_fixed(seeded):
    idx = Index(seeded)
    idx.load()
    state = seeded / ".sync" / "state.json"
    good = state.read_text()
    state.write_text("{not json")
    assert idx.scan().config
    assert idx.config_error
    state.write_text(good)
    ch = idx.scan()
    assert ch.config and idx.config_error is None
    assert len(idx.summaries()) == 6

import json
import threading

import pytest

pytest.importorskip("fastapi")

from iss import lock, remote_ops
from iss.config import Root
from iss.server.jobs import Busy, RemoteStates, SyncOutcome, SyncParams, SyncRunner


class Recorder:
    def __init__(self):
        self.events: list[tuple[str, dict]] = []
        self.outcomes: list[SyncOutcome] = []
        self._lock = threading.Lock()

    def publish(self, kind: str, data: dict) -> None:
        with self._lock:
            self.events.append((kind, data))

    def after(self, outcome: SyncOutcome) -> None:
        self.outcomes.append(outcome)


@pytest.fixture
def jobs_env(local_env):
    root, a, b = local_env
    a.add_issue("group/api", "Fix login", "Login fails.", labels=["status::doing"])
    return root, a, b


def test_runner_pull_publishes_progress_and_outcome(jobs_env):
    root, _, _ = jobs_env
    rec = Recorder()
    runner = SyncRunner(root, rec.publish, rec.after)
    state = runner.start(SyncParams(push=False))
    assert state["running"] is True
    assert runner.wait(10)
    types = [k for k, _ in rec.events]
    assert types and set(types) == {"sync"}
    assert rec.events[0][1]["running"] is True
    assert any((d["progress"] or {}).get("phase") == "repo" for _, d in rec.events)
    final = rec.events[-1][1]
    assert final["running"] is False
    assert final["progress"] is None
    assert final["last"]["ok"] is True
    assert final["last"]["entry_id"]
    assert final["last"]["params"]["push"] is False
    assert len(rec.outcomes) == 1
    assert rec.outcomes[0].ok and rec.outcomes[0].entry_id == final["last"]["entry_id"]
    assert not runner.running
    json.dumps(final)  # the state goes out as JSON


def test_runner_busy_while_running(jobs_env):
    root, _, _ = jobs_env
    rec = Recorder()
    runner = SyncRunner(root, rec.publish, rec.after)
    with lock.hold(root, "test"):
        runner.start(SyncParams(push=False))
        assert runner.running
        with pytest.raises(Busy, match="a sync is already running"):
            runner.start(SyncParams())
    assert runner.wait(5)
    assert not runner.running
    assert rec.outcomes[0].ok


def test_runner_error_captured(jobs_env):
    root, _, _ = jobs_env
    rec = Recorder()
    runner = SyncRunner(root, rec.publish, rec.after)
    runner.start(SyncParams(push=False, workspaces=["nope"]))
    assert runner.wait(5)
    last = runner.as_dict()["last"]
    assert last["ok"] is False
    assert "nope" in last["error"]
    assert rec.outcomes[0].ok is False
    assert rec.events[-1][1]["running"] is False


def test_runner_wait_for_running_sync(jobs_env):
    root, _, _ = jobs_env
    rec = Recorder()
    runner = SyncRunner(root, rec.publish, rec.after)
    assert runner.wait(0.05)  # nothing running
    with lock.hold(root, "test"):
        runner.start(SyncParams(push=False))
        assert runner.wait(0.05) is False
    assert runner.wait(5) is True


def test_remote_states_from_sync_and_check(jobs_env):
    root, _, _ = jobs_env
    rec = Recorder()
    states = RemoteStates(rec.publish)
    states.reset(Root(root))
    by_name = {r["name"]: r for r in states.as_list()}
    assert by_name["me"]["state"] == "local"
    assert by_name["a"]["state"] == "unknown"
    assert rec.events[-1][0] == "remotes"

    names = list(Root(root).remotes)
    runner = SyncRunner(root, rec.publish, lambda o: states.from_sync(o.params, o.report, names))
    runner.start(SyncParams(push=False, remotes=["hidden"]))
    assert runner.wait(10)
    by_name = {r["name"]: r for r in states.as_list()}
    assert by_name["hidden"]["state"] == "down"
    assert by_name["hidden"]["message"].startswith("✗ skipped")
    assert by_name["hidden"]["checked"]
    assert by_name["a"]["state"] == "unknown"  # not selected in this sync
    assert by_name["me"]["state"] == "local"

    n = len(rec.events)
    states.from_check(remote_ops.check(root))
    assert rec.events[n:] and rec.events[-1][0] == "remotes"
    by_name = {r["name"]: r for r in states.as_list()}
    assert by_name["a"]["state"] == "ok"
    assert by_name["a"]["message"] is None
    assert by_name["me"]["state"] == "local"
    assert by_name["hidden"]["state"] == "down"
    rows = states.as_list()
    assert set(rows[0]) == {"name", "local", "url", "readonly", "state", "message", "checked"}
    assert "token" not in json.dumps(rows)


def test_remote_states_from_sync_marks_selected_ok(jobs_env):
    root, _, _ = jobs_env
    rec = Recorder()
    states = RemoteStates(rec.publish)
    states.reset(Root(root))
    report = [{"where": "remote hidden", "msg": "✗ connection lost, stopping this remote: x", "kind": "info"}]
    states.from_sync(SyncParams(), report, list(Root(root).remotes))
    by_name = {r["name"]: r for r in states.as_list()}
    assert by_name["hidden"]["state"] == "down"
    assert by_name["a"]["state"] == by_name["b"]["state"] == "ok"
    assert by_name["me"]["state"] == "local"

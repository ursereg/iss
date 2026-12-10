from helpers import fm_edit, issue_file, run

from iss import oplog, remote_ops
from iss.config import SYNC_DIR


def test_sync_reports_progress(env):
    root, a, b = env
    a.add_issue("group/api", "Thing")
    b.add_issue("ops/infra", "Other")
    events = []
    remote_ops.sync(root, push=True, progress=events.append)
    repos = [(e.phase, e.remote, e.repo) for e in events if e.phase == "repo"]
    assert ("repo", "a", "work/example/api") in repos
    assert ("repo", "b", "work/example/infra") in repos
    assert ("remote", "hidden", None) in [(e.phase, e.remote, e.repo) for e in events]
    last = events[-1]
    # the hidden remote's repo (work/second/vpn) counts as finished when its remote is skipped
    assert last.phase == "finish" and last.done == last.total == 3
    assert all(e.total == 3 for e in events)
    skipped = [e for e in oplog.read(root) if e.kind == "skipped"]
    assert [e.origin for e in skipped] == ["sync"]
    assert skipped[0].report[0]["where"] == "remote hidden"


def test_sync_progress_counts_only_selected_remotes(env):
    root, a, _ = env
    a.add_issue("group/api", "Thing")
    events = []
    remote_ops.sync(root, push=False, remotes=["a"], progress=events.append)
    assert [e.phase for e in events] == ["remote", "repo", "finish"]
    assert events[-1].done == events[-1].total == 1


def test_sync_logs_push_and_conflict(env):
    root, a, _ = env
    a.add_issue("group/api", "One")
    a.add_issue("group/api", "Two")
    run("pull", "-r", "a")
    fm_edit(issue_file(root, "api", 1), title="One local")
    a.edit("group/api", 2, title="Two remote")
    fm_edit(issue_file(root, "api", 2), title="Two local")
    res = remote_ops.sync(root, push=True, remotes=["a"])
    entries = oplog.read(root)
    push = next(e for e in entries if e.kind == "sync-push")
    assert push.origin == "cli" and push.id == res.entry_id
    assert push.report == res.report.as_dicts()
    assert "a:group/api#1" in push.addresses and "a:group/api#2" in push.addresses
    conflicts = [e for e in entries if e.kind == "conflict"]
    assert len(conflicts) == 1
    assert conflicts[0].origin == "sync" and conflicts[0].addresses == ["a:group/api#2"]
    assert a.issue("group/api", 1)["title"] == "One local"


def test_sync_returns_renames_as_addresses(env):
    root, a, _ = env
    run("new", "work/example/api", "Write docs")
    res = remote_ops.sync(root, push=True, remotes=["a"])
    assert res.renames == {"a:group/api#new-write-docs": "a:group/api#1"}


def test_dry_run_takes_no_lock_and_logs_nothing(env):
    root, a, _ = env
    a.add_issue("group/api", "Thing")
    run("pull", "-r", "a")  # a fresh pull, then remove what writing operations leave in .sync
    (root / SYNC_DIR / "lock").unlink(missing_ok=True)
    (root / SYNC_DIR / ".gitignore").unlink(missing_ok=True)
    oplog.log_path(root).unlink(missing_ok=True)
    fm_edit(issue_file(root, "api", 1), title="Changed")
    run("sync", "-n")
    run("pull", "-n")
    assert not (root / SYNC_DIR / "lock").exists()
    assert not oplog.log_path(root).exists()
    assert not (root / SYNC_DIR / ".gitignore").exists()


def test_pull_logged_as_sync_pull(env):
    root, a, _ = env
    a.add_issue("group/api", "Thing")
    run("pull", "-r", "a")
    entries = oplog.read(root)
    assert [e.kind for e in entries] == ["sync-pull"]
    assert entries[0].origin == "cli" and entries[0].addresses == ["a:group/api#1"]


def test_list_edit_before_sync_logged_as_external(env):
    root, a, _ = env
    a.add_issue("group/api", "Thing")
    run("pull", "-r", "a")
    board = root / "work" / "BOARD.md"
    lines = board.read_text().splitlines()
    i = next(i for i, l in enumerate(lines) if "[api#1]" in l)
    lines[i] += " !!"
    board.write_text("\n".join(lines) + "\n")
    remote_ops.sync(root, push=True, remotes=["a"], origin="app")
    kinds = [(e.origin, e.kind) for e in oplog.read(root)[::-1]]
    assert kinds == [("cli", "sync-pull"), ("external", "edit"), ("app", "sync-push")]
    assert a.issue("group/api", 1)["labels"] != []


def test_check_as_data(env):
    root, a, b = env
    checks = {c.name: c for c in remote_ops.check(root)}
    assert checks["a"].ok and checks["a"].version and checks["a"].error is None
    assert checks["a"].url == a.url and not checks["a"].local
    assert not checks["hidden"].ok and checks["hidden"].error and checks["hidden"].version is None


def test_labels_as_data(env):
    root, a, b = env
    a.add_label("groups", "group", "status::backlog")
    res = remote_ops.labels(root, remotes=["a"])
    (api,) = res.repos
    assert api.repo == "work/example/api"
    assert "status::todo" in api.missing and "priority::low" in api.missing
    assert "status::backlog" not in api.missing and api.created == []
    assert not (root / SYNC_DIR / "lock").exists()
    res = remote_ops.labels(root, remotes=["a"], create_group=True)
    assert set(res.repos[0].created) == set(res.repos[0].missing)


def test_boards_as_data(env):
    root, a, b = env

    def lst(name, pos):
        return {"id": pos, "label": {"name": name}, "position": pos}

    a.boards[("groups", "group")] = [
        {"id": 1, "name": "Development", "hide_backlog_list": False, "lists": [lst("In Progress", 1), lst("To Do", 0)]}
    ]
    res = remote_ops.boards(root, "group", "a")
    assert res.kind == "group" and res.path == "group"
    (board,) = res.boards
    assert board.name == "Development" and board.id == 1 and board.scope == [] and board.other_lists == 0
    assert board.columns == {"open": None, "to_do": "To Do", "in_progress": "In Progress"}
    assert list(board.columns) == ["open", "to_do", "in_progress"]
    assert board.default_column == "open"
    assert "to_do" in board.unmarked

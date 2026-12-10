import json

import pytest
from helpers import fm_edit, issue_file, run

from iss import lock, oplog, ops
from iss.cli import main
from iss.config import Root
from iss.errors import Refused
from iss.issuefile import FIELDS
from iss.lists import Item, item_at, repo_of
from iss.session import session


def pulled(env, title="Thing"):
    root, a, _ = env
    a.add_issue("group/api", title)
    run("pull", "-r", "a")
    return root, a


def bump_priority_on_board(root):
    board = root / "work" / "BOARD.md"
    lines = board.read_text().splitlines()
    i = next(i for i, l in enumerate(lines) if "[api#1]" in l)
    lines[i] += " !!"
    board.write_text("\n".join(lines) + "\n")


def test_status_returns_data(env, capsys):
    root, _ = pulled(env)
    f = issue_file(root, "api", 1)
    fm_edit(f, title="Changed")
    f.write_text(f.read_text() + "Looking into it.\n")
    run("new", "work/example/api", "Write docs")
    res = ops.status(root)
    assert [c.address for c in res.changed] == ["a:group/api#1"]
    assert res.changed[0].key == "work/example/api/1-thing.md"
    assert res.changed[0].fields["title"] == ("Thing", "Changed")
    assert res.waiting_comments == ["a:group/api#1"]
    assert res.new_issues == ["a:group/api#new-write-docs"]
    assert res.conflicts == [] and res.mapped_twice == {}
    assert "work/second/vpn" in res.never_synced
    capsys.readouterr()
    run("status")
    out = capsys.readouterr().out
    assert "#1: modified (title: 'Thing' → 'Changed')" in out
    assert "#1: comment waiting to be posted" in out
    assert "new-write-docs.md: new issue “Write docs”" in out


def test_status_mentions_repo_mapped_twice(env, capsys):
    root, _ = pulled(env)
    (root / "work" / "other").mkdir()
    (root / "work" / "other" / "project.yaml").write_text("repos:\n  api2: a:group/api\n")
    run("pull", "-r", "a")
    res = ops.status(root)
    assert res.mapped_twice == {"a:group/api": ["work/example/api", "work/other/api2"]}
    capsys.readouterr()
    run("status")
    out = capsys.readouterr().out
    assert "mapped more than once (work/example/api, work/other/api2); their copies can differ" in out


def test_status_unmapped_folder(env):
    root, _ = pulled(env)
    d = root / "work" / "example" / "gone"
    d.mkdir()
    (d / "1-x.md").write_text("---\ntitle: x\n---\n")
    assert ops.status(root).unmapped == ["work/example/gone"]


def test_list_edit_logged_as_external(env):
    root, _ = pulled(env)
    bump_priority_on_board(root)
    run("board")
    entries = oplog.read(root)
    assert len(entries) == 1
    e = entries[0]
    assert e.origin == "external" and e.kind == "edit"
    assert e.addresses == ["a:group/api#1"]
    assert e.targets[0].address == "a:group/api#1"
    assert e.targets[0].key == "work/example/api/1-thing.md"
    assert e.targets[0].repo == "work/example/api"
    assert e.targets[0].fields["priority"] == {"old": 0, "new": 2}
    assert any("priority edited on the list" in r["msg"] for r in e.report)
    run("board")
    assert len(oplog.read(root)) == 1


def test_ingest_applied_estimate_in_seconds(env):
    root, _ = pulled(env)
    board = root / "work" / "BOARD.md"
    lines = board.read_text().splitlines()
    i = next(i for i, l in enumerate(lines) if "[api#1]" in l)
    lines[i] += " est:2h"
    board.write_text("\n".join(lines) + "\n")
    run("board")
    assert oplog.read(root)[0].targets[0].fields["estimate"] == {"old": 0, "new": 7200}


def test_cli_waits_for_lock_then_says_who(env, capsys, monkeypatch):
    root, _, _ = env
    monkeypatch.setattr(lock, "LOCK_WAIT", 0.2)
    with lock.hold(root, "app sync"):
        assert main(["board"]) == 2
    err = capsys.readouterr().err
    assert "app sync" in err
    assert main(["board"]) == 0


def test_refused_op_still_refreshes_and_unlocks(env):
    root, _ = pulled(env)
    bump_priority_on_board(root)
    key = "work/example/api/1-thing.md"
    with pytest.raises(Refused, match="not today"), session(root, "app", "edit"):
        raise Refused("not today")
    assert "priority: 2" in issue_file(root, "api", 1).read_text()
    state = json.loads((root / ".sync" / "state.json").read_text())
    assert state["rendered"][key]["priority"] == 2
    assert lock.holder_info(root) is None
    with lock.hold(root, "next", wait=0):
        pass
    assert [e.origin for e in oplog.read(root)] == ["external"]


def test_other_exception_only_unlocks(env):
    root, _ = pulled(env)
    with pytest.raises(RuntimeError), session(root, "cli", "x"):
        raise RuntimeError("boom")
    with lock.hold(root, "next", wait=0):
        pass


def test_session_logs_entry_with_todo_diff(env):
    root, _ = pulled(env)
    with session(root, "app", "todo", track_todo=True) as s:
        todo = root / "TODO.md"
        todo.write_text(todo.read_text() + "- [ ] a task\n")
        s.entry = oplog.new_entry("app", "todo")
    e = oplog.read(root)[0]
    assert e.origin == "app" and e.kind == "todo"
    assert e.todo_diff and e.todo_diff[0]["new"][-1] == "- [ ] a task\n"


def item(r: Root, path) -> Item:
    it = item_at(r, path)
    assert it is not None
    return it


def test_repo_of_item_at_and_unpushed_fields(env, local_env):
    root, _ = pulled(env)
    r = Root(root)
    f = issue_file(root, "api", 1)
    repo = repo_of(r, f)
    assert repo is not None and repo.key == "work/example/api"
    assert repo_of(r, root / "TODO.md") is None
    it = item_at(r, f)
    assert it is not None and it.key == "work/example/api/1-thing.md"
    assert ops.unpushed_fields(r, it) == []
    fm_edit(f, title="Changed")
    assert ops.unpushed_fields(r, item(r, f)) == ["title"]
    run("new", "work/example/api", "Write docs")
    new = item(r, root / "work" / "example" / "api" / "new-write-docs.md")
    assert ops.unpushed_fields(r, new) == FIELDS
    d = root / "work" / "mgmt" / "mgmt"
    d.mkdir(parents=True)
    (d / "2-x.md").write_text("---\niid: 2\ntitle: x\n---\nbody\n")
    r = Root(root)
    assert ops.unpushed_fields(r, item(r, d / "2-x.md")) == []


@pytest.mark.parametrize("cmd", ["board", "status"])
def test_unknown_workspace_refused_before_list_edits(env, capsys, cmd):
    root, _ = pulled(env)
    bump_priority_on_board(root)
    state_before = (root / ".sync" / "state.json").read_text()
    assert main([cmd, "bogus"]) == 2
    assert "unknown workspace(s): bogus" in capsys.readouterr().err
    assert "priority: 2" not in issue_file(root, "api", 1).read_text()
    assert (root / ".sync" / "state.json").read_text() == state_before
    assert oplog.read(root) == []
    assert lock.holder_info(root) is None

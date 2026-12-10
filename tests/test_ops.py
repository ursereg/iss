import json

import pytest
from helpers import fm_edit, issue_file, run

from iss import lock, oplog, ops
from iss.cli import main
from iss.config import Root
from iss.errors import Refused, UserError
from iss.issuefile import FIELDS, read_local, revision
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
    n = len(oplog.read(root))
    run("board")
    entries = oplog.read(root)
    assert len(entries) == n + 1
    e = entries[0]
    assert e.origin == "external" and e.kind == "edit"
    assert e.addresses == ["a:group/api#1"]
    assert e.targets[0].address == "a:group/api#1"
    assert e.targets[0].key == "work/example/api/1-thing.md"
    assert e.targets[0].repo == "work/example/api"
    assert e.targets[0].fields["priority"] == {"old": 0, "new": 2}
    assert any("priority edited on the list" in r["msg"] for r in e.report)
    run("board")
    assert len(oplog.read(root)) == n + 1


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
    n = len(oplog.read(root))
    key = "work/example/api/1-thing.md"
    with pytest.raises(Refused, match="not today"), session(root, "app", "edit"):
        raise Refused("not today")
    assert "priority: 2" in issue_file(root, "api", 1).read_text()
    state = json.loads((root / ".sync" / "state.json").read_text())
    assert state["rendered"][key]["priority"] == 2
    assert lock.holder_info(root) is None
    with lock.hold(root, "next", wait=0):
        pass
    after = oplog.read(root)
    assert [e.origin for e in after[: len(after) - n]] == ["external"]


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
    log_before = oplog.read(root)
    assert main([cmd, "bogus"]) == 2
    assert "unknown workspace(s): bogus" in capsys.readouterr().err
    assert "priority: 2" not in issue_file(root, "api", 1).read_text()
    assert (root / ".sync" / "state.json").read_text() == state_before
    assert oplog.read(root) == log_before
    assert lock.holder_info(root) is None


def test_new_issue_returns_item_and_logs(env):
    root, _ = pulled(env)
    n = len(oplog.read(root))
    res = ops.new_issue(root, "work/example/api", "Write docs ! #bug", body="Some text")
    f = root / "work" / "example" / "api" / "new-write-docs.md"
    assert res.address == "a:group/api#new-write-docs"
    assert res.item is not None and res.item.path == f
    assert res.item.rec["priority"] == 1 and res.item.rec["description"] == "Some text"
    assert res.revision == revision(f)
    entries = oplog.read(root)
    assert len(entries) == n + 1 and entries[0].id == res.entry_id
    e = entries[0]
    assert e.origin == "cli" and e.kind == "new" and e.addresses == [res.address]
    t = e.targets[0]
    assert (t.address, t.key, t.repo) == (res.address, "work/example/api/new-write-docs.md", "work/example/api")
    assert t.revision == revision(f)
    assert lock.holder_info(root) is None


def test_new_issue_by_repo_ref(env):
    root, _ = pulled(env)
    res = ops.new_issue(root, "a:group/api", "Write docs", origin="app")
    assert res.address == "a:group/api#new-write-docs"
    assert (root / "work" / "example" / "api" / "new-write-docs.md").is_file()
    assert oplog.read(root)[0].origin == "app"


def test_find_repo_refuses_unknown_and_ambiguous(env):
    root, _ = pulled(env)
    r = Root(root)
    assert ops.find_repo(r, "b:ops/infra").key == "work/example/infra"
    with pytest.raises(UserError, match="where must be workspace/project/repo"):
        ops.find_repo(r, "work/example")
    with pytest.raises(UserError, match="no repo a:group/nothing"):
        ops.find_repo(r, "a:group/nothing")
    (root / "work" / "other").mkdir()
    (root / "work" / "other" / "project.yaml").write_text("repos:\n  api2: a:group/api\n")
    with pytest.raises(UserError, match="mapped more than once"):
        ops.find_repo(Root(root), "a:group/api")


def test_new_issue_tag_problem_before_list_edits(env, capsys):
    root, _ = pulled(env)
    bump_priority_on_board(root)
    capsys.readouterr()
    res = ops.new_issue(root, "work/example/api", "Write docs #priority::high")
    lines = res.report.lines
    assert lines, lines
    i_tag = next(i for i, (_, m) in enumerate(lines) if "use !, !! or !!!" in m)
    i_edit = next(i for i, (_, m) in enumerate(lines) if "priority" in m and "!!!" not in m)
    assert i_tag < i_edit
    assert "priority: 2" in issue_file(root, "api", 1).read_text()


def test_edit_fields_and_log(env):
    root, a = pulled(env)
    res = ops.edit_issue(root, "a:group/api#1", {"title": "New", "priority": 2}, add_tags=["x"])
    f = issue_file(root, "api", 1)
    assert res.item is not None and res.item.rec["title"] == "New"
    assert res.item.rec["tags"] == ["x"] and res.item.rec["priority"] == 2
    assert res.address == "a:group/api#1" and res.revision == revision(f)
    e = oplog.read(root)[0]
    assert e.id == res.entry_id and e.kind == "edit" and e.origin == "cli"
    t = e.targets[0]
    assert t.fields["title"] == {"old": "Thing", "new": "New"}
    assert t.fields["tags"] == {"old": [], "new": ["x"]}
    assert t.fields["priority"] == {"old": 0, "new": 2}
    assert lock.holder_info(root) is None
    run("sync", "-r", "a")
    i = a.issue("group/api", 1)
    assert i["title"] == "New" and "x" in i["labels"] and "priority::medium" in i["labels"]


def test_edit_description_keeps_comments(env):
    root, a, _ = env
    a.add_issue("group/api", "Thing", description="Old text")
    a.comment("group/api", 1, "Any update?")
    run("pull", "-r", "a")
    f = issue_file(root, "api", 1)
    tail = f.read_text()[f.read_text().index("<!-- iss:comments") :]
    ops.edit_issue(root, "a:group/api#1", {"description": "New text\nsecond line"})
    text = f.read_text()
    assert text.endswith(tail) and "New text\nsecond line" in text and "Old text" not in text
    d = oplog.read(root)[0].targets[0].fields["description"]
    assert d["diff"] and len(d["old_hash"]) == 16 and len(d["new_hash"]) == 16
    assert d["old_hash"] != d["new_hash"]


def test_edit_refused_on_stale_revision(env):
    root, _ = pulled(env)
    res = ops.edit_issue(root, "a:group/api#1", {"priority": 1})
    f = issue_file(root, "api", 1)
    fm_edit(f, title="By hand")
    before, n = f.read_bytes(), len(oplog.read(root))
    with pytest.raises(Refused, match="changed since revision"):
        ops.edit_issue(root, "a:group/api#1", {"title": "Mine"}, revision=res.revision)
    assert f.read_bytes() == before
    assert len(oplog.read(root)) == n
    ok = ops.edit_issue(root, "a:group/api#1", {"title": "Mine"}, revision=revision(f))
    assert ok.item is not None and ok.item.rec["title"] == "Mine"


@pytest.mark.parametrize(
    ("changes", "tags", "msg"),
    [
        ({"column": "nonsense"}, [], "workspace work has no column nonsense"),
        ({"priority": 5}, [], "priority"),
        ({"due": "tomorrow"}, [], "bad due date"),
        ({}, ["priority::high"], "is a priority label"),
        ({"title": "  "}, [], "title"),
        ({"colour": "red"}, [], "unknown field colour"),
        ({"estimate": "lots"}, [], "bad estimate"),
    ],
)
def test_edit_refusals(env, changes, tags, msg):
    root, _ = pulled(env)
    f = issue_file(root, "api", 1)
    before, n = f.read_bytes(), len(oplog.read(root))
    with pytest.raises(Refused, match=msg):
        ops.edit_issue(root, "a:group/api#1", changes, add_tags=tags)
    assert f.read_bytes() == before
    assert len(oplog.read(root)) == n
    assert lock.holder_info(root) is None


def test_edit_refused_on_open_conflict(env):
    root, _ = pulled(env)
    f = issue_file(root, "api", 1)
    fm_edit(f, conflict={"title": "Theirs"})
    before, n = f.read_bytes(), len(oplog.read(root))
    with pytest.raises(Refused, match="a:group/api#1: conflict open; resolve it first"):
        ops.edit_issue(root, "a:group/api#1", {"title": "Mine"})
    assert f.read_bytes() == before
    assert len(oplog.read(root)) == n


def test_edit_refused_unknown_address(env):
    root, _ = pulled(env)
    with pytest.raises(Refused):
        ops.edit_issue(root, "a:group/api#99", {"title": "x"})


def test_close_is_its_own_kind(env):
    root, _ = pulled(env)
    res = ops.edit_issue(root, "a:group/api#1", {"closed": True}, origin="app")
    assert res.item is not None and res.item.rec["closed"] is True
    e = oplog.read(root)[0]
    assert e.kind == "close" and e.origin == "app"
    assert e.targets[0].fields == {"closed": {"old": False, "new": True}}


def test_edit_without_change_logs_nothing(env):
    root, _ = pulled(env)
    n = len(oplog.read(root))
    res = ops.edit_issue(root, "a:group/api#1", {"title": "Thing", "estimate": 0}, remove_tags=["x"])
    assert res.entry_id is None and len(oplog.read(root)) == n


def test_edit_estimate_and_tags_normalised(env):
    root, _ = pulled(env)
    ops.edit_issue(root, "a:group/api#1", {"estimate": "1h30m", "tags": "b, #a"})
    f = issue_file(root, "api", 1)
    assert "estimate: 1h30m" in f.read_text()
    fields = oplog.read(root)[0].targets[0].fields
    assert fields["estimate"] == {"old": 0, "new": 5400}
    assert fields["tags"] == {"old": [], "new": ["a", "b"]}
    ops.edit_issue(root, "a:group/api#1", {"estimate": 3600}, remove_tags=["a"])
    assert oplog.read(root)[0].targets[0].fields["tags"] == {"old": ["a", "b"], "new": ["b"]}
    assert "estimate: 1h\n" in f.read_text()


def test_new_comment_waits_for_sync(env):
    root, a = pulled(env)
    res = ops.edit_issue(root, "a:group/api#1", {}, new_comment="hi")
    f = issue_file(root, "api", 1)
    r = Root(root)
    assert read_local(f, r.workspaces["work"]).new_comment == "hi"
    t = oplog.read(root)[0].targets[0]
    assert oplog.read(root)[0].id == res.entry_id
    assert t.fields == {"new_comment": {"old": "", "new": "hi"}} and not t.comment_filed
    run("sync", "-r", "a")
    assert a.project("group/api")["notes"][1][-1]["body"] == "hi"


def test_local_edit_sets_updated_and_files_comment(local_env):
    root, _, _ = local_env
    d = root / "work" / "mgmt" / "mgmt"
    d.mkdir(parents=True)
    f = d / "2-x.md"
    f.write_text("---\niid: 2\ntitle: x\n---\nbody\n")
    res = ops.edit_issue(root, "me:mgmt#2", {"priority": 1}, new_comment="done it")
    assert res.item is not None and res.item.meta.get("updated")
    text = f.read_text()
    assert "### @max · " in text and "done it" in text
    t = oplog.read(root)[0].targets[0]
    assert t.comment_filed and t.fields["priority"] == {"old": 0, "new": 1}
    assert read_local(f, Root(root).workspaces["work"]).new_comment == ""


def test_unpushed_fields_derived(env):
    root, _ = pulled(env)
    res = ops.edit_issue(root, "a:group/api#1", {"title": "New"})
    r = Root(root)
    assert res.item is not None
    assert ops.unpushed_fields(r, res.item) == ["title"]
    run("sync", "-r", "a")
    assert ops.unpushed_fields(r, item(r, issue_file(root, "api", 1))) == []


def test_revision_checked_under_lock_before_list_edits(env, monkeypatch):
    root, _ = pulled(env)
    f = issue_file(root, "api", 1)
    rev = revision(f)
    held = []
    real = ops._file_revision

    def spy(path):
        held.append(lock.holder_info(root))
        return real(path)

    monkeypatch.setattr(ops, "_file_revision", spy)
    bump_priority_on_board(root)  # a list edit waiting; the file's bytes are as the caller saw them
    with pytest.raises(Refused, match="changed outside the app"):  # the list edit changed the file
        ops.edit_issue(root, "a:group/api#1", {"title": "Mine"}, revision=rev)
    assert held and held[0] is not None and "cli edit" in held[0]
    assert "priority: 2" in f.read_text() and "title: Thing" in f.read_text()
    assert [(e.origin, e.kind) for e in oplog.read(root)[:1]] == [("external", "edit")]
    res = ops.edit_issue(root, "a:group/api#1", {"title": "Mine"}, revision=revision(f))
    assert res.item is not None and res.item.rec["title"] == "Mine" and res.item.rec["priority"] == 2
    # stale revision: refused before the waiting list edit (priority 3) is applied, nothing logged
    board = root / "work" / "BOARD.md"
    board.write_text(board.read_text().replace(" !!", " !!!"))
    before, n = f.read_bytes(), len(oplog.read(root))
    with pytest.raises(Refused, match="changed since revision"):
        ops.edit_issue(root, "a:group/api#1", {"title": "Again"}, revision=rev)
    assert f.read_bytes() == before and "priority: 2" in f.read_text()
    assert len(oplog.read(root)) == n
    assert lock.holder_info(root) is None


def test_delete_new_issue_and_its_todo_line(env, capsys):
    root, _ = pulled(env)
    run("new", "work/example/api", "Write docs")
    board = (root / "work" / "BOARD.md").read_text().splitlines()
    new_line = next(l for l in board if "new-write-docs.md" in l)
    old_line = next(l for l in board if "1-thing.md" in l)
    todo = root / "TODO.md"
    todo.write_text(f"# mine\n\n## Now\n- [ ] a task\n{new_line}\n{old_line}\n\n### later\nplain  \n")
    run("board")
    before = todo.read_text()
    assert "new-write-docs.md" in before
    capsys.readouterr()
    run("delete", "a:group/api#new-write-docs")
    out = capsys.readouterr().out
    assert "deleted new-write-docs.md" in out
    assert "removed 1 line(s) linking to it" in out
    assert not (root / "work" / "example" / "api" / "new-write-docs.md").exists()
    lines = before.splitlines(keepends=True)
    assert todo.read_text() == "".join(l for l in lines if "new-write-docs.md" not in l)
    assert "new-write-docs.md" not in (root / "work" / "BOARD.md").read_text()
    assert "new-write-docs.md" not in (root / "work" / "example" / "INDEX.md").read_text()
    e = oplog.read(root)[0]
    assert e.kind == "delete" and e.origin == "cli" and e.addresses == ["a:group/api#new-write-docs"]
    t = e.targets[0]
    assert t.key == "work/example/api/new-write-docs.md" and t.repo == "work/example/api"
    assert t.content is not None and "title: Write docs" in t.content
    assert e.todo_diff and any("new-write-docs.md" in l for h in e.todo_diff for l in h["old"])
    assert lock.holder_info(root) is None


def test_delete_local_issue_drops_bubble(local_env):
    root, _, _ = local_env
    res = ops.new_issue(root, "work/mgmt/mgmt", "Plan")
    assert res.item is not None
    key = res.item.key
    r = Root(root)
    r.state.bubbles.append(key)
    r.save_state()
    out = ops.delete_issue(root, res.address, origin="app")
    assert not res.item.path.exists()
    assert key not in Root(root).state.bubbles
    assert [(k, m) for k, m in out.report.lines] == [("work/mgmt/mgmt", f"deleted {res.item.path.name}")]
    e = oplog.read(root)[0]
    assert e.id == out.entry_id and e.kind == "delete" and e.origin == "app" and e.todo_diff is None


def test_delete_gitlab_issue_refused(env, capsys):
    root, _ = pulled(env)
    f = issue_file(root, "api", 1)
    text = f.read_text()
    n = len(oplog.read(root))
    assert main(["delete", "a:group/api#1"]) == 2
    assert "close it instead" in capsys.readouterr().err
    assert f.read_text() == text
    assert len(oplog.read(root)) == n
    assert lock.holder_info(root) is None


def test_delete_ambiguous_address_lists_candidates(env, capsys):
    root, _ = pulled(env)
    (root / "work" / "other").mkdir()
    (root / "work" / "other" / "project.yaml").write_text("repos:\n  api2: a:group/api\n")
    run("pull", "-r", "a")
    with pytest.raises(Refused, match="fits several repos") as e:
        ops.delete_issue(root, "a:group/api#1")
    assert "a:group/api#1@work/example/api" in str(e.value)
    assert "a:group/api#1@work/other/api2" in str(e.value)
    assert issue_file(root, "api", 1).exists()


def three_pulled(env):
    root, a, _ = env
    for t in ("One", "Two", "Three"):
        a.add_issue("group/api", t)
    run("pull", "-r", "a")
    return root, a


ADDRS = ["a:group/api#1", "a:group/api#2", "a:group/api#3"]


def test_bulk_move_column_skips_issue_with_conflict(env):
    root, _ = three_pulled(env)
    f2 = issue_file(root, "api", 2)
    fm_edit(f2, conflict={"title": "Theirs"})
    before2, n = f2.read_bytes(), len(oplog.read(root))
    res = ops.bulk_edit(root, ADDRS, ops.ChangeSet(fields={"column": "doing"}), origin="app")
    assert [(p.address, p.ok) for p in res.results] == [(a, a != ADDRS[1]) for a in ADDRS]
    bad = res.results[1]
    assert bad.reason is not None and "conflict" in bad.reason
    assert "column: doing\n" in issue_file(root, "api", 1).read_text()
    assert "column: doing\n" in issue_file(root, "api", 3).read_text()
    assert f2.read_bytes() == before2
    refused = [e for e in res.report.entries if e.kind == "refused"]
    assert [e.address for e in refused] == [ADDRS[1]] and "conflict" in refused[0].msg
    log = oplog.read(root)
    assert len(log) == n + 1
    e = log[0]
    assert e.id == res.entry_id and e.kind == "bulk" and e.origin == "app"
    assert e.addresses == [ADDRS[0], ADDRS[2]]
    assert all(t.fields["column"]["new"] == "doing" for t in e.targets)
    assert lock.holder_info(root) is None


def test_bulk_column_missing_in_workspace_skipped(local_env):
    root, _, _ = local_env
    (root / "lab").mkdir()
    (root / "lab" / "workspace.yaml").write_text('columns: {todo: "status::todo", doing: "status::doing"}\n')
    (root / "lab" / "proj").mkdir()
    (root / "lab" / "proj" / "project.yaml").write_text("repos:\n  notes: me:notes\n")
    work = ops.new_issue(root, "work/mgmt/mgmt", "Plan")
    lab = ops.new_issue(root, "lab/proj/notes", "Idea")
    assert work.item is not None and lab.item is not None
    lab_before = lab.item.path.read_bytes()
    res = ops.bulk_edit(root, [work.address, lab.address], ops.ChangeSet(fields={"column": "on_hold"}))
    assert res.results[0] == ops.PartResult(work.address, True)
    assert res.results[1] == ops.PartResult(lab.address, False, "workspace lab has no column on_hold")
    assert "column: on_hold\n" in work.item.path.read_text()
    assert lab.item.path.read_bytes() == lab_before
    e = oplog.read(root)[0]
    assert e.kind == "bulk" and e.addresses == [work.address]


def test_bulk_add_remove_tags(env):
    root, _ = three_pulled(env)
    ops.edit_issue(root, ADDRS[0], {"tags": ["old", "keep"]})
    res = ops.bulk_edit(root, ADDRS[:2], ops.ChangeSet(add_tags=["new"], remove_tags=["old"]))
    assert all(p.ok for p in res.results)
    assert item(Root(root), issue_file(root, "api", 1)).rec["tags"] == ["keep", "new"]
    assert item(Root(root), issue_file(root, "api", 2)).rec["tags"] == ["new"]
    e = oplog.read(root)[0]
    assert e.kind == "bulk"
    assert [t.fields["tags"] for t in e.targets] == [
        {"old": ["keep", "old"], "new": ["keep", "new"]},
        {"old": [], "new": ["new"]},
    ]
    # nothing left to change: no entry
    n = len(oplog.read(root))
    res = ops.bulk_edit(root, ADDRS[:2], ops.ChangeSet(add_tags=["new"]))
    assert all(p.ok for p in res.results) and res.entry_id is None
    assert len(oplog.read(root)) == n


def test_bulk_sets_priority_due_estimate_close_reopen(env):
    root, _ = three_pulled(env)
    change = ops.ChangeSet(fields={"priority": 2, "due": "2027-01-31", "estimate": "2h", "closed": True})
    res = ops.bulk_edit(root, ADDRS[:2], change)
    assert all(p.ok for p in res.results)
    for n in (1, 2):
        rec = item(Root(root), issue_file(root, "api", n)).rec
        assert (rec["priority"], rec["due"], rec["estimate"], rec["closed"]) == (2, "2027-01-31", 7200, True)
    res = ops.bulk_edit(root, ADDRS[:2], ops.ChangeSet(fields={"closed": False}))
    assert not any(item(Root(root), issue_file(root, "api", n)).rec["closed"] for n in (1, 2))
    assert oplog.read(root)[0].kind == "bulk"


def test_bulk_send_to_todo_and_remove(env):
    root, _ = three_pulled(env)
    todo = root / "TODO.md"
    todo.write_text("# mine\n\n## Now\n- [ ] a task\n\n## Later\nplain  \n")
    run("board")
    res = ops.bulk_edit(root, ADDRS[:2], ops.ChangeSet(todo_heading="Now"))
    assert all(p.ok for p in res.results)
    lines = todo.read_text().splitlines()
    assert lines[:3] == ["# mine", "", "## Now"] and lines[3] == "- [ ] a task"
    assert "[api#1]" in lines[4] and "[api#2]" in lines[5]
    assert lines[6:] == ["", "## Later", "plain  "]
    e = oplog.read(root)[0]
    assert e.kind == "bulk" and e.addresses == ADDRS[:2] and e.todo_diff
    # already listed: skipped and listed; the third goes in
    res = ops.bulk_edit(root, ADDRS, ops.ChangeSet(todo_heading="Later"))
    assert [(p.ok, p.reason) for p in res.results] == [
        (False, "already in TODO.md"),
        (False, "already in TODO.md"),
        (True, None),
    ]
    assert "[api#3]" in todo.read_text().splitlines()[-1]
    # unknown heading: refused before anything is written
    before = todo.read_bytes()
    with pytest.raises(Refused, match="no heading"):
        ops.bulk_edit(root, ADDRS, ops.ChangeSet(todo_heading="Nope"))
    assert todo.read_bytes() == before
    res = ops.bulk_edit(root, ADDRS, ops.ChangeSet(todo_remove=True))
    assert all(p.ok for p in res.results)
    assert todo.read_text() == "# mine\n\n## Now\n- [ ] a task\n\n## Later\nplain  \n"
    e = oplog.read(root)[0]
    assert e.kind == "bulk" and e.addresses == ADDRS and e.todo_diff
    assert all(t.fields == {} for t in e.targets)


def test_bulk_delete_skips_gitlab_issues(local_env):
    root, a, _ = local_env
    a.add_issue("group/api", "Remote")
    run("pull", "-r", "a")
    run("new", "work/example/api", "Write docs")
    loc = ops.new_issue(root, "work/mgmt/mgmt", "Plan")
    assert loc.item is not None
    todo = root / "TODO.md"
    todo.write_text("## Now\n")
    ops.bulk_edit(root, [loc.address], ops.ChangeSet(todo_heading="Now"))
    addrs = ["a:group/api#1", "a:group/api#new-write-docs", loc.address]
    res = ops.bulk_edit(root, addrs, ops.ChangeSet(delete=True), origin="app")
    assert [(p.address, p.ok, p.reason) for p in res.results] == [
        ("a:group/api#1", False, "GitLab issue: close it instead"),
        ("a:group/api#new-write-docs", True, None),
        (loc.address, True, None),
    ]
    assert issue_file(root, "api", 1).exists()
    assert not (root / "work" / "example" / "api" / "new-write-docs.md").exists()
    assert not loc.item.path.exists()
    assert todo.read_text() == "## Now\n"
    e = oplog.read(root)[0]
    assert e.kind == "bulk" and e.origin == "app" and e.addresses == addrs[1:]
    assert all(t.content for t in e.targets) and e.todo_diff
    with pytest.raises(Refused, match="can't be combined"):
        ops.bulk_edit(root, addrs, ops.ChangeSet(delete=True, todo_remove=True))


def test_edit_refused_when_list_edit_changed_issue(env):
    root, _ = pulled(env)
    f = issue_file(root, "api", 1)
    rev = revision(f)
    board = root / "work" / "BOARD.md"
    board.write_text(board.read_text().replace("Thing", "Typed in editor"))
    with pytest.raises(Refused, match="changed outside the app; reload it"):
        ops.edit_issue(root, "a:group/api#1", {"title": "From app"}, revision=rev, origin="app")
    assert "title: Typed in editor" in f.read_text()
    e = oplog.read(root)[0]
    assert e.origin == "external" and e.targets[0].fields["title"]["new"] == "Typed in editor"
    assert lock.holder_info(root) is None


def test_other_exception_still_finishes_after_list_edits(env, monkeypatch):
    root, _ = pulled(env)
    bump_priority_on_board(root)
    n = len(oplog.read(root))
    key = "work/example/api/1-thing.md"
    with pytest.raises(RuntimeError, match="boom"), session(root, "app", "edit") as s:
        s.entry = oplog.new_entry("app", "edit")
        raise RuntimeError("boom")
    state = json.loads((root / ".sync" / "state.json").read_text())
    assert state["rendered"][key]["priority"] == 2
    after = oplog.read(root)
    assert [e.origin for e in after[: len(after) - n]] == ["external"]
    assert lock.holder_info(root) is None


def test_finish_error_does_not_mask_original(env, monkeypatch):
    root, _ = pulled(env)
    bump_priority_on_board(root)

    def broken(*a, **k):
        raise OSError("disk full")

    monkeypatch.setattr("iss.session.refresh_lists", broken)
    with pytest.raises(RuntimeError, match="boom"), session(root, "app", "edit"):
        raise RuntimeError("boom")
    with pytest.raises(Refused, match="not today"), session(root, "app", "edit"):
        raise Refused("not today")
    assert lock.holder_info(root) is None


def _todo_with_tasks(root):
    """TODO.md with api#1 under Now and three plain tasks; returns (path, line of each task)."""
    todo = root / "TODO.md"
    todo.write_text(
        "## Now\n- [ ] call bob #phone\n\n## Later\n- [ ] ~~old thing~~ !\n- [x] write report [2027-01-02]\n"
    )
    ops.bulk_edit(root, [ADDRS[0]], ops.ChangeSet(todo_heading="Now"))
    lines = todo.read_text().splitlines()
    return todo, [i for i, ln in enumerate(lines) if "[api#" not in ln and ln.startswith("- [")]


def test_bulk_with_plain_tasks_close_and_reopen(env):
    from iss.todo import todo_read

    root, _ = three_pulled(env)
    todo, tasks = _todo_with_tasks(root)
    rev = todo_read(root).revision
    n = len(oplog.read(root))
    res = ops.bulk_edit(root, [ADDRS[0]], ops.ChangeSet(fields={"closed": True}), todo_lines=tasks, todo_revision=rev)
    assert [(p.address, p.line, p.ok) for p in res.results] == [
        ("", tasks[0], True),
        ("", tasks[1], True),
        ("", tasks[2], True),
        (ADDRS[0], None, True),
    ]
    text = todo.read_text()
    assert "- [ ] ~~call bob #phone~~" in text
    assert "- [ ] ~~old thing~~ !\n" in text  # struck already: left as it is
    assert "- [x] ~~write report [2027-01-02]~~" in text
    assert item(Root(root), issue_file(root, "api", 1)).rec["closed"] is True
    log = oplog.read(root)
    assert len(log) == n + 1 and log[0].id == res.entry_id
    assert log[0].kind == "bulk" and log[0].addresses == [ADDRS[0]] and log[0].todo_diff
    res = ops.bulk_edit(root, [], ops.ChangeSet(fields={"closed": False}), todo_lines=tasks[:1])
    assert res.entry_id is not None and oplog.read(root)[0].addresses == []
    assert "- [ ] call bob #phone\n" in todo.read_text()


def test_bulk_with_plain_tasks_fields_tags_and_remove(env):
    root, _ = three_pulled(env)
    todo, tasks = _todo_with_tasks(root)
    change = ops.ChangeSet(
        fields={"priority": 2, "due": "2027-03-01", "estimate": "1h30m"}, add_tags=["home"], remove_tags=["phone"]
    )
    res = ops.bulk_edit(root, [], change, todo_lines=tasks[:2])
    assert all(p.ok for p in res.results)
    lines = todo.read_text().splitlines()
    assert lines[tasks[0]] == "- [ ] call bob #home !! [2027-03-01] est:1h30m"
    assert lines[tasks[1]] == "- [ ] ~~old thing #home !! [2027-03-01] est:1h30m~~"
    clear = ops.ChangeSet(fields={"due": None, "estimate": None, "tags": []})
    res = ops.bulk_edit(root, [], clear, todo_lines=tasks[:1])
    assert todo.read_text().splitlines()[tasks[0]] == "- [ ] call bob !!"
    res = ops.bulk_edit(root, [ADDRS[0]], ops.ChangeSet(todo_remove=True), todo_lines=tasks[1:])
    assert all(p.ok for p in res.results)
    assert todo.read_text() == "## Now\n- [ ] call bob !!\n\n## Later\n"
    e = oplog.read(root)[0]
    assert e.kind == "bulk" and e.id == res.entry_id and e.todo_diff


def test_bulk_with_plain_tasks_skips_what_a_task_cant_take(env):
    root, _ = three_pulled(env)
    todo, tasks = _todo_with_tasks(root)
    lines = todo.read_text().splitlines()
    issue_line = next(i for i, ln in enumerate(lines) if "[api#1]" in ln)
    before = todo.read_bytes()
    res = ops.bulk_edit(root, [], ops.ChangeSet(fields={"column": "doing"}), todo_lines=[tasks[0], issue_line, 0, 99])
    assert [(p.line, p.ok, p.reason) for p in res.results] == [
        (tasks[0], False, "a plain task has no column"),
        (issue_line, False, "not a plain task"),
        (0, False, "not a plain task"),
        (99, False, "not a plain task"),
    ]
    assert res.entry_id is None and todo.read_bytes() == before
    res = ops.bulk_edit(root, [], ops.ChangeSet(add_tags=["two words"]), todo_lines=tasks[:1])
    assert not res.results[0].ok and "bad tag" in (res.results[0].reason or "")
    res = ops.bulk_edit(root, [], ops.ChangeSet(todo_heading="Later"), todo_lines=tasks[:1])
    assert res.results[0].reason == "already in TODO.md"
    res = ops.bulk_edit(root, [], ops.ChangeSet(delete=True), todo_lines=tasks[:1])
    assert res.results[0].reason == "a plain task can't be deleted; remove it from the TODO"
    assert todo.read_bytes() == before


def test_bulk_with_plain_tasks_stale_todo_revision_refused(env):
    root, _ = three_pulled(env)
    todo, tasks = _todo_with_tasks(root)
    before, n = todo.read_bytes(), len(oplog.read(root))
    with pytest.raises(Refused, match=r"TODO\.md changed since revision"):
        close = ops.ChangeSet(fields={"closed": True})
        ops.bulk_edit(root, [ADDRS[0]], close, todo_lines=tasks, todo_revision="0" * 16)
    assert todo.read_bytes() == before and len(oplog.read(root)) == n
    assert item(Root(root), issue_file(root, "api", 1)).rec["closed"] is False

import os

import pytest
from helpers import fm_edit, issue_file, run

from iss import lock, oplog, ops, remote_ops
from iss.config import Root
from iss.errors import Refused
from iss.issuefile import read_local
from iss.lists import item_at
from iss.undo import undo, undo_status, undoable


def pulled(env, title="Thing", **kw):
    root, a, _ = env
    a.add_issue("group/api", title, **kw)
    run("pull", "-r", "a")
    return root, a


def rec(root, path):
    L = read_local(path, Root(root).workspaces["work"])
    assert L.rec is not None
    return L


def test_undo_edit_restores_fields(env):
    root, _ = pulled(env)
    res = ops.edit_issue(root, "a:group/api#1", {"title": "New", "priority": 2})
    assert res.entry_id is not None
    u = undo(root, res.entry_id)
    f = issue_file(root, "api", 1)
    r = rec(root, f).rec
    assert r is not None and r["title"] == "Thing" and r["priority"] == 0
    assert u.undone == res.entry_id
    e = oplog.read(root)[0]
    assert e.id == u.entry_id and e.kind == "undo" and e.undoes == res.entry_id and e.origin == "cli"
    assert e.targets[0].fields["title"] == {"old": "New", "new": "Thing"}
    assert e.targets[0].fields["priority"] == {"old": 2, "new": 0}
    assert lock.holder_info(root) is None
    r2 = Root(root)
    it = item_at(r2, f)
    assert it is not None and ops.unpushed_fields(r2, it) == []


def test_undo_description_and_new_comment(env):
    root, _ = pulled(env, description="one\ntwo\nthree")
    f = issue_file(root, "api", 1)
    before = f.read_bytes()
    res = ops.edit_issue(root, "a:group/api#1", {"description": "one\n2\nthree"}, new_comment="hi")
    assert res.entry_id is not None
    undo(root, res.entry_id)
    assert f.read_bytes() == before
    assert oplog.read(root)[0].targets[0].fields["new_comment"] == {"old": "hi", "new": ""}


def test_undo_close_reopens(env):
    root, _ = pulled(env)
    res = ops.edit_issue(root, "a:group/api#1", {"closed": True}, origin="app")
    assert res.entry_id is not None
    u = undo(root, res.entry_id, origin="app")
    r = rec(root, issue_file(root, "api", 1)).rec
    assert r is not None and r["closed"] is False
    e = oplog.get(root, u.entry_id or "")
    assert e is not None and e.origin == "app" and e.targets[0].fields == {"closed": {"old": True, "new": False}}


def test_undo_refuses_when_field_moved_on(env):
    root, _ = pulled(env)
    res = ops.edit_issue(root, "a:group/api#1", {"title": "New", "priority": 2})
    assert res.entry_id is not None
    f = issue_file(root, "api", 1)
    fm_edit(f, title="By hand")
    before, n = f.read_bytes(), len(oplog.read(root))
    with pytest.raises(Refused, match=r"a:group/api#1: title has changed since \(now 'By hand'\)"):
        undo(root, res.entry_id)
    assert f.read_bytes() == before  # priority not touched either
    assert len(oplog.read(root)) == n
    assert lock.holder_info(root) is None


def test_undo_refuses_when_description_moved_on(env):
    root, _ = pulled(env, description="one")
    res = ops.edit_issue(root, "a:group/api#1", {"description": "two"})
    assert res.entry_id is not None
    ops.edit_issue(root, "a:group/api#1", {"description": "three"})
    with pytest.raises(Refused, match="description has changed since"):
        undo(root, res.entry_id)


def test_undo_refused_after_push(env):
    root, _ = pulled(env)
    res = ops.edit_issue(root, "a:group/api#1", {"title": "New"})
    assert res.entry_id is not None
    run("sync", "-r", "a")
    with pytest.raises(Refused, match="a:group/api#1: title is pushed already; no undo after a sync"):
        undo(root, res.entry_id)


def test_undo_edit_back_to_base_until_synced(env):
    root, _ = pulled(env)
    ops.edit_issue(root, "a:group/api#1", {"title": "New"})
    back = ops.edit_issue(root, "a:group/api#1", {"title": "Thing"}).entry_id
    assert back is not None
    f = issue_file(root, "api", 1)
    r = Root(root)
    it = item_at(r, f)
    assert it is not None and ops.unpushed_fields(r, it) == []  # equal to base, yet not pushed
    undo(root, back)
    L = rec(root, f).rec
    assert L is not None and L["title"] == "New"


def test_undo_local_edit_after_any_time(local_env):
    root, _, _ = local_env
    d = root / "work" / "mgmt" / "mgmt"
    d.mkdir(parents=True)
    f = d / "2-x.md"
    f.write_text("---\niid: 2\ntitle: x\n---\nbody\n")
    res = ops.edit_issue(root, "me:mgmt#2", {"title": "y", "description": "other"})
    assert res.entry_id is not None
    run("board")
    undo(root, res.entry_id)
    r = rec(root, f).rec
    assert r is not None and r["title"] == "x" and r["description"] == "body"


def test_undo_filed_comment_refused(local_env):
    root, _, _ = local_env
    d = root / "work" / "mgmt" / "mgmt"
    d.mkdir(parents=True)
    (d / "2-x.md").write_text("---\niid: 2\ntitle: x\n---\nbody\n")
    res = ops.edit_issue(root, "me:mgmt#2", {"priority": 1}, new_comment="done")
    assert res.entry_id is not None
    with pytest.raises(Refused, match="me:mgmt#2: a filed comment can't be taken back"):
        undo(root, res.entry_id)


def test_undo_twice_refused(env):
    root, _ = pulled(env)
    res = ops.edit_issue(root, "a:group/api#1", {"title": "New"})
    assert res.entry_id is not None
    u = undo(root, res.entry_id)
    with pytest.raises(Refused, match="already undone"):
        undo(root, res.entry_id)
    with pytest.raises(Refused, match="undo"):
        undo(root, u.entry_id or "")


def test_undo_sync_entry_refused(env):
    root, _ = pulled(env)
    sync = next(e for e in oplog.read(root) if e.kind == "sync-pull")
    with pytest.raises(Refused, match="sync results and conflict resolutions can't be undone"):
        undo(root, sync.id)
    with pytest.raises(Refused, match="not in the log any more"):
        undo(root, "nosuchentry")


def test_undo_external_refused(env):
    root, _ = pulled(env)
    board = root / "work" / "BOARD.md"
    lines = board.read_text().splitlines()
    i = next(i for i, l in enumerate(lines) if "[api#1]" in l)
    lines[i] += " !!"
    board.write_text("\n".join(lines) + "\n")
    run("board")
    ext = next(e for e in oplog.read(root) if e.origin == "external")
    with pytest.raises(Refused, match="app and cli"):
        undo(root, ext.id)


def test_undoable_matches_undo(env):
    root, _ = pulled(env)
    ok = ops.edit_issue(root, "a:group/api#1", {"priority": 1}).entry_id
    moved = ops.edit_issue(root, "a:group/api#1", {"title": "New"}).entry_id
    assert ok is not None and moved is not None
    fm_edit(issue_file(root, "api", 1), title="By hand")
    entries = {e.id: e for e in oplog.read(root)}
    f = issue_file(root, "api", 1)
    before = f.read_bytes()
    for e in entries.values():
        reason = undoable(root, e)
        assert f.read_bytes() == before
        if reason is None:
            continue
        with pytest.raises(Refused) as exc:
            undo(root, e.id)
        assert str(exc.value) == reason
    assert undoable(root, entries[ok]) is None
    assert "title has changed since" in (undoable(root, entries[moved]) or "")
    undo(root, ok)
    assert undoable(root, entries[ok]) == "already undone"


# Task 22: TODO operations, new, delete and bulk

TODO_LINES = ["# TODO", "", "## inbox", "- [ ] one  ", "- [ ] two", "", "### sub", "## week", "- [ ] three", ""]


def todo_file(root, lines=TODO_LINES):
    (root / "TODO.md").write_text("\n".join(lines) + "\n")
    run("board")
    return (root / "TODO.md").read_bytes()


def test_undo_todo_move(env):
    root, _, _ = env
    before = todo_file(root)
    from iss.todo import todo_move

    res = todo_move(root, 3, heading="week")
    assert res.entry_id is not None and (root / "TODO.md").read_bytes() != before
    u = undo(root, res.entry_id)
    assert (root / "TODO.md").read_bytes() == before
    e = oplog.read(root)[0]
    assert e.id == u.entry_id and e.kind == "undo" and e.undoes == res.entry_id and e.todo_diff


def test_undo_todo_refused_when_lines_changed(env):
    root, _, _ = env
    todo_file(root)
    from iss.todo import todo_move

    res = todo_move(root, 3, heading="week")
    assert res.entry_id is not None
    todo = root / "TODO.md"
    todo.write_text(todo.read_text().replace("- [ ] three\n", "- [ ] three, changed\n"))
    before, n = todo.read_bytes(), len(oplog.read(root))
    with pytest.raises(Refused, match=r"TODO\.md has changed where this operation was; can't undo it cleanly"):
        undo(root, res.entry_id)
    assert todo.read_bytes() == before
    assert len(oplog.read(root)) == n
    e = oplog.get(root, res.entry_id)
    assert e is not None and undoable(root, e) is not None


def test_undo_new_removes_file(env):
    root, _ = pulled(env)
    res = ops.new_issue(root, "work/example/api", "Write docs")
    assert res.entry_id is not None and res.item is not None
    path = res.item.path
    u = undo(root, res.entry_id)
    assert not path.exists()
    assert "new-write-docs.md" not in (root / "work" / "BOARD.md").read_text()
    e = oplog.read(root)[0]
    assert e.id == u.entry_id and e.kind == "undo" and e.addresses == [res.address]


def test_undo_new_local_keeps_next_iid(local_env):
    root, _, _ = local_env
    res = ops.new_issue(root, "work/mgmt/mgmt", "Plan")
    assert res.entry_id is not None and res.item is not None
    undo(root, res.entry_id)
    assert not res.item.path.exists()
    again = ops.new_issue(root, "work/mgmt/mgmt", "Plan")
    assert again.item is not None and again.item.path.name == "2-plan.md"


def test_undo_new_refused_after_change(env):
    root, _ = pulled(env)
    res = ops.new_issue(root, "work/example/api", "Write docs")
    assert res.entry_id is not None and res.item is not None
    path = res.item.path
    ops.edit_issue(root, res.address, {"priority": 1})
    before = path.read_bytes()
    with pytest.raises(Refused, match=r"a:group/api#new-write-docs has changed since it was created"):
        undo(root, res.entry_id)
    assert path.read_bytes() == before


def test_undo_new_refused_while_in_todo(env):
    root, _ = pulled(env)
    todo_file(root)
    res = ops.new_issue(root, "work/example/api", "Write docs")
    assert res.entry_id is not None and res.item is not None
    from iss.todo import todo_add

    todo_add(root, res.address, "week")
    with pytest.raises(Refused, match=r"a:group/api#new-write-docs is in TODO.md; remove that line first"):
        undo(root, res.entry_id)
    assert res.item.path.exists()


def test_undo_new_refused_after_push(env):
    root, _ = pulled(env)
    res = ops.new_issue(root, "work/example/api", "Write docs")
    assert res.entry_id is not None
    run("sync", "-r", "a")
    with pytest.raises(Refused, match="is pushed or moved already"):
        undo(root, res.entry_id)


def _task_to_issue(root):
    from iss.todo import todo_task_to_issue

    lines = ["# TODO", "", "## inbox", "- [ ] other  ", "", "## week", "- [/] call vendor !!", "see [x](y.md) ", ""]
    before = todo_file(root, lines)
    i = lines.index("- [/] call vendor !!")
    res = todo_task_to_issue(root, i, "me:mgmt")
    assert res.entry_id is not None
    return before, res.entry_id, root / "work" / "mgmt" / "mgmt" / "1-call-vendor.md"


def test_undo_task_to_issue(local_env):
    root, _, _ = local_env
    todo = root / "TODO.md"
    before, entry_id, f = _task_to_issue(root)
    assert f.exists()
    undo(root, entry_id)
    assert not f.exists()
    assert todo.read_bytes() == before


def test_undo_task_to_issue_refused_after_title_edit(local_env):
    root, _, _ = local_env
    todo = root / "TODO.md"
    _, entry_id, f = _task_to_issue(root)
    ops.edit_issue(root, "me:mgmt#1", {"title": "call the vendor"})
    files, text, n = f.read_bytes(), todo.read_bytes(), len(oplog.read(root))
    with pytest.raises(Refused, match=r"me:mgmt#1 has changed since it was created"):
        undo(root, entry_id)
    assert f.read_bytes() == files and todo.read_bytes() == text
    assert len(oplog.read(root)) == n


def test_undo_task_to_issue_refused_after_line_moved(local_env):
    root, _, _ = local_env
    from iss.todo import todo_move

    todo = root / "TODO.md"
    _, entry_id, f = _task_to_issue(root)
    i = next(i for i, l in enumerate(todo.read_text().splitlines()) if "[mgmt#1]" in l)
    todo_move(root, i, heading="inbox")
    files, text = f.read_bytes(), todo.read_bytes()
    with pytest.raises(Refused, match=r"TODO\.md has changed where this operation was"):
        undo(root, entry_id)
    assert f.exists() and f.read_bytes() == files and todo.read_bytes() == text


def test_undo_delete_restores_file_and_todo_line(local_env):
    root, _, _ = local_env
    ops.new_issue(root, "work/mgmt/mgmt", "First")
    res = ops.new_issue(root, "work/mgmt/mgmt", "Second issue")
    assert res.item is not None and res.address == "me:mgmt#2"
    f = res.item.path
    board = (root / "work" / "BOARD.md").read_text().splitlines()
    line = next(l for l in board if f.name in l)
    todo_file(root, ["# TODO", "", "## Now", "- [ ] a task  ", line, "", "### later", "plain", ""])
    todo = root / "TODO.md"
    before_todo, before_file = todo.read_bytes(), f.read_bytes()
    assert f.name in todo.read_text()
    d = ops.delete_issue(root, "me:mgmt#2")
    assert d.entry_id is not None and not f.exists() and f.name not in todo.read_text()
    u = undo(root, d.entry_id)
    assert f.read_bytes() == before_file
    assert todo.read_bytes() == before_todo
    e = oplog.read(root)[0]
    assert e.id == u.entry_id and e.addresses == ["me:mgmt#2"]


def test_undo_delete_refused_when_number_taken(local_env):
    root, _, _ = local_env
    res = ops.new_issue(root, "work/mgmt/mgmt", "Plan")
    assert res.item is not None
    d = ops.delete_issue(root, res.address)
    assert d.entry_id is not None
    other = res.item.path.parent / "1-other.md"
    other.write_text("---\niid: 1\ntitle: other\n---\n")
    with pytest.raises(Refused, match=r"me:mgmt#1: number 1 is taken by 1-other.md"):
        undo(root, d.entry_id)
    assert not res.item.path.exists()


def test_bulk_undo_all_or_none(env):
    root, a, _ = env
    a.add_issue("group/api", "One")
    a.add_issue("group/api", "Two")
    run("pull", "-r", "a")
    res = ops.bulk_edit(root, ["a:group/api#1", "a:group/api#2"], ops.ChangeSet(fields={"priority": 2}))
    assert res.entry_id is not None
    f1, f2 = issue_file(root, "api", 1), issue_file(root, "api", 2)
    fm_edit(f2, priority=1)
    before1, before2, n = f1.read_bytes(), f2.read_bytes(), len(oplog.read(root))
    with pytest.raises(Refused, match=r"^nothing undone: a:group/api#2: priority has changed since \(now 1\)"):
        undo(root, res.entry_id)
    assert f1.read_bytes() == before1 and f2.read_bytes() == before2
    assert len(oplog.read(root)) == n
    fm_edit(f2, priority=2)
    undo(root, res.entry_id)
    for f in (f1, f2):
        r = rec(root, f).rec
        assert r is not None and r["priority"] == 0


def test_bulk_undo_delete_and_todo(local_env):
    root, _, _ = local_env
    a = ops.new_issue(root, "work/mgmt/mgmt", "First")
    b = ops.new_issue(root, "work/mgmt/mgmt", "Second")
    assert a.item is not None and b.item is not None
    todo_file(root)
    ops.bulk_edit(root, [a.address], ops.ChangeSet(todo_heading="week"))
    todo = root / "TODO.md"
    before_todo = todo.read_bytes()
    files = {p: p.read_bytes() for p in (a.item.path, b.item.path)}
    res = ops.bulk_edit(root, [a.address, b.address], ops.ChangeSet(delete=True))
    assert res.entry_id is not None and not a.item.path.exists()
    undo(root, res.entry_id)
    assert {p: p.read_bytes() for p in files} == files
    assert todo.read_bytes() == before_todo


def test_undo_refused_after_push_that_stopped_before_logging(env, monkeypatch):
    root, _ = pulled(env)
    res = ops.edit_issue(root, "a:group/api#1", {"title": "New"})
    assert res.entry_id is not None

    def stop(*a, **k):
        raise KeyboardInterrupt

    monkeypatch.setattr(remote_ops, "_log", stop)
    with pytest.raises(KeyboardInterrupt):
        remote_ops.sync(root, push=True, remotes=["a"])
    monkeypatch.undo()
    assert lock.holder_info(root) is None
    base = root / ".sync" / "base" / "work" / "example" / "api" / "1.json"
    t = base.stat().st_mtime + 5  # the sync ran after the entry's second
    os.utime(base, (t, t))
    with pytest.raises(Refused, match="a:group/api#1: title is pushed already; no undo after a sync"):
        undo(root, res.entry_id)


# Stage 2 Task 3: batch undo status


def _status_log(local_env):
    """A log with an edit, a todo add, a pull run, an external entry, an undone edit and an edit
    whose field moved on (ids in that order)."""
    root, a, _ = local_env
    a.add_issue("group/api", "Thing")
    run("pull", "-r", "a")
    pull = next(e for e in oplog.read(root) if e.kind == "sync-pull").id
    d = root / "work" / "mgmt" / "mgmt"
    d.mkdir(parents=True)
    (d / "2-x.md").write_text("---\niid: 2\ntitle: x\n---\nbody\n")
    undone = ops.edit_issue(root, "me:mgmt#2", {"priority": 3}).entry_id
    assert undone is not None
    undo(root, undone)
    moved = ops.edit_issue(root, "a:group/api#1", {"title": "New"}).entry_id
    fm_edit(issue_file(root, "api", 1), title="By hand")
    board = root / "work" / "BOARD.md"
    lines = board.read_text().splitlines()
    i = next(i for i, l in enumerate(lines) if "[mgmt#2]" in l)
    lines[i] += " !!"
    board.write_text("\n".join(lines) + "\n")
    run("board")
    ext = next(e for e in oplog.read(root) if e.origin == "external").id
    edit = ops.edit_issue(root, "me:mgmt#2", {"title": "y"}).entry_id
    from iss.todo import todo_add

    added = todo_add(root, "me:mgmt#2").entry_id
    ids = [edit, added, pull, ext, undone, moved]
    assert all(ids)
    return root, ids


def test_undo_status_matches_undoable(local_env):
    root, ids = _status_log(local_env)
    by_id = {e.id: e for e in oplog.read(root)}
    entries = [by_id[i] for i in ids]
    status = undo_status(root, entries)
    assert status == {e.id: undoable(root, e) for e in entries}
    assert status[ids[0]] is None and status[ids[1]] is None
    assert all(status[i] for i in ids[2:])


def test_undo_status_reads_log_once(local_env, monkeypatch):
    root, ids = _status_log(local_env)
    entries = oplog.read(root)[:5]
    calls = []
    real = oplog.read

    def counting(*a, **kw):
        calls.append(a)
        return real(*a, **kw)

    monkeypatch.setattr(oplog, "read", counting)
    undo_status(root, entries)
    assert len(calls) == 1


def test_bulk_with_plain_tasks_undone_all_or_none(env):
    root, a, _ = env
    a.add_issue("group/api", "One")
    run("pull", "-r", "a")
    todo = root / "TODO.md"
    todo.write_text("## Now\n- [ ] call bob #phone\n- [ ] buy milk\n")
    run("board")
    before = todo.read_bytes()
    f1 = issue_file(root, "api", 1)
    res = ops.bulk_edit(
        root, ["a:group/api#1"], ops.ChangeSet(fields={"priority": 2, "closed": True}), todo_lines=[1, 2]
    )
    assert res.entry_id is not None
    assert todo.read_text() == "## Now\n- [ ] ~~call bob #phone !!~~\n- [ ] ~~buy milk !!~~\n"
    # the TODO part can't be undone: nothing is
    todo.write_text("## Now\n- [ ] ~~call bob #phone !!~~\n- [ ] buy bread\n")
    changed, after1 = todo.read_bytes(), f1.read_bytes()
    with pytest.raises(Refused, match=r"^nothing undone: TODO\.md has changed"):
        undo(root, res.entry_id)
    assert todo.read_bytes() == changed and f1.read_bytes() == after1
    todo.write_text("## Now\n- [ ] ~~call bob #phone !!~~\n- [ ] ~~buy milk !!~~\n")
    undo(root, res.entry_id)
    assert todo.read_bytes() == before
    r = rec(root, f1).rec
    assert r is not None and (r["priority"], r["closed"]) == (0, False)

import pytest
from helpers import fm_edit, issue_file, run

from iss import lock, oplog, ops
from iss.config import Root
from iss.errors import Refused
from iss.issuefile import read_local
from iss.lists import item_at
from iss.undo import undo, undoable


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

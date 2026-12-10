import pytest
from helpers import fm_edit, issue_file, run

from iss import oplog, ops, remote_ops, undo
from iss.config import Root
from iss.errors import Refused
from iss.issuefile import read_local, revision, set_description
from iss.lists import item_at
from iss.merge import split_markers

ADDR = "a:group/api#1"


def _conflict(env, **local):
    """Issue #1 pulled, then changed locally (`local` front-matter values) and on the fake with
    the same keys mapped to GitLab's names, then synced with push: a conflict on each key."""
    root, a, _ = env
    a.add_issue("group/api", "One", description="first\nsecond\nthird")
    run("pull", "-r", "a")
    remote = {"title": "One remote", "due": "2027-02-02"}
    gl = {"title": "title", "due": "due_date"}
    fm_edit(issue_file(root, "api", 1), **local)
    a.edit("group/api", 1, **{gl[k]: remote[k] for k in local})
    remote_ops.sync(root, push=True, remotes=["a"])
    return root, a


def _item(root):
    root_ = Root(root)
    return root_, item_at(root_, issue_file(root, "api", 1))


def _fm(root):
    return read_local(issue_file(root, "api", 1), Root(root).workspaces["work"])


def test_split_markers():
    block = "<<<<<<< local\nmine {n}\n=======\ntheirs {n}\n>>>>>>> remote"
    text = f"top\n{block.format(n=1)}\nmiddle\n{block.format(n=2)}\nend"
    assert split_markers(text) == (
        "top\nmine 1\nmiddle\nmine 2\nend",
        "top\ntheirs 1\nmiddle\ntheirs 2\nend",
    )
    diff3 = "a\n<<<<<<< local\nL\n||||||| base\nB\n=======\nR\n>>>>>>> remote\nz"
    assert split_markers(diff3) == ("a\nL\nz", "a\nR\nz")
    assert split_markers("no markers here") is None
    assert split_markers("<<<<<<< local\nL\n=======\nR\n") is None  # never closed
    assert split_markers("x\n=======\ny\n>>>>>>> remote") is None  # never opened
    assert split_markers("<<<<<<< local\nL\n>>>>>>> remote") is None  # no separator


def test_conflict_info_title(env):
    root, _ = _conflict(env, title="One local")
    root_, it = _item(root)
    assert it is not None and it.conflict
    info = ops.conflict_info(root_, it)
    assert info.address == ADDR and info.key == it.key and info.revision == revision(it.path)
    assert [f.field for f in info.fields] == ["title"]
    f = info.fields[0]
    assert (f.mine, f.theirs) == ("One local", "One remote")
    assert f.note == "GitLab has: One remote"
    assert [c.address for c in ops.conflicts(root)] == [ADDR]


def test_resolve_theirs_clears_conflict(env):
    root, _ = _conflict(env, title="One local")
    res = ops.resolve_conflict(root, ADDR, "title", "theirs")
    L = _fm(root)
    assert L.rec is not None and L.rec["title"] == "One remote"
    assert L.conflict is None
    assert "conflict:" not in issue_file(root, "api", 1).read_text()
    root_, it = _item(root)
    assert it is not None and it.conflict is False
    assert ops.unpushed_fields(root_, it) == []
    assert res.revision == revision(it.path)
    assert [e.msg for e in res.report.entries] == [f"{ADDR}: conflict in title resolved (theirs)"]
    assert ops.conflicts(root) == []


def test_resolve_one_of_two_keeps_other(env):
    root, _ = _conflict(env, title="One local", due="2027-03-03")
    root_, it = _item(root)
    assert it is not None
    assert sorted(f.field for f in ops.conflict_info(root_, it).fields) == ["due", "title"]
    ops.resolve_conflict(root, ADDR, "title", "mine")
    L = _fm(root)
    assert L.rec is not None and L.rec["title"] == "One local"
    assert L.conflict is not None and list(L.conflict) == ["due"]
    _, it = _item(root)
    assert it is not None and it.conflict


def test_resolve_description_mine(env):
    root, a = _conflict(env)
    path = issue_file(root, "api", 1)
    set_description(path, "first\nsecond LOCAL\nthird")
    a.edit("group/api", 1, description="first\nsecond REMOTE\nthird")
    remote_ops.sync(root, push=True, remotes=["a"])
    assert "<<<<<<<" in path.read_text()
    root_, it = _item(root)
    assert it is not None and it.conflict
    [f] = ops.conflict_info(root_, it).fields
    assert f.field == "description"
    assert (f.mine, f.theirs) == ("first\nsecond LOCAL\nthird", "first\nsecond REMOTE\nthird")
    ops.resolve_conflict(root, ADDR, "description", "mine")
    text = path.read_text()
    assert "<<<<<<<" not in text and ">>>>>>>" not in text and "conflict:" not in text
    L = _fm(root)
    assert L.rec is not None and L.rec["description"] == "first\nsecond LOCAL\nthird"
    _, it = _item(root)
    assert it is not None and it.conflict is False


def test_resolve_value_validated(env):
    root, _ = _conflict(env)
    path = issue_file(root, "api", 1)
    fm_edit(path, conflict={"priority": "GitLab has: 2"})
    before = path.read_bytes()
    with pytest.raises(Refused, match="priority must be 0 to 3"):
        ops.resolve_conflict(root, ADDR, "priority", "value", 7)
    with pytest.raises(Refused, match=f"{ADDR}: no conflict in title"):
        ops.resolve_conflict(root, ADDR, "title", "mine")
    with pytest.raises(Refused, match=f"{ADDR}: no conflict in bogus"):
        ops.resolve_conflict(root, ADDR, "bogus", "mine")
    with pytest.raises(Refused, match="changed since revision"):
        ops.resolve_conflict(root, ADDR, "priority", "value", 2, revision="stale")
    assert path.read_bytes() == before
    res = ops.resolve_conflict(root, ADDR, "priority", "value", 2, revision=revision(path))
    L = _fm(root)
    assert L.rec is not None and L.rec["priority"] == 2 and L.conflict is None
    assert res.revision == revision(path)


def test_resolve_non_field_key_only_mine(env):
    root, _ = _conflict(env)
    path = issue_file(root, "api", 1)
    fm_edit(path, conflict={"weird": "hand-written"})
    with pytest.raises(Refused, match="only mine"):
        ops.resolve_conflict(root, ADDR, "weird", "theirs")
    ops.resolve_conflict(root, ADDR, "weird", "mine")
    assert _fm(root).conflict is None


def test_resolve_logged_not_undoable(env):
    root, _ = _conflict(env, title="One local")
    res = ops.resolve_conflict(root, ADDR, "title", "value", "Merged title")
    entry = oplog.read(root)[0]
    assert entry.id == res.entry_id
    assert (entry.kind, entry.origin, entry.addresses) == ("conflict", "cli", [ADDR])
    assert entry.targets[0].fields["title"] == {"old": "One local", "new": "Merged title"}
    reason = undo.undoable(root, entry)
    assert reason is not None and "can't be undone" in reason

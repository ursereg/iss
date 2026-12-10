"""Local repos (design 1.1): numbers at creation, comments filed without a server."""

from helpers import run

from iss import oplog, ops
from iss.issuefile import set_new_comment, split_file

MGMT = ("work", "mgmt", "mgmt")


def mgmt_dir(root):
    return root.joinpath(*MGMT)


def test_local_new_issue_numbered_at_once(local_env, capsys, monkeypatch):
    root, _, _ = local_env
    monkeypatch.chdir(root)
    run("new", "work/mgmt/mgmt", "Plan Q1 #mgmt")
    out = capsys.readouterr().out
    f = mgmt_dir(root) / "1-plan-q1.md"
    assert f.exists() and not list(mgmt_dir(root).glob("new-*.md"))
    text = f.read_text()
    assert "iid: 1\n" in text and "author: max\n" in text and "updated: " in text
    assert "created work/mgmt/mgmt/1-plan-q1.md (me:mgmt#1)" in out
    assert "GitLab" not in out
    assert "isn't a label" not in out
    assert "[mgmt#1](" in (root / "work" / "BOARD.md").read_text()
    run("board")
    assert "isn't a label" not in capsys.readouterr().out


def test_gitlab_new_message_unchanged(local_env, capsys):
    run("new", "work/example/api", "Write docs")
    assert "(pushed to GitLab on next `iss sync`)" in capsys.readouterr().out


def test_numbers_never_reused_after_delete(local_env):
    root, _, _ = local_env
    assert ops.new_issue(root, "work/mgmt/mgmt", "One").address == "me:mgmt#1"
    assert ops.new_issue(root, "work/mgmt/mgmt", "Two").address == "me:mgmt#2"
    run("delete", "me:mgmt#2")
    res = ops.new_issue(root, "work/mgmt/mgmt", "Three")
    assert res.address == "me:mgmt#3"
    assert (mgmt_dir(root) / "3-three.md").exists()


def test_number_follows_hand_written_files(local_env):
    root, _, _ = local_env
    d = mgmt_dir(root)
    d.mkdir(parents=True)
    (d / "7-x.md").write_text("---\niid: 7\ntitle: x\n---\nbody\n")
    assert ops.new_issue(root, "work/mgmt/mgmt", "Next").address == "me:mgmt#8"


def _waiting(root, text="looked at it"):
    res = ops.new_issue(root, "work/mgmt/mgmt", "Plan")
    assert res.item is not None
    set_new_comment(res.item.path, text)
    return res.item.path


def _assert_filed(root, f, text="looked at it"):
    body = f.read_text()
    comments, new = body.split("## New comment", 1)
    assert "## Comments" in comments and "### @max · " in comments and text in comments
    assert "_none_" not in comments
    assert new.strip() == ""
    e = next(e for e in oplog.read(root) if e.origin == "external")
    t = e.targets[0]
    assert t.comment_filed and t.address == "me:mgmt#1"
    assert any(r["msg"] == "#1: comment filed" and r["address"] == "me:mgmt#1" for r in e.report)


def test_comment_filed_by_board(local_env, capsys):
    root, _, _ = local_env
    f = _waiting(root)
    run("board")
    _assert_filed(root, f)
    assert "#1: comment filed" in capsys.readouterr().out


def test_comment_filed_by_sync_local_remote(local_env):
    root, _, _ = local_env
    f = _waiting(root)
    run("sync", "-r", "me")
    _assert_filed(root, f)


def test_comment_filed_by_pull(local_env):
    root, _, _ = local_env
    f = _waiting(root)
    run("pull")
    _assert_filed(root, f)


def test_comment_filed_by_other_workspace_command(local_env):
    """Every local repo of every workspace, whatever the command selected."""
    root, _, _ = local_env
    (root / "home").mkdir()
    (root / "home" / "workspace.yaml").write_text((root / "work" / "workspace.yaml").read_text())
    (root / "home" / "p").mkdir()
    (root / "home" / "p" / "project.yaml").write_text("repos:\n  api: a:group/api\n")
    f = _waiting(root)
    run("board", "home")
    _assert_filed(root, f)


def test_edit_files_local_comment_at_once(local_env):
    root, _, _ = local_env
    res = ops.new_issue(root, "work/mgmt/mgmt", "Plan")
    assert res.item is not None
    ops.edit_issue(root, "me:mgmt#1", {}, new_comment="noted")
    comments, new = res.item.path.read_text().split("## New comment", 1)
    assert "### @max · " in comments and "noted" in comments and new.strip() == ""


def test_hand_made_local_file_numbered_and_todo_link_follows(local_env, capsys):
    root, _, _ = local_env
    ops.new_issue(root, "work/mgmt/mgmt", "First")
    d = mgmt_dir(root)
    (d / "new-idea.md").write_text("---\ntitle: Idea\n---\nsome thought\n")
    todo = root / "TODO.md"
    todo.write_text(todo.read_text() + "\n## Next\n\n- [ ] [mgmt#new](work/mgmt/mgmt/new-idea.md) Idea\n")
    run("board")
    out = capsys.readouterr().out
    assert not (d / "new-idea.md").exists()
    f = d / "2-idea.md"
    fm, body = split_file(f.read_text())
    assert fm["iid"] == 2 and fm["author"] == "max" and fm["updated"] and body == "some thought\n"
    assert "new-idea.md → 2-idea.md: numbered #2" in out
    t = todo.read_text()
    assert "work/mgmt/mgmt/2-idea.md" in t and "new-idea.md" not in t and "[mgmt#2]" in t
    assert ops.new_issue(root, "work/mgmt/mgmt", "Third").address == "me:mgmt#3"


def test_dry_run_files_no_local_comment(local_env, capsys):
    root, _, _ = local_env
    f = _waiting(root)
    d = mgmt_dir(root)
    hand = d / "new-idea.md"
    hand.write_text("---\ntitle: Idea\n---\n")
    before, hand_before = f.read_bytes(), hand.read_bytes()
    n = len(oplog.read(root))
    state = (root / ".sync" / "state.json").read_bytes()
    run("sync", "-n")
    out = capsys.readouterr().out
    assert f.read_bytes() == before and hand.read_bytes() == hand_before
    assert len(oplog.read(root)) == n
    assert (root / ".sync" / "state.json").read_bytes() == state
    assert "#1: would file comment" in out
    assert "new-idea.md: would number" in out

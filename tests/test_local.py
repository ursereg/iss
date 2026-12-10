"""Local repos (design 1.1): numbers at creation, comments filed without a server."""

import pytest
from helpers import run

from iss import oplog, ops, remote_ops
from iss.config import Root
from iss.errors import UserError
from iss.issuefile import set_new_comment, split_file, update_frontmatter
from iss.lists import all_items
from iss.ops import ChangeSet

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


# Task 18: nothing to push, no server


def test_local_issue_never_modified_or_unpushed(local_env, capsys):
    root, _, _ = local_env
    res = ops.new_issue(root, "work/mgmt/mgmt", "Plan")
    assert res.item is not None
    update_frontmatter(res.item.path, {"title": "Plan Q2"})
    capsys.readouterr()
    run("status")
    out = capsys.readouterr().out
    assert "mgmt" not in out, out
    st = ops.status(root)
    assert not any(c.address.startswith("me:") for c in st.changed)
    assert not [a for a in st.new_issues if a.startswith("me:")]
    assert "work/mgmt/mgmt" not in st.never_synced
    r = Root(root)
    it = all_items(r)["work/mgmt/mgmt/1-plan.md"]
    assert ops.unpushed_fields(r, it) == []


def test_sync_r_local_touches_no_server(local_env):
    root, a, b = local_env
    ops.new_issue(root, "work/mgmt/mgmt", "Plan")
    na, nb = len(a.calls), len(b.calls)
    run("sync", "-r", "me")
    assert len(a.calls) == na and len(b.calls) == nb


def test_sync_progress_total_excludes_local(local_env):
    root, _, _ = local_env
    seen = []
    remote_ops.sync(root, push=True, remotes=["a"], progress=seen.append)
    assert seen and all(p.total == 1 for p in seen)
    assert all(p.remote != "me" for p in seen)


def test_full_sync_skips_local_repo(local_env):
    root, a, b = local_env
    res = ops.new_issue(root, "work/mgmt/mgmt", "Plan")
    assert res.item is not None
    run("sync")  # files the item and refreshes lists once
    before = res.item.path.read_bytes()
    run("sync")
    run("pull")
    assert not [c for c in a.calls + b.calls if "mgmt" in c[1]]
    assert res.item.path.read_bytes() == before


def test_check_lists_local_remote(local_env, capsys):
    root, _, _ = local_env
    capsys.readouterr()
    run("check")
    out = capsys.readouterr().out
    assert "✓ me  local\n" in out
    assert "me: no username" not in out
    c = next(c for c in remote_ops.check(root) if c.name == "me")
    assert c.local and c.ok and c.url is None


def test_boards_refuses_local_remote(local_env):
    root, _, _ = local_env
    with pytest.raises(UserError, match="me is a local remote; it has no boards"):
        remote_ops.boards(root, "mgmt", "me")


def test_boards_default_remote_ignores_local(env):
    root, a, _ = env
    (root / "iss.yaml").write_text(f'remotes:\n  a: {{url: "{a.url}", token_env: TOK}}\n  me: {{local: true}}\n')
    a.boards[("groups", "group")] = []
    assert remote_ops.boards(root, "group").boards == []


def test_labels_skip_local_repo(local_env):
    root, a, b = local_env
    res = remote_ops.labels(root)
    assert all(not r.repo.startswith("work/mgmt") for r in res.repos)
    assert not [w for w, _ in res.report.lines if "mgmt" in w]


def test_ignore_synced_keeps_local_issues_tracked(local_env):
    root, _, _ = local_env
    (root / "iss.yaml").write_text((root / "iss.yaml").read_text() + "ignore_synced: true\n")
    ops.new_issue(root, "work/mgmt/mgmt", "Plan")
    run("board")
    gi = (root / ".gitignore").read_text()
    assert "/work/mgmt/mgmt/" not in gi
    assert "/work/example/api/\n" in gi and "/work/mgmt/INDEX.md\n" in gi


def test_local_list_edits_apply(local_env):
    root, _, _ = local_env
    res = ops.new_issue(root, "work/mgmt/mgmt", "Plan")
    assert res.item is not None
    line = next(l for l in (root / "work" / "BOARD.md").read_text().splitlines() if "[mgmt#1]" in l)
    todo = root / "TODO.md"
    todo.write_text(todo.read_text() + "\n## Now\n\n" + line.replace("[ ]", "[/]", 1) + "\n")
    run("board")
    fm, _ = split_file(res.item.path.read_text())
    assert fm["column"] == "doing"


MARKERS = "how to fix:\n<<<<<<< HEAD\nours\n=======\ntheirs\n>>>>>>> branch\n"


def test_local_issue_with_markers_never_conflicts(local_env, capsys):
    root, _, _ = local_env
    run("new", "work/mgmt/mgmt", "Notes", "-b", MARKERS)
    it = next(i for i in all_items(Root(root)).values() if i.rec["title"] == "Notes")
    assert it.rec["description"].startswith("how to fix:") and not it.conflict
    st = ops.status(root)
    assert st.conflicts == []
    capsys.readouterr()
    run("status")
    assert "conflict" not in capsys.readouterr().out
    ops.edit_issue(root, "me:mgmt#1", {"priority": 2})
    out = ops.bulk_edit(root, ["me:mgmt#1"], ChangeSet(fields={"priority": 3}))
    assert all(p.ok for p in out.results)
    run("board")
    assert "⚠" not in (root / "work" / "BOARD.md").read_text()


def test_number_skips_unreadable_files(local_env):
    root, _, _ = local_env
    d = mgmt_dir(root)
    d.mkdir(parents=True)
    (d / "1-a.md").write_text("---\niid: 1\ntitle: A\n---\n\nx\n")
    (d / "2-b.md").write_text("---\niid: 2\ntitle: [unclosed\n---\n\nx\n")
    (d / "5-notes.md").write_text("not front matter at all\n")
    assert ops.new_issue(root, "work/mgmt/mgmt", "C").address == "me:mgmt#6"


def test_delete_relative_path_from_cwd(local_env, monkeypatch):
    root, _, _ = local_env
    res = ops.new_issue(root, "work/mgmt/mgmt", "Task")
    assert res.item is not None
    monkeypatch.chdir(mgmt_dir(root))
    run("delete", res.item.path.name)
    assert not res.item.path.exists()


def test_renames_collected_as_addresses(local_env):
    from iss.session import collect_renames

    root, _, _ = local_env
    ops.new_issue(root, "work/mgmt/mgmt", "First")
    (mgmt_dir(root) / "new-idea.md").write_text("---\ntitle: Idea\n---\nsome thought\n")
    ops.refresh(root)  # outside a collector: nothing to tell, nothing kept
    (mgmt_dir(root) / "new-plan.md").write_text("---\ntitle: Plan\n---\n")
    with collect_renames() as renamed:
        ops.edit_issue(root, "me:mgmt#1", {"priority": 1})
    assert renamed == {"me:mgmt#new-plan": "me:mgmt#3"}
    with collect_renames() as nothing:
        ops.edit_issue(root, "me:mgmt#1", {"priority": 2})
    assert nothing == {}

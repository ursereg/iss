"""Moving a local issue to another local repo (`ops.move_issue`), its undo and `iss move`."""

import json

import pytest
from helpers import run

from iss import oplog, ops
from iss.config import Root
from iss.errors import Refused, UserError
from iss.issuefile import read_comments
from iss.lists import BUBBLE, item_at, render_line
from iss.ops import relocate
from iss.session import collect_renames, session
from iss.undo import undo, undo_status

OLD_KEY = "work/mgmt/mgmt/1-plan.md"


@pytest.fixture
def two_locals(local_env):
    root, _, _ = local_env
    (root / "lab").mkdir()
    (root / "lab" / "workspace.yaml").write_text('columns: {todo: "status::todo", doing: "status::doing"}\n')
    (root / "lab" / "proj").mkdir()
    (root / "lab" / "proj" / "project.yaml").write_text("repos:\n  notes: me:notes\n")
    return root


def item(root, key):
    it = item_at(Root(root), root / key)
    assert it is not None, key
    return it


def snapshot(root):
    """Every file under the root except the lock, by relative path."""
    return {
        p.relative_to(root).as_posix(): p.read_bytes()
        for p in sorted(root.rglob("*"))
        if p.is_file() and p.name != "lock" and ".git" not in p.parts
    }


def write_todo(root, *lines):
    (root / "TODO.md").write_text(
        "# TODO\n\n## Now\n\n" + "".join(l + "\n" for l in lines) + "\n## Later\n\n- [ ] keep\n"
    )


def test_move_keeps_content_and_takes_next_number(two_locals):
    root = two_locals
    res = ops.new_issue(root, "work/mgmt/mgmt", "Plan #doing #ops !! [2026-12-20] est:2h", body="why\n- [ ] a")
    ops.edit_issue(root, res.address, {}, new_comment="first look")
    ops.new_issue(root, "lab/proj/notes", "One")
    ops.new_issue(root, "lab/proj/notes", "Two")
    old_path = root / OLD_KEY
    before = item(root, OLD_KEY)
    comments = read_comments(old_path)
    assert comments
    moved = ops.move_issue(root, "me:mgmt#1", "lab/proj/notes")
    assert moved.address == "me:notes#3"
    new_path = root / "lab/proj/notes/3-plan.md"
    assert new_path.exists() and not old_path.exists()
    after = item(root, "lab/proj/notes/3-plan.md")
    for f in ("title", "description", "tags", "priority", "due", "estimate", "column", "closed"):
        assert after.rec[f] == before.rec[f], f
    assert read_comments(new_path) == comments
    assert after.meta["iid"] == 3
    assert moved.revision and moved.item is not None and moved.item.key == "lab/proj/notes/3-plan.md"
    e = oplog.read(root)[0]
    assert e.kind == "move" and e.addresses == ["me:mgmt#1", "me:notes#3"]
    t = e.targets[0]
    assert (t.address, t.key, t.repo) == ("me:mgmt#1", OLD_KEY, "work/mgmt/mgmt")
    assert (t.to_address, t.to_key, t.to_repo) == ("me:notes#3", "lab/proj/notes/3-plan.md", "lab/proj/notes")
    assert t.fields == {}
    assert "[notes#3](" in (root / "lab" / "BOARD.md").read_text()
    assert "[mgmt#1](" not in (root / "work" / "BOARD.md").read_text()


def test_move_column_kept_or_default(two_locals):
    root = two_locals
    ops.new_issue(root, "work/mgmt/mgmt", "Plan #doing")
    ops.new_issue(root, "work/mgmt/mgmt", "Hold #on_hold")
    kept = ops.move_issue(root, "me:mgmt#1", "lab/proj/notes")
    assert kept.item is not None and kept.item.rec["column"] == "doing" and kept.column is None
    assert oplog.read(root)[0].targets[0].fields == {}
    res = ops.move_issue(root, "me:mgmt#2", "lab/proj/notes")
    assert res.item is not None and res.item.rec["column"] == "todo"
    assert res.column == ("on_hold", "todo")
    assert oplog.read(root)[0].targets[0].fields == {"column": {"old": "on_hold", "new": "todo"}}
    assert any("column on_hold → todo" in msg for _, msg in res.report.lines)


def test_move_rewrites_todo_lines(two_locals):
    root = two_locals
    ops.new_issue(root, "work/mgmt/mgmt", "Plan #doing")
    r = Root(root)
    r.state.bubbles.append(OLD_KEY)
    r.save_state()
    line = render_line(item(root, OLD_KEY), root, "  ") + " " + BUBBLE
    write_todo(root, "- [ ] mine", line, "- [ ] other")
    before = (root / "TODO.md").read_text().splitlines()
    ops.move_issue(root, "me:mgmt#1", "lab/proj/notes")
    after = (root / "TODO.md").read_text().splitlines()
    i = before.index(line)
    new = item(root, "lab/proj/notes/1-plan.md")
    assert after[i] == render_line(new, root, "  ") + " " + BUBBLE
    assert after[:i] + after[i + 1 :] == before[:i] + before[i + 1 :]
    assert Root(root).state.bubbles == ["lab/proj/notes/1-plan.md"]


def test_move_rewrites_board_relative_todo_line(two_locals):
    root = two_locals
    ops.new_issue(root, "work/mgmt/mgmt", "Plan")
    line = render_line(item(root, OLD_KEY), root / "work")  # as copied from work/BOARD.md
    assert "](mgmt/mgmt/1-plan.md)" in line
    write_todo(root, line)
    ops.move_issue(root, "me:mgmt#1", "lab/proj/notes")
    todo = (root / "TODO.md").read_text()
    assert render_line(item(root, "lab/proj/notes/1-plan.md"), root) in todo
    assert "](lab/proj/notes/1-plan.md)" in todo and "1-plan.md)" not in todo.replace("lab/proj/notes/1-plan.md)", "")


def test_move_into_repo_without_folder(two_locals):
    root = two_locals
    ops.new_issue(root, "work/mgmt/mgmt", "Plan")
    assert not (root / "lab/proj/notes").exists()
    res = ops.move_issue(root, "me:mgmt#1", "lab/proj/notes")
    assert res.address == "me:notes#1" and (root / "lab/proj/notes/1-plan.md").exists()
    undo(root, oplog.read(root)[0].id)
    assert (root / OLD_KEY).exists()
    assert (root / "lab/proj/notes").is_dir() and not list((root / "lab/proj/notes").iterdir())


def test_move_numbers_never_reused(two_locals):
    root = two_locals
    ops.new_issue(root, "work/mgmt/mgmt", "Plan")
    ops.move_issue(root, "me:mgmt#1", "lab/proj/notes")
    undo(root, oplog.read(root)[0].id)
    assert ops.new_issue(root, "lab/proj/notes", "x").address == "me:notes#2"


def test_move_by_repo_ref(two_locals):
    root = two_locals
    ops.new_issue(root, "work/mgmt/mgmt", "Plan")
    assert ops.move_issue(root, "me:mgmt#1", "me:notes").address == "me:notes#1"


@pytest.mark.parametrize(
    ("case", "error", "text"),
    [
        ("same", Refused, "me:mgmt#1 is already in work/mgmt/mgmt"),
        ("gitlab", Refused, "a:group/api#1 is a GitLab issue: only local issues can be moved"),
        ("draft", Refused, "a:group/api#new-draft is a GitLab issue: only local issues can be moved"),
        ("to_gitlab", Refused, "work/example/api is a GitLab repo: issues move only between local repos"),
        ("stale", Refused, "me:mgmt#1 changed since revision 0; reload it"),
        ("unknown", UserError, "no repo lab/proj/nope"),
    ],
)
def test_move_refusals(env, two_locals, case, error, text):
    root = two_locals
    _, a, _ = env
    ops.new_issue(root, "work/mgmt/mgmt", "Plan")
    a.add_issue("group/api", "Thing")
    run("pull", "-r", "a")
    ops.new_issue(root, "work/example/api", "Draft")
    address, to, rev = "me:mgmt#1", "lab/proj/notes", None
    if case == "same":
        to = "work/mgmt/mgmt"
    elif case == "gitlab":
        address = "a:group/api#1"
    elif case == "draft":
        address = "a:group/api#new-draft"
    elif case == "to_gitlab":
        to = "work/example/api"
    elif case == "stale":
        rev = "0"
    elif case == "unknown":
        to = "lab/proj/nope"
    files, log = snapshot(root), oplog.read(root)
    with pytest.raises(error) as exc:
        ops.move_issue(root, address, to, revision=rev)
    assert str(exc.value) == text
    assert snapshot(root) == files
    assert oplog.read(root) == log


def test_move_renames_collected(two_locals):
    root = two_locals
    ops.new_issue(root, "work/mgmt/mgmt", "Plan")
    with collect_renames() as renamed:
        ops.move_issue(root, "me:mgmt#1", "lab/proj/notes")
    assert renamed == {"me:mgmt#1": "me:notes#1"}
    with collect_renames() as back:
        undo(root, oplog.read(root)[0].id)
    assert back == {"me:notes#1": "me:mgmt#1"}


def _without_updated(text):
    return "\n".join(l for l in text.splitlines() if not l.startswith("updated: "))


def test_undo_move_restores_place_number_todo_column(two_locals):
    root = two_locals
    ops.new_issue(root, "work/mgmt/mgmt", "Plan #on_hold", body="why")
    line = render_line(item(root, OLD_KEY), root)
    write_todo(root, line)
    todo_before = (root / "TODO.md").read_text()
    content = (root / OLD_KEY).read_text()
    ops.move_issue(root, "me:mgmt#1", "lab/proj/notes")
    assert (root / "TODO.md").read_text() != todo_before
    res = undo(root, oplog.read(root)[0].id)
    assert not (root / "lab/proj/notes/1-plan.md").exists()
    assert _without_updated((root / OLD_KEY).read_text()) == _without_updated(content)
    assert item(root, OLD_KEY).rec["column"] == "on_hold"
    assert (root / "TODO.md").read_text() == todo_before
    e = oplog.read(root)[0]
    assert e.kind == "undo" and e.undoes == res.undone
    t = e.targets[0]
    assert (t.address, t.to_address) == ("me:notes#1", "me:mgmt#1")
    assert t.fields == {"column": {"old": "todo", "new": "on_hold"}}


def test_undo_move_keeps_later_edits(two_locals):
    root = two_locals
    ops.new_issue(root, "work/mgmt/mgmt", "Plan")
    move = ops.move_issue(root, "me:mgmt#1", "lab/proj/notes")
    ops.edit_issue(root, "me:notes#1", {"title": "Better plan"})
    undo(root, move.entry_id or "")
    it = item(root, OLD_KEY)
    assert it.rec["title"] == "Better plan" and it.meta["iid"] == 1


def test_undo_move_keeps_later_column_change(two_locals):
    root = two_locals
    ops.new_issue(root, "work/mgmt/mgmt", "Plan #on_hold")
    move = ops.move_issue(root, "me:mgmt#1", "lab/proj/notes")
    ops.edit_issue(root, "me:notes#1", {"column": "doing"})
    undo(root, move.entry_id or "")
    assert item(root, OLD_KEY).rec["column"] == "doing"  # not set back to on_hold
    assert oplog.read(root)[0].targets[0].fields == {}


def test_undo_move_column_unknown_in_source_goes_to_default(two_locals):
    root = two_locals
    ops.new_issue(root, "lab/proj/notes", "Idea #doing")
    src = "lab/proj/notes/1-idea.md"
    line = render_line(item(root, src), root)
    write_todo(root, line)
    todo_before = (root / "TODO.md").read_text()
    move = ops.move_issue(root, "me:notes#1", "work/mgmt/mgmt")
    ops.edit_issue(root, "me:mgmt#1", {"column": "on_hold"})  # lab has no on_hold
    res = undo(root, move.entry_id or "")
    it = item(root, src)  # readable again
    assert it.rec["column"] == "todo" and it.meta["iid"] == 1
    assert not (root / OLD_KEY).exists()
    assert (root / "TODO.md").read_text() == todo_before.replace(line, render_line(it, root))
    e = oplog.read(root)[0]
    assert e.kind == "undo" and e.id == res.entry_id
    assert e.targets[0].fields == {"column": {"old": "on_hold", "new": "todo"}}


def test_relocate_refuses_before_writing(two_locals):
    root = two_locals
    ops.new_issue(root, "work/mgmt/mgmt", "Hold #on_hold")
    files = snapshot(root)
    with pytest.raises(Refused, match="on_hold"), session(root, "cli", "move") as s:
        it = item(root, "work/mgmt/mgmt/1-hold.md")
        relocate(s, it, root / "lab/proj/notes/1-hold.md", {"iid": 1}, "me:mgmt#1", "me:notes#1")
    assert snapshot(root) == files


def test_move_and_undo_write_repo(two_locals):
    root = two_locals
    ops.new_issue(root, "work/mgmt/mgmt", "Plan")
    assert "repo: me:mgmt\n" in (root / OLD_KEY).read_text()
    move = ops.move_issue(root, "me:mgmt#1", "lab/proj/notes")
    text = (root / "lab/proj/notes/1-plan.md").read_text()
    assert "repo: me:notes\n" in text and "me:mgmt" not in text
    undo(root, move.entry_id or "")
    text = (root / OLD_KEY).read_text()
    assert "repo: me:mgmt\n" in text and "me:notes" not in text


@pytest.mark.parametrize(
    ("case", "text"),
    [
        ("path", "me:mgmt#1: 1-plan.md exists again"),
        ("number", "me:mgmt#1: number 1 is taken by 1-other.md"),
        ("gone", "me:notes#1: no such issue any more"),
    ],
)
def test_undo_move_refused(two_locals, case, text):
    root = two_locals
    ops.new_issue(root, "work/mgmt/mgmt", "Plan")
    move = ops.move_issue(root, "me:mgmt#1", "lab/proj/notes")
    if case == "path":
        (root / OLD_KEY).write_text("---\niid: 1\ntitle: back\n---\n")
    elif case == "number":
        (root / "work/mgmt/mgmt/1-other.md").write_text("---\niid: 1\ntitle: other\n---\n")
    else:
        (root / "lab/proj/notes/1-plan.md").unlink()
    run("board")  # the lists catch up with the hand-made change first
    files, log = snapshot(root), oplog.read(root)
    assert move.entry_id is not None
    assert undo_status(root, [oplog.read(root)[0]]) == {move.entry_id: text}
    with pytest.raises(Refused) as exc:
        undo(root, move.entry_id)
    assert str(exc.value) == text
    assert snapshot(root) == files
    assert oplog.read(root) == log


def test_undo_edit_before_move_refused(two_locals):
    root = two_locals
    ops.new_issue(root, "work/mgmt/mgmt", "Plan")
    edit = ops.edit_issue(root, "me:mgmt#1", {"title": "Better"})
    move = ops.move_issue(root, "me:mgmt#1", "lab/proj/notes")
    assert edit.entry_id is not None and move.entry_id is not None
    text = "me:mgmt#1: moved to me:notes#1; undo the move first"
    with pytest.raises(Refused) as exc:
        undo(root, edit.entry_id)
    assert str(exc.value) == text
    edit_entry = oplog.get(root, edit.entry_id)
    assert edit_entry is not None
    assert undo_status(root, [edit_entry]) == {edit.entry_id: text}
    undo(root, move.entry_id)
    undo(root, edit.entry_id)
    assert item(root, OLD_KEY).rec["title"] == "Plan"


def test_undo_move_after_second_move_refused(two_locals):
    root = two_locals
    (root / "lab" / "proj" / "project.yaml").write_text("repos:\n  notes: me:notes\n  ideas: me:ideas\n")
    ops.new_issue(root, "work/mgmt/mgmt", "Plan")
    first = ops.move_issue(root, "me:mgmt#1", "lab/proj/notes")
    ops.move_issue(root, "me:notes#1", "lab/proj/ideas")
    with pytest.raises(Refused) as exc:
        undo(root, first.entry_id or "")
    assert str(exc.value) == "me:notes#1: moved to me:ideas#1; undo the move first"


def test_old_log_entries_load(tmp_path):
    line = {
        "id": "abc",
        "time": "2026-12-01T10:00:00+00:00",
        "origin": "cli",
        "kind": "edit",
        "addresses": ["me:mgmt#1"],
        "targets": [
            {"address": "me:mgmt#1", "key": OLD_KEY, "repo": "work/mgmt/mgmt", "fields": {}, "comment_filed": False}
        ],
    }
    p = oplog.log_path(tmp_path)
    p.parent.mkdir(parents=True)
    p.write_text(json.dumps(line) + "\n")
    (e,) = oplog.read(tmp_path)
    t = e.targets[0]
    assert t.to_address is None and t.to_key is None and t.to_repo is None


def test_cli_move_prints_old_and_new(two_locals, capsys):
    root = two_locals
    ops.new_issue(root, "work/mgmt/mgmt", "Plan #doing")
    ops.new_issue(root, "work/mgmt/mgmt", "Hold #on_hold")
    capsys.readouterr()
    run("move", "me:mgmt#1", "lab/proj/notes")
    assert capsys.readouterr().out == "moved me:mgmt#1 → me:notes#1\n"
    run("move", "me:mgmt#2", "me:notes")
    assert capsys.readouterr().out == "moved me:mgmt#2 → me:notes#2\n  column: on_hold → todo\n"

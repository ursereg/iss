import difflib

import pytest
from helpers import run

from iss import oplog
from iss.errors import Refused
from iss.issuefile import revision
from iss.lists import TODO_HEADER
from iss.todo import (
    add_heading,
    insert_line,
    move_line,
    parse_task,
    parse_todo,
    remove_heading,
    remove_line,
    rename_heading,
    render_task,
    todo_add,
    todo_add_heading,
    todo_add_task,
    todo_edit_task,
    todo_move,
    todo_read,
    todo_remove,
    todo_remove_heading,
    todo_rename_heading,
    todo_task_to_issue,
)

ISSUE = "- [ ] [api#1](work/example/api/1-fix.md) fix it #todo"
TASK = "- [/] send minutes #meeting ! [2026-12-09] est:1h"

SAMPLE = [
    "# TODO",  # 0
    "",  # 1
    "## inbox",  # 2
    ISSUE,  # 3
    TASK,  # 4
    "### note",  # 5
    "",  # 6
    "[a](x.md)",  # 7
    "",  # 8
    "## New import",  # 9
    "- [ ] call bob",  # 10
    "",  # 11
]


def test_parse_todo_kinds():
    got = [(t.index, t.kind, t.heading) for t in parse_todo("\n".join(SAMPLE) + "\n")]
    assert got == [
        (0, "other", None),
        (1, "other", None),
        (2, "heading", "inbox"),
        (3, "issue", "inbox"),
        (4, "task", "inbox"),
        (5, "other", "inbox"),
        (6, "other", "inbox"),
        (7, "other", "inbox"),
        (8, "other", "inbox"),
        (9, "heading", "New import"),
        (10, "task", "New import"),
        (11, "other", "New import"),
    ]
    lines = parse_todo("\n".join(SAMPLE))
    assert lines[3].parsed is not None and lines[3].parsed["link"] == "work/example/api/1-fix.md"
    assert lines[4].parsed is not None and lines[4].parsed["title"] == "send minutes"
    assert lines[0].parsed is None and lines[2].parsed is None
    assert lines[3].text == ISSUE
    assert lines[3].key is None and lines[3].address is None


def test_task_roundtrip():
    for line in [
        TASK,
        "- [ ] call bob",
        "  - [x] nested thing #a #b !!! est:30m",
        "- [ ] ~~dropped idea #x~~",
        "- [ ] #only-tag",
    ]:
        t = parse_task(line)
        assert t is not None and render_task(t) == line
    t = parse_task("- [ ] send minutes ! [2026-12-09] #meeting")
    assert t is not None
    assert t["title"] == "send minutes"
    assert t["tags"] == ["meeting"]
    assert t["priority"] == 1
    assert t["due"] == "2026-12-09"
    assert t["est"] is None
    assert t["indent"] == "" and t["mark"] == " "
    assert parse_task(ISSUE) is None
    assert parse_task("## inbox") is None
    assert parse_task("[a](x.md)") is None


def test_struck_task():
    t = parse_task("- [x] ~~old thing #a~~")
    assert t is not None and t["struck"] is True and t["title"] == "old thing" and t["tags"] == ["a"]
    t = parse_task("- [ ] ~~old~~ thing #a")
    assert t is not None and t["struck"] is None and t["title"] == "old thing"
    t = parse_task("- [ ] plain")
    assert t is not None and t["struck"] is False
    assert render_task({**t, "struck": True}) == "- [ ] ~~plain~~"


def test_insert_line_end_of_section_before_blanks():
    out = insert_line(SAMPLE, "inbox", "- [ ] new")
    assert out == [*SAMPLE[:8], "- [ ] new", *SAMPLE[8:]]
    out = insert_line(SAMPLE, "New import", "- [ ] new")
    assert out == [*SAMPLE[:11], "- [ ] new", ""]
    out = insert_line(["## a", "x"], None, "- [ ] new")
    assert out == ["## a", "x", "- [ ] new"]
    out = insert_line(["## a"], "a", "- [ ] new")
    assert out == ["## a", "- [ ] new"]
    with pytest.raises(ValueError, match=r"no heading “zzz” in TODO\.md"):
        insert_line(SAMPLE, "zzz", "- [ ] new")
    assert SAMPLE[3] == ISSUE  # input not modified


def test_move_line_before_and_to_heading():
    assert move_line(SAMPLE, 4, before=3) == [*SAMPLE[:3], TASK, ISSUE, *SAMPLE[5:]]
    assert move_line(SAMPLE, 3, before=5) == [*SAMPLE[:3], TASK, ISSUE, *SAMPLE[5:]]
    assert move_line(SAMPLE, 3, before=4) == SAMPLE
    assert move_line(SAMPLE, 3, before=len(SAMPLE)) == [*SAMPLE[:3], *SAMPLE[4:], ISSUE]
    out = move_line(SAMPLE, 3, heading="New import")
    assert out == [*SAMPLE[:3], *SAMPLE[4:11], ISSUE, ""]
    out = move_line(SAMPLE, 10, heading="inbox")
    assert out == [*SAMPLE[:8], "- [ ] call bob", *SAMPLE[8:10], ""]
    with pytest.raises(ValueError, match="exactly one"):
        move_line(SAMPLE, 3)
    with pytest.raises(ValueError, match="exactly one"):
        move_line(SAMPLE, 3, before=0, heading="inbox")
    with pytest.raises(ValueError, match="no heading"):
        move_line(SAMPLE, 3, heading="nope")


def test_remove_line():
    assert remove_line(SAMPLE, 3) == [*SAMPLE[:3], *SAMPLE[4:]]
    assert remove_line(SAMPLE, 10) == [*SAMPLE[:10], ""]


def test_heading_add_rename_remove():
    out = add_heading(SAMPLE, "Later on")
    assert out == [*SAMPLE, "## Later on"]
    out = add_heading(["## a", "x"], "b")
    assert out == ["## a", "x", "", "## b"]
    assert add_heading([], "a") == ["## a"]
    out = add_heading(SAMPLE, "First", before="New import")
    assert out == [*SAMPLE[:9], "## First", "", *SAMPLE[9:]]
    with pytest.raises(ValueError, match="no heading"):
        add_heading(SAMPLE, "x", before="nope")

    out = rename_heading(SAMPLE, "inbox", "Next up")
    assert out == [*SAMPLE[:2], "## Next up", *SAMPLE[3:]]
    with pytest.raises(ValueError, match="no heading"):
        rename_heading(SAMPLE, "nope", "x")

    out = remove_heading(SAMPLE, "New import")
    assert out == [*SAMPLE[:9], "- [ ] call bob", ""]
    out = remove_heading(["## a", "", "x"], "a")
    assert out == ["x"]
    out = remove_heading(["## a", "x"], "a")
    assert out == ["x"]
    assert [t.heading for t in parse_todo("\n".join(remove_heading(SAMPLE, "New import")))][-2] == "inbox"


def test_duplicate_heading_refused():
    with pytest.raises(ValueError, match="already"):
        add_heading(SAMPLE, "inbox")
    with pytest.raises(ValueError, match="already"):
        rename_heading(SAMPLE, "inbox", "New import")
    dup = ["## a", "- [ ] x", "## a", "y"]
    with pytest.raises(ValueError, match="several headings named “a”"):
        rename_heading(dup, "a", "b")
    with pytest.raises(ValueError, match="several headings named “a”"):
        remove_heading(dup, "a")
    with pytest.raises(ValueError, match="several headings named “a”"):
        insert_line(dup, "a", "- [ ] z")
    with pytest.raises(ValueError, match="several headings named “a”"):
        move_line(dup, 1, heading="a")
    with pytest.raises(ValueError, match="several headings named “a”"):
        add_heading(dup, "c", before="a")
    with pytest.raises(ValueError):
        add_heading(SAMPLE, "")
    with pytest.raises(ValueError):
        add_heading(SAMPLE, "two\nlines")


def test_bad_index_or_kind_refused():
    for i in [-1, len(SAMPLE), 99]:
        with pytest.raises(ValueError, match="no line"):
            remove_line(SAMPLE, i)
        with pytest.raises(ValueError, match="no line"):
            move_line(SAMPLE, i, before=0)
    for i in [0, 1, 2, 5, 7]:
        with pytest.raises(ValueError, match="not an issue or task line"):
            remove_line(SAMPLE, i)
        with pytest.raises(ValueError, match="not an issue or task line"):
            move_line(SAMPLE, i, heading="inbox")
    for b in [-1, len(SAMPLE) + 1]:
        with pytest.raises(ValueError, match="no line"):
            move_line(SAMPLE, 3, before=b)


def _changed(a: list[str], b: list[str]) -> tuple[list[str], list[str]]:
    """Lines removed from a and lines added in b, per ndiff."""
    d = list(difflib.ndiff(a, b))
    return [x[2:] for x in d if x.startswith("- ")], [x[2:] for x in d if x.startswith("+ ")]


def test_transforms_touch_only_their_lines():
    lines = [
        "# My todo  ",
        "intro text with trailing space ",
        "",
        "## Today",
        ISSUE + "  ",
        "  - [ ] sub task   ",
        "### details",
        "see [notes](notes.md) here",
        "",
        "",
        "## Later",
        TASK,
        "[a](x.md)",
        "",
    ]
    snapshot = list(lines)

    assert _changed(lines, insert_line(lines, "Today", "- [ ] new")) == ([], ["- [ ] new"])
    assert _changed(lines, insert_line(lines, None, "- [ ] new")) == ([], ["- [ ] new"])
    removed, added = _changed(lines, move_line(lines, 4, heading="Later"))
    assert removed == [ISSUE + "  "] and added == [ISSUE + "  "]
    removed, added = _changed(lines, move_line(lines, 11, before=4))
    assert removed + added in ([TASK, TASK], [ISSUE + "  ", ISSUE + "  "])
    assert _changed(lines, remove_line(lines, 5)) == (["  - [ ] sub task   "], [])
    assert _changed(lines, add_heading(lines, "Someday")) == ([], ["## Someday"])
    assert _changed(lines, add_heading(lines, "Now", before="Later")) == ([], ["## Now", ""])
    assert _changed(lines, rename_heading(lines, "Later", "Soon")) == (["## Later"], ["## Soon"])
    assert _changed(lines, remove_heading(lines, "Later")) == (["## Later"], [])
    assert _changed(lines, remove_heading(lines, "Today")) == (["## Today"], [])
    # "#" and "###" are not TODO headings
    with pytest.raises(ValueError, match="no heading"):
        rename_heading(lines, "details", "x")
    with pytest.raises(ValueError, match="no heading"):
        rename_heading(lines, "My todo", "x")
    assert lines == snapshot


# --------------------------------------------------------------------------- operations (Task 19)

API_KEY = "work/example/api/1-fix.md"


def _api_issue(root):
    d = root / "work" / "example" / "api"
    d.mkdir(parents=True, exist_ok=True)
    (d / "1-fix.md").write_text("---\niid: 1\ntitle: fix it\n---\nbody\n")


def _todo_file(root, lines):
    """TODO.md with these lines, then `iss board` so its issue lines are in their rendered form."""
    _api_issue(root)
    (root / "TODO.md").write_text("\n".join(lines) + "\n")
    run("board")
    return (root / "TODO.md").read_text().splitlines()


def _lines(root):
    return (root / "TODO.md").read_text().splitlines()


def _api_line(root):
    return next(l for l in _lines(root) if "[api#1]" in l)


BASIC = ["# TODO", "", "## inbox", f"- [ ] [api#1]({API_KEY}) x", "- [ ] send minutes", "", "## week", ""]


def test_todo_read_structure(env):
    root, _, _ = env
    _todo_file(root, BASIC)
    st = todo_read(root)
    assert st.revision == revision(root / "TODO.md")
    kinds = [(t.index, t.kind, t.heading) for t in st.lines]
    assert kinds[2] == (2, "heading", "inbox") and kinds[6] == (6, "heading", "week")
    issue = st.lines[3]
    assert issue.kind == "issue" and issue.address == "a:group/api#1" and issue.key == API_KEY
    task = st.lines[4]
    assert task.kind == "task" and task.address is None and task.parsed is not None
    assert task.parsed["title"] == "send minutes"


def test_todo_read_writes_nothing(env):
    root, _, _ = env
    _api_issue(root)
    (root / "TODO.md").unlink(missing_ok=True)
    before = sorted(p for p in root.rglob("*"))
    st = todo_read(root)
    assert st.revision == "" and st.lines == []
    assert sorted(p for p in root.rglob("*")) == before
    assert not (root / ".sync" / "lock").exists()


def test_todo_add_under_heading_and_refuse_twice(env):
    root, _, _ = env
    _todo_file(root, ["# TODO", "", "## inbox", "- [ ] a task", "", "## week", ""])
    res = todo_add(root, "api#1", "inbox")
    assert res.structure is not None and res.entry_id
    lines = _lines(root)
    assert lines[4].startswith(f"- [ ] [api#1]({API_KEY}) fix it") and lines[5] == ""
    assert res.structure.lines[4].address == "a:group/api#1"
    with pytest.raises(Refused, match=r"api#1 is already in TODO\.md"):
        todo_add(root, "api#1", "week")


def test_todo_add_unknown_heading_or_issue(env):
    root, _, _ = env
    _todo_file(root, ["# TODO", "", "## inbox", ""])
    with pytest.raises(Refused, match="no heading “nowhere”"):
        todo_add(root, "api#1", "nowhere")
    with pytest.raises(Refused, match="api#9"):
        todo_add(root, "api#9", "inbox")


def test_todo_missing_file_created_with_header(env):
    root, _, _ = env
    _api_issue(root)
    run("board")
    (root / "TODO.md").unlink()
    todo_add(root, "api#1")
    text = (root / "TODO.md").read_text()
    assert text.startswith(TODO_HEADER.rstrip("\n") + "\n- [ ] [api#1](" + API_KEY)


def test_todo_move_and_remove(env):
    root, _, _ = env
    lines = _todo_file(root, BASIC)
    issue = lines[3]
    todo_move(root, 3, heading="week")
    assert _lines(root) == ["# TODO", "", "## inbox", "- [ ] send minutes", "", "## week", issue, ""]
    todo_move(root, 6, before=3)
    assert _lines(root) == ["# TODO", "", "## inbox", issue, "- [ ] send minutes", "", "## week", ""]
    todo_remove(root, 3)
    assert _lines(root) == ["# TODO", "", "## inbox", "- [ ] send minutes", "", "## week", ""]
    assert (root / API_KEY).exists()
    with pytest.raises(Refused, match="not an issue or task line"):
        todo_remove(root, 2)
    with pytest.raises(Refused, match="no line 99"):
        todo_move(root, 99, heading="week")


def test_todo_headings(env):
    root, _, _ = env
    _todo_file(root, ["# TODO", "", "## inbox", "- [ ] a", ""])
    todo_add_heading(root, "New import")
    assert _lines(root)[-2:] == ["", "## New import"]
    todo_add_heading(root, "first", before="inbox")
    assert _lines(root)[2:5] == ["## first", "", "## inbox"]
    todo_rename_heading(root, "New import", "later")
    assert _lines(root)[-1] == "## later"
    todo_remove_heading(root, "first")
    assert _lines(root) == ["# TODO", "", "## inbox", "- [ ] a", "", "## later"]
    with pytest.raises(Refused, match="already"):
        todo_add_heading(root, "inbox")
    with pytest.raises(Refused, match="no heading"):
        todo_remove_heading(root, "first")


def test_todo_tasks_add_and_edit(env):
    root, _, _ = env
    _todo_file(root, ["# TODO", "", "## inbox", f"- [ ] [api#1]({API_KEY}) x", "", "## week", ""])
    todo_add_task(root, "send minutes ! [2026-12-09] #meeting", "week")
    assert _lines(root)[-2:] == ["- [ ] send minutes #meeting ! [2026-12-09]", ""]
    n = len(_lines(root)) - 2
    todo_edit_task(root, n, struck=True)
    assert _lines(root)[n] == "- [ ] ~~send minutes #meeting ! [2026-12-09]~~"
    todo_edit_task(root, n, struck=False, mark="/", title="send notes", tags=["a", "#b"], priority=0, due="")
    assert _lines(root)[n] == "- [/] send notes #a #b"
    todo_edit_task(root, n, est="1h30m", due="2026-12-24")
    assert _lines(root)[n] == "- [/] send notes #a #b [2026-12-24] est:1h30m"
    todo_add_task(root, "~~gone~~")
    assert _lines(root)[-2:] == ["- [ ] ~~gone~~", ""]
    with pytest.raises(Refused, match="line 3 is an issue: edit the issue"):
        todo_edit_task(root, 3, struck=True)
    with pytest.raises(Refused, match="line 2 is not a plain task"):
        todo_edit_task(root, 2, struck=True)
    with pytest.raises(Refused):
        todo_edit_task(root, n, title="")
    with pytest.raises(Refused):
        todo_edit_task(root, n, priority=4)
    with pytest.raises(Refused):
        todo_edit_task(root, n, due="soon")
    with pytest.raises(Refused):
        todo_edit_task(root, n, est="lots")
    with pytest.raises(Refused):
        todo_edit_task(root, n, mark="xx")
    with pytest.raises(Refused):
        todo_add_task(root, "")
    with pytest.raises(Refused):
        todo_add_task(root, "two\nlines")


def test_todo_stale_revision_refused(env):
    root, _, _ = env
    _todo_file(root, BASIC)
    rev = todo_read(root).revision
    res = todo_add_heading(root, "x", revision=rev)
    assert res.structure is not None and res.structure.revision != rev
    n = len(oplog.read(root))
    before = (root / "TODO.md").read_bytes()
    with pytest.raises(Refused, match=f"TODO.md changed since revision {rev}; reload it"):
        todo_add_heading(root, "y", revision=rev)
    assert (root / "TODO.md").read_bytes() == before and len(oplog.read(root)) == n
    todo_add_heading(root, "y", revision=res.structure.revision)
    assert _lines(root)[-1] == "## y"


def test_todo_op_keeps_other_lines(env):
    root, _, _ = env
    start = [
        "# My todo  ",
        "intro text with trailing space ",
        "",
        "## Today",
        f"- [ ] [api#1]({API_KEY}) x",
        "  - [ ] sub task   ",
        "### details",
        "see [notes](notes.md) here",
        "",
        "",
        "## Later",
        "- [/] send minutes #meeting ! [2026-12-09] est:1h",
        "[a](x.md)",
        "",
    ]
    lines = _todo_file(root, start)
    issue = lines[4]
    assert lines[0] == "# My todo  " and lines[5] == "  - [ ] sub task   "

    def step(op, removed, added):
        before = _lines(root)
        op()
        assert _changed(before, _lines(root)) == (removed, added)

    step(lambda: todo_move(root, 4, heading="Later"), [issue], [issue])
    step(lambda: todo_move(root, _lines(root).index(issue), before=4), [issue], [issue])
    step(lambda: todo_remove(root, 5), ["  - [ ] sub task   "], [])
    step(lambda: todo_add_heading(root, "Someday"), [], ["## Someday"])
    step(lambda: todo_add_heading(root, "Now", before="Later"), [], ["## Now", ""])
    step(lambda: todo_rename_heading(root, "Later", "Soon"), ["## Later"], ["## Soon"])
    step(lambda: todo_remove_heading(root, "Now"), ["## Now", ""], [])
    step(lambda: todo_add_task(root, "call bob", "Today"), [], ["- [ ] call bob"])
    i = _lines(root).index("- [/] send minutes #meeting ! [2026-12-09] est:1h")
    step(
        lambda: todo_edit_task(root, i, mark="x"),
        ["- [/] send minutes #meeting ! [2026-12-09] est:1h"],
        ["- [x] send minutes #meeting ! [2026-12-09] est:1h"],
    )
    step(lambda: todo_remove(root, _lines(root).index(issue)), [issue], [])
    step(lambda: todo_add(root, "a:group/api#1", "Soon"), [], [issue])


def test_todo_op_logged_with_diff(env):
    root, _, _ = env
    _todo_file(root, BASIC)
    res = todo_move(root, 3, heading="week")
    e = oplog.read(root)[0]  # newest first
    assert e.id == res.entry_id and e.kind == "todo" and e.origin == "cli"
    assert e.addresses == ["a:group/api#1"] and e.todo_diff
    res = todo_add_heading(root, "later", origin="app")
    e = oplog.read(root)[0]  # newest first
    assert e.id == res.entry_id and e.kind == "todo" and e.origin == "app"
    assert e.addresses == [] and e.todo_diff


def _local_todo(root, task):
    lines = ["# TODO", "", "## inbox", "- [ ] other  ", "", "## week", task, "see [x](y.md) ", ""]
    (root / "TODO.md").write_text("\n".join(lines) + "\n")
    run("board")
    return _lines(root)


def test_task_to_local_issue(local_env):
    root, _, _ = local_env
    before = _local_todo(root, "- [/] call vendor #mgmt !! [2026-12-20] est:1h")
    i = before.index("- [/] call vendor #mgmt !! [2026-12-20] est:1h")
    n = len(oplog.read(root))
    res = todo_task_to_issue(root, i, "work/mgmt/mgmt", revision=revision(root / "TODO.md"))
    f = root / "work" / "mgmt" / "mgmt" / "1-call-vendor.md"
    text = f.read_text()
    for want in ["iid: 1\n", "author: max\n", "column: doing\n", "priority: 2\n", "due: '2026-12-20'\n"]:
        assert want in text
    assert "tags:\n- mgmt\n" in text or "tags: [mgmt]\n" in text
    assert "estimate: 1h\n" in text and "closed: false\n" in text and "updated: " in text
    after = _lines(root)
    assert len(after) == len(before)
    assert after[i].startswith("- [/] [mgmt#1](work/mgmt/mgmt/1-call-vendor.md) call vendor #doing #mgmt !!")
    assert [l for j, l in enumerate(after) if j != i] == [l for j, l in enumerate(before) if j != i]
    entries = oplog.read(root)[: len(oplog.read(root)) - n]  # newest first
    assert len(entries) == 1
    e = entries[0]
    assert e.kind == "new" and e.id == res.entry_id and e.todo_diff
    assert e.addresses == ["me:mgmt#1"]
    t = e.targets[0]
    assert (t.address, t.key, t.repo) == ("me:mgmt#1", "work/mgmt/mgmt/1-call-vendor.md", "work/mgmt/mgmt")
    assert t.revision == revision(f)
    assert res.structure is not None and res.structure.lines[i].address == "me:mgmt#1"


def test_task_to_issue_indent_and_struck(local_env):
    root, _, _ = local_env
    before = _local_todo(root, "  - [ ] ~~old idea~~")
    i = before.index("  - [ ] ~~old idea~~")
    todo_task_to_issue(root, i, "me:mgmt")
    f = root / "work" / "mgmt" / "mgmt" / "1-old-idea.md"
    assert "closed: true\n" in f.read_text()
    assert _lines(root)[i].startswith("  - [ ] ~~[mgmt#1](work/mgmt/mgmt/1-old-idea.md) old idea")


def test_task_to_issue_mark_without_column_uses_default(local_env):
    root, _, _ = local_env
    (root / "work" / "workspace.yaml").write_text(
        'columns: {todo: null, doing: "status::doing", done: "status::done"}\n'
    )
    before = _local_todo(root, "- [h] wait for bob")
    todo_task_to_issue(root, before.index("- [h] wait for bob"), "work/mgmt/mgmt")
    assert "column: todo\n" in (root / "work" / "mgmt" / "mgmt" / "1-wait-for-bob.md").read_text()


def test_task_to_issue_refusals(local_env):
    root, _, _ = local_env
    _api_issue(root)
    lines = ["# TODO", "", "## inbox", f"- [ ] [api#1]({API_KEY}) x", "- [ ] a task", ""]
    (root / "TODO.md").write_text("\n".join(lines) + "\n")
    run("board")
    before = (root / "TODO.md").read_bytes()
    n = len(oplog.read(root))
    mgmt = root / "work" / "mgmt" / "mgmt"
    files = sorted(mgmt.glob("*")) if mgmt.exists() else []
    with pytest.raises(Refused, match="work/example/api is not a local repo"):
        todo_task_to_issue(root, 4, "work/example/api")
    with pytest.raises(Refused, match="line 3 is not a plain task"):
        todo_task_to_issue(root, 3, "work/mgmt/mgmt")
    with pytest.raises(Refused, match="line 2 is not a plain task"):
        todo_task_to_issue(root, 2, "work/mgmt/mgmt")
    with pytest.raises(Refused, match="line 99 is not a plain task"):
        todo_task_to_issue(root, 99, "work/mgmt/mgmt")
    with pytest.raises(Refused, match="changed since revision"):
        todo_task_to_issue(root, 4, "work/mgmt/mgmt", revision="0" * 16)
    assert (root / "TODO.md").read_bytes() == before
    assert len(oplog.read(root)) == n
    assert (sorted(mgmt.glob("*")) if mgmt.exists() else []) == files

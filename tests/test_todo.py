import difflib

import pytest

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

import datetime as dt

import pytest
from pydantic import ValidationError

from iss.config import Root
from iss.issuefile import (
    MARK_COMMENTS,
    MARK_NEW,
    FrontMatter,
    IssueRecord,
    Note,
    append_comment,
    parse_body,
    read_local,
    render_issue,
    revision,
    set_description,
    set_new_comment,
    split_file,
)


def fm(**kw):
    return FrontMatter.model_validate({"title": "T", **kw})


def test_frontmatter_priority_forms():
    assert fm(priority="!!").priority == 2
    assert fm(priority="2").priority == 2
    assert fm(priority=5).priority == 3
    assert fm(priority=None).priority == 0


def test_frontmatter_estimate():
    assert fm(estimate="1h30m").estimate == 5400
    assert fm(estimate=2).estimate == 7200
    assert fm(estimate=None).estimate == 0


def test_frontmatter_due_date_object():
    assert fm(due=dt.date(2026, 12, 10)).due == "2026-12-10"
    with pytest.raises(ValidationError, match="YYYY-MM-DD"):
        fm(due="10.12.2026")


def test_frontmatter_tags_single_string():
    assert fm(tags="a").tags == ["a"]
    assert fm(tags=["#b", "a"]).tags == ["a", "b"]


def test_frontmatter_closed_string_refused():
    with pytest.raises(ValidationError, match="closed must be true or false"):
        fm(closed="true")


def test_frontmatter_unknown_key_refused():
    with pytest.raises(ValidationError, match="colum"):
        fm(colum="doing")


def test_frontmatter_title_empty():
    with pytest.raises(ValidationError, match="title is empty"):
        FrontMatter.model_validate({"title": "  "})
    assert fm(title=2024).title == "2024"


# field-level edits


def _repo(env):
    root = Root(env[0])
    ws = root.workspaces["work"]
    return ws, next(r for r in ws.repos if r.name == "api")


def _rec(description="old desc"):
    return IssueRecord(
        title="T",
        description=description,
        column="todo",
        closed=False,
        tags=[],
        priority=0,
        due=None,
        estimate=0,
    )


def _write(env, notes: list[Note] | None = None, new_comment=""):
    ws, repo = _repo(env)
    if notes is None:
        notes = [Note({"id": 1, "author": "ann", "created": "2026-12-01T08:00:00Z", "body": "first"})]
    rec = _rec()
    rec["column"] = ws.columns.default
    p = env[0] / "issue.md"
    p.write_text(render_issue(rec, {"iid": 1}, repo, notes, new_comment), encoding="utf-8")
    return p, ws


def _body(p):
    return split_file(p.read_bytes().decode())[1]


def _head(text):
    return text[: text.index("\n---\n", 4) + 5]


def test_set_description_keeps_rest(env):
    p, _ = _write(env, new_comment="waiting")
    before = p.read_bytes().decode()
    set_description(p, "new\ntext")
    after = p.read_bytes().decode()
    assert parse_body(_body(p)) == ("new\ntext", "waiting")
    assert _head(after) == _head(before)
    assert after[after.index(MARK_COMMENTS) :] == before[before.index(MARK_COMMENTS) :]
    assert after == _head(before) + "\nnew\ntext\n\n" + before[before.index(MARK_COMMENTS) :]


def test_set_new_comment_roundtrip(env):
    p, ws = _write(env)
    set_new_comment(p, "please look")
    L = read_local(p, ws)
    assert L.new_comment == "please look"
    assert L.rec and L.rec["description"] == "old desc"
    assert p.read_text().endswith("\n## New comment\n\nplease look\n")
    set_new_comment(p, "")
    L = read_local(p, ws)
    assert L.new_comment == ""
    assert L.rec and L.rec["description"] == "old desc"
    assert p.read_text().endswith("\n## New comment\n\n")


def test_append_comment_replaces_none(env):
    p, _ = _write(env, notes=[])
    assert "\n_none_\n" in p.read_text()

    def comments_part():
        t = p.read_text()
        return t[t.index("## Comments\n") + len("## Comments\n") : t.index("\n" + MARK_NEW)]

    append_comment(p, "max", "2026-12-10T09:30:00+00:00", "done")
    assert comments_part() == "\n### @max · 2026-12-10 09:30\n\ndone\n"
    assert "_none_" not in p.read_text()
    append_comment(p, "eve", "2026-12-10T10:00:00+00:00", "more")
    assert comments_part() == "\n### @max · 2026-12-10 09:30\n\ndone\n\n### @eve · 2026-12-10 10:00\n\nmore\n"
    assert parse_body(_body(p)) == ("old desc", "")


def test_field_edit_on_file_without_markers(tmp_path):
    p = tmp_path / "x.md"
    p.write_text("---\ntitle: X\n---\nbody only\n")
    set_new_comment(p, "")
    assert p.read_text() == "---\ntitle: X\n---\nbody only\n"
    set_new_comment(p, "hello")
    assert parse_body(_body(p)) == ("body only", "hello")
    append_comment(p, "max", "2026-12-10T09:30:00+00:00", "done")
    assert parse_body(_body(p)) == ("body only", "hello")
    assert "### @max · 2026-12-10 09:30\n\ndone\n" in p.read_text()
    set_description(p, "new body")
    assert parse_body(_body(p)) == ("new body", "hello")
    assert "### @max · 2026-12-10 09:30\n\ndone\n" in p.read_text()
    assert p.read_text().startswith("---\ntitle: X\n---\n\nnew body\n\n" + MARK_COMMENTS)

    # comment first, on a file with no markers at all
    q = tmp_path / "y.md"
    q.write_text("---\ntitle: Y\n---\nbody only\n")
    append_comment(q, "max", "2026-12-10T09:30:00+00:00", "done")
    assert parse_body(_body(q)) == ("body only", "")
    assert q.read_text() == (
        f"---\ntitle: Y\n---\nbody only\n\n{MARK_COMMENTS}\n## Comments\n\n### @max · 2026-12-10 09:30\n\ndone\n"
    )
    set_new_comment(q, "hi")
    assert parse_body(_body(q)) == ("body only", "hi")
    assert "### @max · 2026-12-10 09:30\n\ndone\n" in q.read_text()


def test_set_description_keeps_crlf_elsewhere(tmp_path):
    p = tmp_path / "x.md"
    tail = (
        f"{MARK_COMMENTS}\r\n## Comments\r\n\r\n### @a · 2026-12-01 08:00\r\n\r\nhi\r\n\r\n"
        f"{MARK_NEW}\r\n## New comment\r\n\r\nwait\r\n"
    )
    p.write_bytes(f"---\ntitle: X\n---\n\nold\r\n\r\n{tail}".encode())
    set_description(p, "new")
    assert p.read_bytes() == f"---\ntitle: X\n---\n\nnew\n\n{tail}".encode()
    set_new_comment(p, "other")
    kept = tail[: tail.index("## New comment\r\n") + len("## New comment\r\n")]
    assert p.read_bytes() == f"---\ntitle: X\n---\n\nnew\n\n{kept}\nother\n".encode()
    append_comment(p, "max", "2026-12-10T09:30:00+00:00", "done")
    data = p.read_bytes().decode()
    assert "\r\nhi\r\n\r\n### @max · 2026-12-10 09:30\n\ndone\n\n" + MARK_NEW in data
    assert parse_body(_body(p)) == ("new", "other")


def test_revision_changes_with_bytes(tmp_path):
    p = tmp_path / "x.md"
    p.write_bytes(b"---\ntitle: X\n---\nbody\n")
    r = revision(p)
    assert len(r) == 16 and all(c in "0123456789abcdef" for c in r)
    assert revision(p) == r
    p.write_bytes(b"---\ntitle: X\n---\nbodY\n")
    assert revision(p) != r

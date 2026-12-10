import json

from iss.textpatch import apply_patch, make_patch

BEFORE = "".join(f"line {i}\n" for i in range(1, 21))


def _edit(text: str, n: int, new: str) -> str:
    lines = text.splitlines(keepends=True)
    lines[n] = new
    return "".join(lines)


def test_patch_roundtrip():
    after = _edit(BEFORE, 3, "changed 4\n")
    after = _edit(after, 15, "changed 16\n").replace("line 10\n", "")
    patch = make_patch(BEFORE, after)
    assert json.loads(json.dumps(patch)) == patch
    assert apply_patch(BEFORE, patch) == after
    assert apply_patch(after, patch, reverse=True) == BEFORE

    # last line without "\n", CRLF kept
    before = "a\r\nb\r\nc\r\nd"
    after = "a\r\nb\r\nc\r\nd\r\ne"
    patch = make_patch(before, after)
    assert apply_patch(before, patch) == after
    assert apply_patch(after, patch, reverse=True) == before


def test_reverse_after_lines_added_above():
    after = _edit(BEFORE, 10, "changed 11\n")
    after = _edit(after, 16, "changed 17\n")
    patch = make_patch(BEFORE, after)
    assert len(patch) == 2
    moved = "new 1\nnew 2\nnew 3\n" + after
    assert apply_patch(moved, patch, reverse=True) == "new 1\nnew 2\nnew 3\n" + BEFORE


def test_reverse_refuses_when_changed_lines_moved_on():
    after = _edit(BEFORE, 10, "changed 11\n")
    patch = make_patch(BEFORE, after)
    later = _edit(after, 10, "changed again 11\n")
    assert apply_patch(later, patch, reverse=True) is None
    # one failing hunk fails the whole patch
    after2 = _edit(after, 2, "changed 3\n")
    patch2 = make_patch(BEFORE, after2)
    assert apply_patch(_edit(after2, 10, "other\n"), patch2, reverse=True) is None


def test_ambiguous_context_refuses():
    before = "x\ny\nz\n" * 2 + "tail\n"
    after = "x\nY\nz\n" + "x\ny\nz\n" + "tail\n"
    patch = make_patch(before, after)
    assert apply_patch(after, patch, reverse=True) == before
    # hunk no longer at its place, and its lines occur twice
    text = "top\n" + "x\nY\nz\nx\n" * 2 + "tail\n"
    assert apply_patch(text, patch, reverse=True) is None


def test_equal_texts_empty_patch():
    assert make_patch(BEFORE, BEFORE) == []
    assert apply_patch(BEFORE, []) == BEFORE
    assert make_patch("", "") == []


def test_from_and_to_empty_text():
    patch = make_patch("", "a\nb")
    assert apply_patch("", patch) == "a\nb"
    assert apply_patch("a\nb", patch, reverse=True) == ""

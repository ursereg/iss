"""Line patches that apply exactly or not at all.

A patch is a list of hunks, plain JSON for the operation log. Each hunk is
``{"start": int, "old": [lines], "new": [lines]}``: ``start`` is the 0-based
line in the old text, ``old``/``new`` are the lines with their line ends,
context included. Undo applies a patch in reverse and refuses (``None``) when
the text has moved on in a way the patch can't be placed exactly.
"""

import difflib

Hunk = dict


def _lines(text: str) -> list[str]:
    return text.splitlines(keepends=True)


def make_patch(before: str, after: str, context: int = 2) -> list[dict]:
    """The hunks turning ``before`` into ``after``; ``[]`` when equal."""
    a, b = _lines(before), _lines(after)
    if a == b:
        return []
    patch: list[dict] = []
    for group in difflib.SequenceMatcher(None, a, b, autojunk=False).get_grouped_opcodes(context):
        i1, j1 = group[0][1], group[0][3]
        i2, j2 = group[-1][2], group[-1][4]
        patch.append({"start": i1, "old": a[i1:i2], "new": b[j1:j2]})
    return patch


def _occurrences(lines: list[str], match: list[str]) -> list[int]:
    n = len(match)
    if not n:
        return []
    return [i for i in range(len(lines) - n + 1) if lines[i : i + n] == match]


def apply_patch(text: str, patch: list[dict], reverse: bool = False) -> str | None:
    """``text`` with ``patch`` applied (``reverse``: undone), or ``None``.

    Each hunk must match exactly at its position, shifted by the earlier
    hunks' size change (and by how far the earlier hunk was found from its
    place); failing that, at its single occurrence in the text. Otherwise the
    whole patch fails.
    """
    lines = _lines(text)
    src, dst = ("new", "old") if reverse else ("old", "new")
    shift = 0  # where hunk k sits in ``text`` relative to its old-text start
    end = 0  # first line after the previous hunk's match
    places: list[tuple[int, int, list[str]]] = []
    for hunk in patch:
        match, repl = hunk[src], hunk[dst]
        want = hunk["start"] + shift
        n = len(match)
        if 0 <= want <= len(lines) - n and lines[want : want + n] == match:
            at = want
        else:
            found = _occurrences(lines, match)
            if len(found) != 1:
                return None
            at = found[0]
        if at < end:
            return None
        places.append((at, n, repl))
        end = at + n
        shift = at - hunk["start"]
        if reverse:
            shift += len(hunk["new"]) - len(hunk["old"])
    out: list[str] = []
    pos = 0
    for at, n, repl in places:
        out.extend(lines[pos:at])
        out.extend(repl)
        pos = at + n
    out.extend(lines[pos:])
    return "".join(out)

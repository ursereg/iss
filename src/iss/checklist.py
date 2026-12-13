"""Task list items in an issue description: the one rule, mirrored by web/src/lib/checklist.ts.

An item is a line `- [ ] text` / `1. [x] text` (any bullet, mark ` `, `x` or `X`, text after the box),
not inside a ``` / ~~~ fence and not an indented code line. Both sides run
tests/fixtures/checklist_cases.json, so the rule cannot drift.

Per line, in this order: inside a fence only a closing line matters; a blank line changes nothing
but "previous line blank"; an indented code line (indent >= 4, no list open, previous line blank,
code or none) is skipped; a non-blank line at indent 0 that is not a bullet closes the list (and
empties the bullet stack); a fence opener starts a fence; a bullet line opens the list and takes
its depth from the stack of enclosing bullet indents.
"""

from __future__ import annotations

import re
from dataclasses import dataclass

_ITEM = re.compile(r"^(\s*)(?:[-*+]|\d{1,9}[.)])\s+\[([ xX])\]\s+(\S.*)$")
_BULLET = re.compile(r"^(\s*)(?:[-*+]|\d{1,9}[.)])(\s|$)")
_FENCE = re.compile(r"^(`{3,}|~{3,})")


@dataclass(frozen=True)
class ChecklistItem:
    line: int  # 0-based index in text.split("\n")
    depth: int  # number of enclosing bullet lines
    checked: bool
    text: str


def _width(ws: str) -> int:
    """Indent width in columns; a tab moves to the next multiple of 4."""
    col = 0
    for ch in ws:
        col = (col // 4 + 1) * 4 if ch == "\t" else col + 1
    return col


def parse(text: str) -> list[ChecklistItem]:
    items: list[ChecklistItem] = []
    fence_char, fence_len = "", 0  # fence_len 0: not in a fence
    list_open = False
    stack: list[int] = []  # indents of the enclosing bullet lines
    prev = "none"  # previous line: "none", "blank", "code" or "other"
    for i, line in enumerate(text.split("\n")):
        stripped = line.strip()
        if fence_len:
            if stripped and stripped == fence_char * len(stripped) and len(stripped) >= fence_len:
                fence_len = 0
            prev = "other"
            continue
        if not stripped:
            prev = "blank"
            continue
        indent = _width(line[: len(line) - len(line.lstrip())])
        if indent >= 4 and not list_open and prev in ("none", "blank", "code"):
            prev = "code"
            continue
        prev = "other"
        bullet = _BULLET.match(line)
        if indent == 0 and not bullet:
            list_open = False
            stack.clear()
        fence = _FENCE.match(stripped)
        if fence:
            fence_char, fence_len = fence.group(1)[0], len(fence.group(1))
            continue
        if not bullet:
            continue
        list_open = True
        b_indent = _width(bullet.group(1))
        while stack and stack[-1] >= b_indent:
            stack.pop()
        depth = len(stack)
        stack.append(b_indent)
        m = _ITEM.match(line)
        if m:
            items.append(ChecklistItem(i, depth, m.group(2) in "xX", m.group(3).rstrip()))
    return items


def progress(text: str) -> tuple[int, int] | None:
    """`(checked, total)` of the items, or None when there are none."""
    items = parse(text)
    if not items:
        return None
    return sum(it.checked for it in items), len(items)

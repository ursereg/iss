// Task list items in an issue description: the one rule, mirrored by src/iss/checklist.py. Both run
// tests/fixtures/checklist_cases.json, so the rule cannot drift.
//
// Per line, in this order: inside a fence only a closing line matters; a blank line changes nothing
// but "previous line blank"; an indented code line (indent >= 4, no list open, previous line blank,
// code or none) is skipped; a non-blank line at indent 0 that is not a bullet closes the list (and
// empties the bullet stack); a fence opener starts a fence; a bullet line opens the list and takes
// its depth from the stack of enclosing bullet indents.
//
// Python's `\s`, `\d`, `.` and `str.strip()` are Unicode-aware and differ from JavaScript's, so the
// classes below spell out Python's sets: whitespace is `str.isspace()`, digits are `\p{Nd}`, and `.`
// is anything but "\n".

const WS = "\\t\\n\\v\\f\\r\\x1c-\\x1f \\x85\\xa0\\u1680\\u2000-\\u200a\\u2028\\u2029\\u202f\\u205f\\u3000";
const BULLET_SRC = `(?:[-*+]|\\p{Nd}{1,9}[.)])`;
const ITEM = new RegExp(`^([${WS}]*${BULLET_SRC}[${WS}]+\\[)([ xX])\\][${WS}]+([^${WS}][^\\n]*)$`, "u");
const BULLET = new RegExp(`^([${WS}]*)${BULLET_SRC}(?:[${WS}]|$)`, "u");
const LEAD = new RegExp(`^[${WS}]*`, "u");
const TRAIL = new RegExp(`[${WS}]+$`, "u");
const FENCE = /^(`{3,}|~{3,})/;

export interface ChecklistItem {
  /** 0-based index in `text.split("\n")`. */
  line: number;
  /** Number of enclosing bullet lines. */
  depth: number;
  checked: boolean;
  text: string;
}

const strip = (s: string) => s.replace(LEAD, "").replace(TRAIL, "");

/** Indent width in columns; a tab moves to the next multiple of 4. */
function width(ws: string): number {
  let col = 0;
  for (const ch of ws) col = ch === "\t" ? (Math.floor(col / 4) + 1) * 4 : col + 1;
  return col;
}

export function parseChecklist(text: string): ChecklistItem[] {
  const items: ChecklistItem[] = [];
  let fenceChar = "";
  let fenceLen = 0; // 0: not in a fence
  let listOpen = false;
  const stack: number[] = []; // indents of the enclosing bullet lines
  let prev: "none" | "blank" | "code" | "other" = "none";
  text.split("\n").forEach((line, i) => {
    const stripped = strip(line);
    if (fenceLen) {
      if (stripped && stripped === fenceChar.repeat(stripped.length) && stripped.length >= fenceLen) fenceLen = 0;
      prev = "other";
      return;
    }
    if (!stripped) {
      prev = "blank";
      return;
    }
    const indent = width(LEAD.exec(line)![0]);
    if (indent >= 4 && !listOpen && prev !== "other") {
      prev = "code";
      return;
    }
    prev = "other";
    const bullet = BULLET.exec(line);
    if (indent === 0 && !bullet) {
      listOpen = false;
      stack.length = 0;
    }
    const fence = FENCE.exec(stripped);
    if (fence) {
      fenceChar = fence[1][0];
      fenceLen = fence[1].length;
      return;
    }
    if (!bullet) return;
    listOpen = true;
    const bIndent = width(bullet[1]);
    while (stack.length && stack[stack.length - 1] >= bIndent) stack.pop();
    const depth = stack.length;
    stack.push(bIndent);
    const m = ITEM.exec(line);
    if (m) items.push({ line: i, depth, checked: m[2] !== " ", text: m[3].replace(TRAIL, "") });
  });
  return items;
}

/** `[checked, total]` of the items, or null when there are none. */
export function checklistProgress(items: ChecklistItem[]): [number, number] | null {
  if (!items.length) return null;
  return [items.filter((i) => i.checked).length, items.length];
}

/**
 * `text` with the mark of the item on `line` flipped (" " -> "x", "x"/"X" -> " "), every other byte
 * equal; null when `line` is not an item of `parseChecklist(text)` (lines shifted, a fence, ...).
 */
export function toggleItem(text: string, line: number): string | null {
  const item = parseChecklist(text).find((i) => i.line === line);
  if (!item) return null;
  const lines = text.split("\n");
  const m = ITEM.exec(lines[line])!;
  const at = m[1].length;
  const s = lines[line];
  lines[line] = s.slice(0, at) + (item.checked ? " " : "x") + s.slice(at + 1);
  return lines.join("\n");
}

/** `done / total` for sorting; undefined when there is no checklist (sorts last). */
export function checklistFraction(c: [number, number] | null | undefined): number | undefined {
  return c ? c[0] / c[1] : undefined;
}

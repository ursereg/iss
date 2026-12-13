import { describe, expect, test } from "vitest";
import type { TodoLineView, WorkspaceView } from "../api/types";
import {
  columnForMark,
  findLine,
  headings,
  isItem,
  lineRef,
  linesToMove,
  markOfColumn,
  moveTarget,
  priorityText,
  relocate,
  rowKeys,
  sectionSlots,
  sections,
  visibleRows,
} from "./todo";

// Built like the real /api/todo answer: every line, with the section heading it falls under.
function build(rows: [string, string, Partial<TodoLineView>?][]): TodoLineView[] {
  let heading: string | null = null;
  return rows.map(([kind, text, extra], index) => {
    if (kind === "heading") heading = text.replace(/^##\s+/, "");
    return { index, kind, text, heading, ...extra };
  });
}

const lines = build([
  ["other", "# TODO"], // 0
  ["other", ""], // 1
  ["other", "<!-- iss: lines are yours -->"], // 2
  ["other", ""], // 3
  ["heading", "## Now"], // 4
  ["other", ""], // 5
  ["issue", "- [ ] me:api#1 Fix login", { address: "me:api#1", key: "k1", mark: " ", title: "Fix login" }], // 6
  ["task", "- [ ] call bob", { mark: " ", title: "call bob" }], // 7
  ["other", ""], // 8
  ["heading", "## Later"], // 9
  ["other", ""], // 10
  ["issue", "- [/] me:mgmt#1 Plan", { address: "me:mgmt#1", key: "k2", mark: "/", title: "Plan" }], // 11
  ["other", ""], // 12
  ["heading", "## Empty"], // 13
]);
const API1 = 6, BOB = 7, MGMT1 = 11;

const marks: Record<string, string[]> = { " ": ["backlog", "todo"], "/": ["doing"], h: ["on_hold"], x: ["done"] };
const ws: WorkspaceView = {
  name: "work",
  closed_days: 14,
  default_column: "backlog",
  priorities: {},
  projects: [],
  columns: [
    { name: "backlog", label: null, mark: " " },
    { name: "todo", label: "To Do", mark: " " },
    { name: "doing", label: "Doing", mark: "/" },
    { name: "done", label: "Done", mark: "x" },
  ],
};

describe("structure", () => {
  test("sections and visible rows skip other lines", () => {
    expect(headings(lines)).toEqual(["Now", "Later", "Empty"]);
    expect(lines.filter(isItem).map((l) => l.index)).toEqual([API1, BOB, MGMT1]);
    expect(sections(lines)).toEqual([
      { heading: "Now", headingIndex: 4, items: [API1, BOB] },
      { heading: "Later", headingIndex: 9, items: [MGMT1] },
      { heading: "Empty", headingIndex: 13, items: [] },
    ]);
    expect(visibleRows(lines)).toEqual([4, API1, BOB, 9, MGMT1, 13]);
  });

  test("headless first section only when it has items", () => {
    const withTop = build([
      ["other", "# TODO"],
      ["task", "- [ ] loose"],
      ["heading", "## A"],
    ]);
    expect(sections(withTop)[0]).toEqual({ heading: null, headingIndex: null, items: [1] });
    expect(visibleRows(withTop)).toEqual([1, 2]);
  });

  test("visible rows with keep hides empty sections", () => {
    expect(visibleRows(lines, (l) => l.text === "- [ ] call bob")).toEqual([4, BOB]);
  });
});

describe("moveTarget", () => {
  test("move down within section", () => {
    expect(moveTarget(lines, API1, "down")).toEqual({ before: BOB + 1 });
  });
  test("move down from last item goes to next section start", () => {
    expect(moveTarget(lines, BOB, "down")).toEqual({ before: MGMT1 });
  });
  test("move down into empty section uses heading", () => {
    expect(moveTarget(lines, MGMT1, "down")).toEqual({ heading: "Empty" });
  });
  test("move up within section", () => {
    expect(moveTarget(lines, BOB, "up")).toEqual({ before: API1 });
  });
  test("move up from first item goes to end of previous section", () => {
    expect(moveTarget(lines, MGMT1, "up")).toEqual({ heading: "Now" });
  });
  test("move up at top is null", () => {
    expect(moveTarget(lines, API1, "up")).toBeNull();
  });
  test("move down at bottom is null; non-items are null", () => {
    const end = build([
      ["heading", "## A"],
      ["task", "- [ ] last"],
    ]);
    expect(moveTarget(end, 1, "down")).toBeNull();
    expect(moveTarget(lines, 4, "down")).toBeNull();
  });
});

describe("line identity", () => {
  test("find line by address after a reorder; task by text near index", () => {
    const api = lineRef(lines[API1]);
    const bob = lineRef(lines[BOB]);
    expect(api).toEqual({ address: "me:api#1" });
    const reordered = build([
      ["heading", "## Now"], // 0
      ["task", "- [ ] call bob"], // 1
      ["issue", "- [ ] me:api#1 Fix login", { address: "me:api#1" }], // 2
      ["heading", "## Later"], // 3
      ["task", "- [ ] call bob"], // 4
      ["other", ""], // 5
      ["other", ""], // 6
      ["task", "- [ ] call bob"], // 7
    ]);
    expect(findLine(reordered, api)).toBe(2);
    expect(findLine(reordered, bob)).toBe(7); // nearest to old index 7
    expect(findLine(reordered, { kind: "task", text: "- [ ] call bob", index: 3 })).toBe(4);
    expect(findLine(reordered, { address: "me:api#9" })).toBeNull();
    expect(findLine(reordered, { kind: "task", text: "- [ ] gone", index: 1 })).toBeNull();
  });
});

describe("marks", () => {
  test("column for mark", () => {
    expect(columnForMark(ws, marks, " ")).toBe("backlog");
    expect(columnForMark(ws, marks, "/")).toBe("doing");
    expect(columnForMark(ws, marks, "X")).toBe("done");
    expect(columnForMark(ws, marks, "h")).toBeNull();
    expect(columnForMark(ws, marks, "?")).toBeNull();
    expect(markOfColumn(ws, "doing")).toBe("/");
    expect(markOfColumn(ws, "nope")).toBe(" ");
  });

  test("priority text", () => {
    expect([null, undefined, 0, 1, 2, 3].map(priorityText)).toEqual(["", "", "", "!", "!!", "!!!"]);
  });
});

describe("rowKeys and relocate", () => {
  const a = build([
    ["heading", "## Now"],
    ["issue", "- [ ] [api#1](x.md) A", { address: "me:api#1" }],
    ["task", "- [ ] b"],
    ["task", "- [ ] b"],
    ["task", "- [ ] c"],
  ]);
  // The same file after an outside write inserted a line above.
  const b = build([
    ["heading", "## Now"],
    ["task", "- [ ] new"],
    ["issue", "- [ ] [api#1](x.md) A", { address: "me:api#1" }],
    ["task", "- [ ] b"],
    ["task", "- [ ] b"],
    ["task", "- [ ] c changed"],
  ]);

  test("keys survive an insertion above and change with the line's text", () => {
    const ka = rowKeys(a);
    const kb = rowKeys(b);
    expect(new Set(ka).size).toBe(ka.length);
    expect(kb.slice(2, 5)).toEqual(ka.slice(1, 4));
    expect(kb).not.toContain(ka[4]);
  });

  test("relocate finds a moved line only when certain", () => {
    expect(relocate(a, a[2])).toBe(2); // unchanged
    expect(relocate(b, a[1])).toBe(2); // moved down, unique
    expect(relocate(b, a[4])).toBeNull(); // its text changed
    expect(relocate(b, a[2])).toBeNull(); // moved, and an identical line exists: can't tell
    expect(relocate(b.slice(0, 1), a[2])).toBeNull(); // gone
  });
});

describe("linesToMove", () => {
  test("linesToMove keeps file order, skips headings and lines already there", () => {
    const l = build([
      ["heading", "## Now"], // 0
      ["task", "- [ ] one", { mark: " ", title: "one" }], // 1
      ["issue", "- [ ] me:api#1 Fix", { address: "me:api#1", key: "k1", mark: " ", title: "Fix" }], // 2
      ["heading", "## Later"], // 3
      ["task", "- [ ] two", { mark: " ", title: "two" }], // 4
      ["task", "- [ ] three", { mark: " ", title: "three" }], // 5
    ]);
    const id = (i: number) => {
      const r = lineRef(l[i]);
      return "address" in r ? r.address : "line:" + JSON.stringify(r);
    };
    // Given out of order, with a heading, a line already under Later and a line that is gone.
    const ids = new Set([id(5), id(0), "me:gone#9", id(2), id(4), id(1), "line:{bad"]);
    expect(linesToMove(l, ids, "Later")).toEqual([lineRef(l[1]), lineRef(l[2])]);
    expect(linesToMove(l, ids, "Now")).toEqual([lineRef(l[4]), lineRef(l[5])]);
    expect(linesToMove(l, new Set(), "Now")).toEqual([]);
  });
});

describe("sectionSlots", () => {
  test("sectionSlots marks a slot used when any item of the section has it", () => {
    const ls = build([
      ["heading", "## Now"], // 0
      ["issue", "- [ ] me:api#1 A [2026-12-15]", { address: "me:api#1", mark: " ", title: "A", due: "2026-12-15" }], // 1
      ["task", "- [ ] b !", { mark: " ", title: "b", priority: 1 }], // 2
      ["heading", "## Someday"], // 3
      ["task", "- [ ] c #x", { mark: " ", title: "c", tags: ["x"], priority: 0 }], // 4
      ["task", "- [ ] d", { mark: " ", title: "d" }], // 5
      ["heading", "## Later"], // 6
      ["task", "- [ ] e est:2h", { mark: " ", title: "e", est: "2h" }], // 7
    ]);
    const m = sectionSlots(ls, sections(ls));
    const now = { prio: true, due: true, est: false };
    expect(m.get(1)).toEqual(now);
    expect(m.get(2)).toEqual(now);
    expect(m.get(4)).toEqual({ prio: false, due: false, est: false });
    expect(m.get(5)).toEqual({ prio: false, due: false, est: false });
    // A plain task with an estimate counts.
    expect(m.get(7)).toEqual({ prio: false, due: false, est: true });
    expect(m.has(0)).toBe(false);
    expect(m.has(3)).toBe(false);
  });
});

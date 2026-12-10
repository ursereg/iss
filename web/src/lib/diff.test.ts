import { describe, expect, test } from "vitest";
import { collapse, diffStats, hunkLines, lineDiff, type DiffLine } from "./diff";

const ops = (lines: DiffLine[]) => lines.map((l) => `${l.op[0]}:${l.text}`);

describe("lineDiff", () => {
  test("equal texts are all same", () => {
    const d = lineDiff("a\nb\nc\n", "a\nb\nc\n");
    expect(d.every((l) => l.op === "same")).toBe(true);
    expect(d.map((l) => [l.a, l.b])).toEqual([
      [1, 1],
      [2, 2],
      [3, 3],
    ]);
  });

  test("insert and delete in the middle", () => {
    expect(lineDiff("a\nb\nc", "a\nx\nc")).toEqual([
      { op: "same", text: "a", a: 1, b: 1 },
      { op: "del", text: "b", a: 2, b: null },
      { op: "add", text: "x", a: null, b: 2 },
      { op: "same", text: "c", a: 3, b: 3 },
    ]);
    expect(lineDiff("a\nc", "a\nb\nb2\nc")).toEqual([
      { op: "same", text: "a", a: 1, b: 1 },
      { op: "add", text: "b", a: null, b: 2 },
      { op: "add", text: "b2", a: null, b: 3 },
      { op: "same", text: "c", a: 2, b: 4 },
    ]);
  });

  test("lcs finds the common lines between changes", () => {
    expect(ops(lineDiff("1\n2\n3\n4\n5", "0\n2\n3\nx\n5"))).toEqual([
      "d:1",
      "a:0",
      "s:2",
      "s:3",
      "d:4",
      "a:x",
      "s:5",
    ]);
  });

  test("crlf equals lf", () => {
    const d = lineDiff("a\r\nb\r\n", "a\nb\n");
    expect(d.every((l) => l.op === "same")).toBe(true);
    expect(d.map((l) => l.text)).toEqual(["a", "b"]);
  });

  test("empty to text is all add", () => {
    expect(lineDiff("", "a\nb")).toEqual([
      { op: "add", text: "a", a: null, b: 1 },
      { op: "add", text: "b", a: null, b: 2 },
    ]);
    expect(lineDiff("", "")).toEqual([]);
  });

  test("large input falls back to replace", () => {
    const a = Array.from({ length: 2001 }, (_, i) => `old ${i}`).join("\n");
    const b = Array.from({ length: 2001 }, (_, i) => `new ${i}`).join("\n");
    const t0 = performance.now();
    const d = lineDiff(a, b);
    expect(performance.now() - t0).toBeLessThan(1000);
    expect(d).toHaveLength(4002);
    expect(d.slice(0, 2001).every((l) => l.op === "del")).toBe(true);
    expect(d.slice(2001).every((l) => l.op === "add")).toBe(true);
    expect(d[0]).toEqual({ op: "del", text: "old 0", a: 1, b: null });
    expect(d[2001]).toEqual({ op: "add", text: "new 0", a: null, b: 1 });
  });

  test("a small edit in a large text is still a real diff", () => {
    const lines = Array.from({ length: 5000 }, (_, i) => `line ${i}`);
    const changed = lines.slice();
    changed[2500] = "changed";
    const d = lineDiff(lines.join("\n"), changed.join("\n"));
    expect(diffStats(d)).toEqual({ added: 1, removed: 1 });
  });
});

describe("hunkLines", () => {
  test("hunks keep their start", () => {
    const d = hunkLines([{ start: 10, old: ["a\n", "b\n"], new: ["a\n", "c\n"] }]);
    expect(d).toEqual([
      { op: "same", text: "a", a: 11, b: 11 },
      { op: "del", text: "b", a: 12, b: null },
      { op: "add", text: "c", a: null, b: 12 },
    ]);
  });

  test("a separator between hunks; later new numbers shift by earlier size changes", () => {
    const d = hunkLines([
      { start: 0, old: ["a\n"], new: ["a\n", "a2\n"] },
      { start: 20, old: ["z"], new: ["y"] },
    ]);
    expect(d[2]).toEqual({ op: "same", text: "…", a: null, b: null });
    expect(d[3]).toEqual({ op: "del", text: "z", a: 21, b: null });
    expect(d[4]).toEqual({ op: "add", text: "y", a: null, b: 22 });
  });
});

test("stats count adds and dels", () => {
  expect(diffStats(lineDiff("a\nb\nc\nd", "a\nx\ny\nd\ne"))).toEqual({ added: 3, removed: 2 });
  expect(diffStats([])).toEqual({ added: 0, removed: 0 });
});

describe("collapse", () => {
  const numbered = (n: number) => Array.from({ length: n }, (_, i) => `l${i + 1}`);

  test("collapse keeps context and counts the skipped", () => {
    // Change at line 1 and line 12; lines 2..11 (10) unchanged between them.
    const a = numbered(12);
    const b = a.slice();
    b[0] = "X";
    b[11] = "Y";
    const shown = collapse(lineDiff(a.join("\n"), b.join("\n")), 2);
    const text = shown.map((s) => ("skip" in s ? `skip ${s.skip}` : `${s.op[0]}:${s.text}`));
    expect(text).toEqual(["d:l1", "a:X", "s:l2", "s:l3", "skip 6", "s:l10", "s:l11", "d:l12", "a:Y"]);
  });

  test("short runs stay whole; edges keep only the side facing a change", () => {
    const a = numbered(20);
    const b = a.slice();
    b[9] = "X"; // line 10
    const shown = collapse(lineDiff(a.join("\n"), b.join("\n")), 2);
    const text = shown.map((s) => ("skip" in s ? `skip ${s.skip}` : `${s.op[0]}:${s.text}`));
    expect(text).toEqual(["skip 7", "s:l8", "s:l9", "d:l10", "a:X", "s:l11", "s:l12", "skip 8"]);

    // A run of exactly 2 × context + 1 between changes is not folded.
    const c = numbered(7);
    const e = c.slice();
    e[0] = "X";
    e[6] = "Y";
    expect(collapse(lineDiff(c.join("\n"), e.join("\n")), 2).some((s) => "skip" in s)).toBe(false);
  });

  test("no change: nothing folded; hunk separators are kept", () => {
    const same = lineDiff(numbered(30).join("\n"), numbered(30).join("\n"));
    expect(collapse(same)).toHaveLength(30);
    const h = hunkLines([
      { start: 0, old: ["a\n"], new: ["b\n"] },
      { start: 9, old: ["c\n"], new: ["d\n"] },
    ]);
    expect(collapse(h)).toEqual(h);
  });
});

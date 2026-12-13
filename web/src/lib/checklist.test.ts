import { readFileSync } from "node:fs";
import { describe, expect, it, test } from "vitest";
import { checklistFraction, checklistProgress, parseChecklist, toggleItem } from "./checklist";

interface Case {
  name: string;
  text: string;
  items: [number, number, boolean, string][];
  progress: [number, number] | null;
}

// The same cases tests/test_checklist.py runs against src/iss/checklist.py.
const cases: Case[] = JSON.parse(
  readFileSync(new URL("../../../tests/fixtures/checklist_cases.json", import.meta.url), "utf8"),
);

describe("checklist", () => {
  it.each(cases.map((c) => [c.name, c] as const))("shared case %s", (_name, c) => {
    const items = parseChecklist(c.text);
    expect(items.map((i) => [i.line, i.depth, i.checked, i.text])).toEqual(c.items);
    expect(checklistProgress(items)).toEqual(c.progress);
  });

  test("toggleItem ticks and unticks only that line", () => {
    const text = "- [ ] a\n  - [X] b\ntext";
    expect(toggleItem(text, 1)).toBe("- [ ] a\n  - [ ] b\ntext");
    expect(toggleItem(text, 0)).toBe("- [x] a\n  - [X] b\ntext");
    expect(toggleItem("1) [x] one  \n", 0)).toBe("1) [ ] one  \n");
  });

  test("toggleItem returns null when the line is not an item", () => {
    const text = "- [ ] a\n  - [X] b\ntext";
    expect(toggleItem(text, 2)).toBeNull();
    expect(toggleItem(text, 9)).toBeNull();
    expect(toggleItem(text, -1)).toBeNull();
    expect(toggleItem("```\n- [ ] code\n```", 1)).toBeNull();
  });

  test("checklistFraction", () => {
    expect(checklistFraction([1, 4])).toBe(0.25);
    expect(checklistFraction(null)).toBeUndefined();
    expect(checklistFraction(undefined)).toBeUndefined();
  });
});

import { describe, expect, test } from "vitest";
import { ACTIONS, bindings, hintsFor, keysOf, overlayGroups, tip, type Command, type HintView } from "./actions";

// The literal key maps of lib/keys.ts at 2c3646d, before the table, plus the two new keys.
const PLAIN_BEFORE: Record<string, Command> = {
  j: "down", ArrowDown: "down",
  k: "up", ArrowUp: "up",
  x: "select",
  Enter: "open",
  t: "todo", T: "todoPick",
  m: "move",
  e: "editTitle",
  c: "close",
  n: "new",
  "/": "filter",
  g: "goto",
  "0": "prio0", "1": "prio1", "2": "prio2", "3": "prio3",
  d: "due",
  s: "estimate",
  "#": "tags",
  h: "toHeading",
  a: "addTask", A: "addHeading",
  Delete: "remove",
  i: "toIssue",
  X: "selectAll",
  F: "search",
  P: "dockPreview", L: "dockLog", S: "dockSync", C: "dockConflicts", B: "dockLabels",
};
const CTRL_BEFORE: Record<string, Command> = {
  "\\": "splitAside",
  "1": "focus1", "2": "focus2", "3": "focus3",
  j: "toggleDock",
  z: "undo",
};
const ALT_BEFORE: Record<string, Command> = {
  "1": "focus1", "2": "focus2", "3": "focus3",
  ArrowUp: "lineUp", ArrowDown: "lineDown",
};

describe("action table", () => {
  test("bindings equal the key map before the table", () => {
    expect(bindings()).toEqual({
      plain: { ...PLAIN_BEFORE, "?": "keysHelp", ContextMenu: "rowMenu", l: "checklist" },
      ctrl: { ...CTRL_BEFORE, Enter: "openAside" },
      alt: ALT_BEFORE,
      shiftNamed: { F10: "rowMenu" },
    });
  });

  test("checklist key is l and listed in the overlay, not the hints", () => {
    expect(keysOf("checklist")).toBe("l");
    expect(tip("Checklist", "checklist")).toBe("Checklist (l)");
    for (const v of ["todo", "board", "list"] as const) {
      expect(hintsFor(v).map(([key]) => key)).not.toContain("l");
      const edit = overlayGroups(v).find((g) => g.group === "edit")!;
      expect(edit.items).toContainEqual({ keys: "l", label: "Checklist" });
    }
    expect(overlayGroups("issue").flatMap((g) => g.items).map((i) => i.keys)).not.toContain("l");
  });

  test("Move to repo has no key", () => {
    const a = ACTIONS.find((x) => x.id === "moveRepo")!;
    expect(a.label).toBe("Move to repo…");
    expect(a.commands).toEqual(["moveRepo"]);
    expect(keysOf("moveRepo")).toBe("");
    expect(tip("Move to repo…", "moveRepo")).toBe("Move to repo…");
    expect(Object.values(bindings().plain)).not.toContain("moveRepo");
    for (const v of ["todo", "board", "list", "issue"] as const) {
      expect(overlayGroups(v).flatMap((g) => g.items).map((i) => i.label)).not.toContain("Move to repo…");
    }
  });

  test("no key is bound twice", () => {
    const seen = new Set<string>();
    for (const a of ACTIONS)
      for (const list of Object.values(a.bind))
        for (const b of list ?? []) {
          const id = `${b.mod ?? ""}+${b.key}`;
          expect(seen.has(id), id).toBe(false);
          seen.add(id);
        }
  });

  test("every bound command belongs to exactly one action", () => {
    for (const a of ACTIONS) {
      for (const cmd of Object.keys(a.bind) as Command[]) {
        expect(a.commands, `${a.id}: ${cmd}`).toContain(cmd);
        expect(ACTIONS.filter((b) => b.commands.includes(cmd)).length, cmd).toBe(1);
      }
    }
    const ids = ACTIONS.map((a) => a.id);
    expect(new Set(ids).size).toBe(ids.length);
  });

  test("keysOf and tip", () => {
    expect(tip("Close", "close")).toBe("Close (c)");
    expect(tip("Delete", "delete")).toBe("Delete");
    expect(keysOf("addTask")).toBe("a");
    expect(keysOf("addHeading")).toBe("A");
    expect(keysOf("toTodo")).toBe("t/T");
    expect(keysOf("todoPick")).toBe("T");
    expect(keysOf("prio2")).toBe("0–3");
    expect(keysOf("splitAside")).toBe("Ctrl+\\");
    expect(() => keysOf("nope")).toThrow();
  });

  test("open beside is Ctrl+Enter on the row views, in the overlay", () => {
    expect(keysOf("openAside")).toBe("Ctrl+Enter");
    for (const v of ["todo", "board", "list"] as const) {
      const items = overlayGroups(v).flatMap((g) => g.items);
      expect(items).toContainEqual({ keys: "Ctrl+Enter", label: "Open beside" });
    }
  });

  test("at most six hints per view, each a key of that view's overlay", () => {
    for (const v of ["todo", "board", "list", "issue", "config", "none"] as const) {
      const hints = hintsFor(v);
      expect(hints.length, v).toBeGreaterThan(1);
      expect(hints.length, v).toBeLessThanOrEqual(6);
      const keys = overlayGroups(v).flatMap((g) => g.items.map((i) => i.keys));
      for (const [k] of hints) expect(keys, `${v}: ${k}`).toContain(k);
    }
  });

  test("one word per concept: issues move to a column, only plain tasks are marked", () => {
    const label = (v: HintView, keys: string) =>
      overlayGroups(v).flatMap((g) => g.items).find((i) => i.keys === keys)?.label;
    for (const v of ["board", "list", "issue"] as const) {
      expect(label(v, "m"), v).toBe("Move to column");
      expect(label(v, "c"), v).toBe("Close / reopen issue");
    }
    expect(label("todo", "m")).toBe("Move to column (task: mark)");
    expect(label("todo", "c")).toBe("Close issue / cross out task");
    expect(label("todo", "Del")).toBe("Remove from TODO (issue stays)");
    expect(hintsFor("todo")[0]).toEqual(["j/k", "move"]);
  });

  test("g and F are one action: find", () => {
    expect(keysOf("search")).toBe("g/F");
    expect(tip("Find an issue", "search")).toBe("Find an issue (g/F)");
  });

  test("the filter key is listed only where there is a filter", () => {
    const has = (v: HintView) => overlayGroups(v).some((g) => g.items.some((i) => i.keys === "/"));
    expect((["todo", "board", "list", "issue", "config"] as const).map(has)).toEqual([true, true, true, false, false]);
  });

  test("overlay for the board lists ←/→ and X", () => {
    const keys = overlayGroups("board").flatMap((g) => g.items.map((i) => i.keys));
    expect(keys).toContain("←/→");
    expect(keys).toContain("X");
    expect(hintsFor("board").map(([k]) => k)).not.toContain("←/→");
  });

  test("overlay for the dock lists only dock and global", () => {
    const groups = overlayGroups("dock");
    expect(groups.map((g) => g.group)).toEqual(["global", "dock"]);
    const keys = groups.flatMap((g) => g.items.map((i) => i.keys));
    expect(keys).not.toContain("j/k");
    expect(keys).toContain("Ctrl+J");
    expect(keys).toContain("P");
  });

  test("every view's overlay has ?", () => {
    for (const v of ["todo", "board", "list", "issue", "config", "none", "dock"] as (HintView | "dock")[]) {
      const keys = overlayGroups(v).flatMap((g) => g.items.map((i) => i.keys));
      expect(keys, v).toContain("?");
    }
  });

  test("overlay groups keep their order", () => {
    const order = ["move", "select", "edit", "todo", "global", "dock"];
    const got = overlayGroups("todo").map((g) => g.group);
    expect(got).toEqual(order);
  });
});

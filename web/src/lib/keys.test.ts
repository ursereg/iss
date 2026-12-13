import { describe, expect, test } from "vitest";
import { type Command, type HintView, type KeyInput, hints, isTextTarget, resolveKey } from "./keys";

function k(key: string, mods: Partial<Omit<KeyInput, "key">> = {}): KeyInput {
  return { key, ctrl: false, alt: false, shift: false, meta: false, inText: false, composing: false, ...mods };
}

describe("resolveKey", () => {
  test("design keys resolve", () => {
    const table: [KeyInput, Command][] = [
      [k("j"), "down"], [k("ArrowDown"), "down"],
      [k("k"), "up"], [k("ArrowUp"), "up"],
      [k("x"), "select"],
      [k("Enter"), "open"],
      [k("t"), "todo"], [k("T", { shift: true }), "todoPick"],
      [k("m"), "move"],
      [k("e"), "editTitle"],
      [k("c"), "close"],
      [k("n"), "new"],
      [k("/"), "filter"],
      [k("g"), "goto"],
      [k("\\", { ctrl: true }), "splitAside"],
      [k("1", { ctrl: true }), "focus1"], [k("2", { ctrl: true }), "focus2"], [k("3", { ctrl: true }), "focus3"],
      [k("1", { alt: true }), "focus1"], [k("2", { alt: true }), "focus2"], [k("3", { alt: true }), "focus3"],
      [k("j", { ctrl: true }), "toggleDock"], [k("J", { ctrl: true }), "toggleDock"],
      [k("z", { ctrl: true }), "undo"],
      [k("0"), "prio0"], [k("1"), "prio1"], [k("2"), "prio2"], [k("3"), "prio3"],
      [k("d"), "due"],
      [k("s"), "estimate"],
      [k("#", { shift: true }), "tags"],
      [k("h"), "toHeading"],
      [k("a"), "addTask"], [k("A", { shift: true }), "addHeading"],
      [k("Delete"), "remove"],
      [k("i"), "toIssue"],
      [k("ArrowUp", { alt: true }), "lineUp"], [k("ArrowDown", { alt: true }), "lineDown"],
      [k("Escape"), "escape"],
      [k("Enter", { ctrl: true }), "openAside"],
    ];
    for (const [input, cmd] of table) expect([input, resolveKey(input)]).toEqual([input, cmd]);
  });

  test("unmapped keys and combos are null", () => {
    for (const input of [k("q"), k("F5"), k("4"), k("k", { ctrl: true }), k("4", { alt: true }), k("Backspace"), k("ArrowDown", { shift: true }), k("z", { ctrl: true, shift: true })])
      expect(resolveKey(input)).toBeNull();
  });

  test("single letters ignored in text fields", () => {
    for (const key of ["t", "x", "j", "/", "Enter", "Delete", "Backspace", "T", "#", "1"])
      expect(resolveKey(k(key, { inText: true, shift: key === "T" || key === "#" }))).toBeNull();
  });

  test("escape and ctrl combos still resolve in text fields", () => {
    expect(resolveKey(k("Escape", { inText: true }))).toBe("escape");
    expect(resolveKey(k("j", { ctrl: true, inText: true }))).toBe("toggleDock");
    expect(resolveKey(k("\\", { ctrl: true, inText: true }))).toBe("splitAside");
    expect(resolveKey(k("ArrowDown", { alt: true, inText: true }))).toBe("lineDown");
    expect(resolveKey(k("2", { alt: true, inText: true }))).toBe("focus2");
  });

  test("ctrl+enter in a text field is the field's own (comment box, new issue)", () => {
    expect(resolveKey(k("Enter", { ctrl: true, inText: true }))).toBeNull();
  });

  test("ctrl+z in a text field is the field's own undo", () => {
    expect(resolveKey(k("z", { ctrl: true, inText: true }))).toBeNull();
  });

  test("AltGr (ctrl+alt) typing is not a combo", () => {
    expect(resolveKey(k("\\", { ctrl: true, alt: true }))).toBeNull();
    expect(resolveKey(k("ą", { ctrl: true, alt: true, inText: true }))).toBeNull();
  });

  test("stage 4 keys resolve", () => {
    const table: [KeyInput, Command][] = [
      [k("X", { shift: true }), "selectAll"],
      [k("F", { shift: true }), "search"],
      [k("P", { shift: true }), "dockPreview"],
      [k("L", { shift: true }), "dockLog"],
      [k("S", { shift: true }), "dockSync"],
      [k("C", { shift: true }), "dockConflicts"],
      [k("B", { shift: true }), "dockLabels"],
      [k("n"), "new"],
      [k("z", { ctrl: true }), "undo"],
    ];
    for (const [input, cmd] of table) expect([input, resolveKey(input)]).toEqual([input, cmd]);
  });

  test("shift letters are off in text fields", () => {
    for (const key of ["X", "F", "P", "L", "S", "C", "B"]) expect(resolveKey(k(key, { shift: true, inText: true }))).toBeNull();
  });

  test("ctrl z in a text field stays the field's", () => {
    expect(resolveKey(k("z", { ctrl: true, inText: true }))).toBeNull();
    expect(resolveKey(k("Z", { ctrl: true, inText: true }))).toBeNull();
  });

  test("composition ignored", () => {
    expect(resolveKey(k("t", { composing: true }))).toBeNull();
    expect(resolveKey(k("Escape", { composing: true }))).toBeNull();
    expect(resolveKey(k("Enter", { composing: true }))).toBeNull();
    expect(resolveKey(k("Process"))).toBeNull();
  });

  test("meta combos left to the browser", () => {
    for (const key of ["j", "z", "1", "\\", "ArrowDown", "Enter"]) expect(resolveKey(k(key, { meta: true }))).toBeNull();
  });
});

describe("hints", () => {
  test("hints exist for each view", () => {
    const views: HintView[] = ["todo", "board", "list", "issue", "none"];
    for (const v of views) {
      const h = hints(v);
      expect(h.length).toBeGreaterThan(0);
      for (const [key, label] of h) {
        expect(key).not.toBe("");
        expect(label).not.toBe("");
      }
    }
    expect(hints("todo")).toContainEqual(["Alt+↑↓", "reorder"]);
    expect(hints("board")).toContainEqual(["t/T", "to TODO"]);
  });

  test("todo hints name c, and groups are Ctrl+1..3 (design 2.8)", () => {
    expect(hints("todo").map(([k]) => k)).toContain("c");
    for (const v of ["todo", "board", "list", "issue", "none"] as HintView[]) {
      expect(hints(v)).toContainEqual(["Ctrl+1..3", "group"]);
      expect(hints(v).some(([k]) => k.startsWith("Alt+1"))).toBe(false);
    }
  });

  test("hints list n and Ctrl+Z for every view", () => {
    for (const v of ["todo", "board", "list", "issue", "none"] as HintView[]) {
      const h = hints(v);
      expect(h).toContainEqual(["n", "new"]);
      expect(h).toContainEqual(["Ctrl+Z", "undo"]);
      expect(h).toContainEqual(["F", "search"]);
      expect(h).toContainEqual(["P L S C B", "dock tab"]);
      expect(h.filter(([key]) => key === "n").length).toBe(1);
    }
    for (const v of ["todo", "list"] as HintView[]) {
      expect(hints(v)).toContainEqual(["X", "all"]);
      expect(hints(v)).toContainEqual(["Esc", "clear"]);
    }
  });

  test("returned hints are copies", () => {
    hints("todo")[0][1] = "changed";
    expect(hints("todo")[0][1]).toBe("move");
  });
});

describe("isTextTarget", () => {
  function el(tagName: string, attrs: Record<string, string> = {}, isContentEditable = false): Element {
    return { tagName, isContentEditable, getAttribute: (n: string) => attrs[n] ?? null } as unknown as Element;
  }

  test("text fields are text targets", () => {
    expect(isTextTarget(el("INPUT"))).toBe(true);
    expect(isTextTarget(el("INPUT", { type: "search" }))).toBe(true);
    expect(isTextTarget(el("INPUT", { type: "date" }))).toBe(true);
    expect(isTextTarget(el("TEXTAREA"))).toBe(true);
    expect(isTextTarget(el("SELECT"))).toBe(true);
    expect(isTextTarget(el("DIV", {}, true))).toBe(true);
    expect(isTextTarget(el("DIV", { contenteditable: "" }))).toBe(true);
  });

  test("other elements are not", () => {
    expect(isTextTarget(null)).toBe(false);
    expect(isTextTarget(el("INPUT", { type: "checkbox" }))).toBe(false);
    expect(isTextTarget(el("INPUT", { type: "radio" }))).toBe(false);
    expect(isTextTarget(el("INPUT", { type: "button" }))).toBe(false);
    expect(isTextTarget(el("BUTTON"))).toBe(false);
    expect(isTextTarget(el("DIV"))).toBe(false);
    expect(isTextTarget(el("DIV", { contenteditable: "false" }))).toBe(false);
  });
});

describe("usability keys", () => {
  test("Shift+F10 and ContextMenu open the row menu", () => {
    expect(resolveKey(k("F10", { shift: true }))).toBe("rowMenu");
    expect(resolveKey(k("ContextMenu"))).toBe("rowMenu");
    expect(resolveKey(k("F10"))).toBeNull();
    expect(resolveKey(k("F10", { shift: true, inText: true }))).toBeNull();
    expect(resolveKey(k("ContextMenu", { inText: true }))).toBeNull();
  });

  test("? opens the keys overlay", () => {
    expect(resolveKey(k("?", { shift: true }))).toBe("keysHelp");
    expect(resolveKey(k("?", { shift: true, inText: true }))).toBeNull();
  });
});

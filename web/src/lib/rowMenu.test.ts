import { describe, expect, it } from "vitest";
import { menuTarget, rowMenuItems, type MenuContext, type MenuItem, type RowFacts } from "./rowMenu";

const boardIssue: RowFacts = { view: "board", kind: "issue", address: "work:api#1", closed: false, deletable: true };
const todoTask: RowFacts = { view: "todo", kind: "task", address: null, closed: false, deletable: false };
const todoHeading: RowFacts = { view: "todo", kind: "heading", address: null, closed: false, deletable: false };
const ctx: MenuContext = {
  choices: [
    { label: "Todo", arg: "todo" },
    { label: "Doing", arg: "doing", hint: "~" },
  ],
  headings: ["Now", "Later"],
  tags: ["bug", "ui"],
  hasLocalRepo: true,
};
const row = { mode: "row", clear: false } as const;
const sel = { mode: "selection", count: 3 } as const;

const ids = (items: MenuItem[]) => items.map((i) => i.id);
const byId = (items: MenuItem[], id: string) => items.find((i) => i.id === id);

describe("menuTarget", () => {
  it("row outside a selection clears it", () => {
    expect(menuTarget(new Set(["a", "b"]), "c")).toEqual({ mode: "row", clear: true });
  });
  it("row inside keeps it with its count", () => {
    expect(menuTarget(new Set(["a", "b"]), "b")).toEqual({ mode: "selection", count: 2 });
  });
  it("no selection: row, nothing to clear", () => {
    expect(menuTarget(new Set(), "a")).toEqual({ mode: "row", clear: false });
  });
});

describe("rowMenuItems", () => {
  it("board issue row has the spec's items with keys", () => {
    const items = rowMenuItems(boardIssue, row, ctx);
    expect(items.map((i) => [i.id, i.keys])).toEqual([
      ["open", "Enter"],
      ["openBeside", "Ctrl+Enter"],
      ["todoPick", "t/T"],
      ["move", "m"],
      ["priority", "0–3"],
      ["due", "d"],
      ["estimate", "s"],
      ["tags", "#"],
      ["editTitle", "e"],
      ["close", "c"],
      ["select", "x"],
      ["delete", ""],
    ]);
    expect(byId(items, "close")!.label).toBe("Close");
    expect(byId(items, "openBeside")!.local).toBe("openBeside");
    expect(byId(items, "move")!.label).toBe("Move to column");
    expect(byId(items, "delete")!.danger).toBe(true);
    // groups: open, TODO, fields, state, danger
    expect(items.filter((i) => i.sepBefore).map((i) => i.id)).toEqual(["todoPick", "move", "close", "delete"]);
  });

  it("checklist and move items only when the facts say so", () => {
    const items = rowMenuItems({ ...boardIssue, checklist: true, movable: true }, row, ctx);
    const seps = items.flatMap((it, i) => (it.sepBefore ? [i] : []));
    const firstGroup = items.slice(0, seps[0]);
    expect(firstGroup.at(-1)!.id).toBe("checklist");
    expect(byId(items, "checklist")).toMatchObject({ label: "Checklist", keys: "l", command: "checklist" });
    expect(byId(items, "moveRepo")).toMatchObject({ label: "Move to repo…", keys: "", command: "moveRepo" });
    const groups = seps.map((start, i) => items.slice(start, seps[i + 1]));
    const deleteAt = groups.findIndex((g) => g.some((it) => it.id === "delete"));
    expect(groups[deleteAt - 1].map((it) => it.id)).toContain("moveRepo");
    // Not on a selection, and not without the facts.
    expect(ids(rowMenuItems({ ...boardIssue, checklist: true, movable: true }, sel, ctx))).not.toContain("checklist");
    expect(ids(rowMenuItems({ ...boardIssue, checklist: true, movable: true }, sel, ctx))).not.toContain("moveRepo");
    expect(ids(rowMenuItems(boardIssue, row, ctx))).not.toContain("checklist");
    expect(ids(rowMenuItems(boardIssue, row, ctx))).not.toContain("moveRepo");
  });

  it("closed issue says Reopen", () => {
    expect(byId(rowMenuItems({ ...boardIssue, closed: true }, row, ctx), "close")!.label).toBe("Reopen");
  });

  it("TODO task row: Mark, Cross out, Remove from TODO (Delete), Move to heading, Into a local issue, no Open", () => {
    const items = rowMenuItems(todoTask, row, ctx);
    expect(byId(items, "move")!.label).toBe("Mark");
    expect(byId(items, "close")!.label).toBe("Cross out");
    expect(byId(rowMenuItems({ ...todoTask, closed: true }, row, ctx), "close")!.label).toBe("Restore");
    expect(byId(items, "remove")).toMatchObject({ label: "Remove from TODO", keys: "Del", command: "remove" });
    expect(byId(items, "toHeading")).toMatchObject({ keys: "h", command: "toHeading" });
    expect(byId(items, "toHeading")!.sub!.map((s) => s.arg)).toEqual(["Now", "Later"]);
    expect(byId(items, "toIssue")).toMatchObject({ label: "Into a local issue…", keys: "i" });
    expect(ids(items)).not.toContain("open");
    expect(ids(items)).not.toContain("openBeside");
    expect(ids(items)).not.toContain("todoPick");
    expect(ids(items)).not.toContain("delete");
  });

  it("TODO issue row: Open and Move to column, Close, no Into a local issue", () => {
    const items = rowMenuItems({ ...todoTask, kind: "issue", address: "home:mgmt#2" }, row, ctx);
    expect(ids(items).slice(0, 2)).toEqual(["open", "openBeside"]);
    expect(byId(items, "move")!.label).toBe("Move to column");
    expect(byId(items, "close")!.label).toBe("Close");
    expect(ids(items)).not.toContain("toIssue");
  });

  it("finish actions say their effect", () => {
    const titles = (f: RowFacts) => {
      const items = rowMenuItems(f, row, ctx);
      return ["close", "remove", "delete"].map((id) => items.find((i) => i.id === id)?.title);
    };
    expect(titles({ ...boardIssue, deletable: true })).toEqual(["Close issue", undefined, "Delete file…"]);
    expect(titles({ ...boardIssue, closed: true, deletable: false })).toEqual(["Reopen issue", undefined, undefined]);
    expect(titles({ ...boardIssue, view: "todo", deletable: false })).toEqual([
      "Close issue", "Remove from TODO (issue stays)", undefined,
    ]);
    expect(titles(todoTask)).toEqual(["Cross out task", "Remove task from TODO", undefined]);
    expect(titles({ ...todoTask, closed: true })[0]).toBe("Restore task");
  });

  it("TODO heading row: Rename heading and Remove heading only", () => {
    const items = rowMenuItems(todoHeading, row, ctx);
    expect(items.map((i) => [i.command, i.label])).toEqual([
      ["remove", "Remove heading"],
      ["editTitle", "Rename heading"],
    ]);
  });

  it("Into a local issue needs a local repo", () => {
    expect(ids(rowMenuItems(todoTask, row, { ...ctx, hasLocalRepo: false }))).not.toContain("toIssue");
  });

  it("Move to heading needs a heading", () => {
    expect(ids(rowMenuItems(todoTask, row, { ...ctx, headings: [] }))).not.toContain("toHeading");
    expect(ids(rowMenuItems(todoTask, sel, { ...ctx, headings: [] }))).not.toContain("toHeading");
  });

  it("Delete only when deletable", () => {
    expect(ids(rowMenuItems({ ...boardIssue, deletable: false }, row, ctx))).not.toContain("delete");
    expect(ids(rowMenuItems({ ...boardIssue, view: "list" }, row, ctx))).toContain("delete");
  });

  it("selection leaves out single-row items", () => {
    for (const f of [boardIssue, { ...boardIssue, view: "list" as const }, todoTask]) {
      const got = ids(rowMenuItems(f, sel, ctx));
      for (const id of ["open", "openBeside", "editTitle", "toIssue", "select"]) expect(got).not.toContain(id);
    }
    const items = rowMenuItems(boardIssue, sel, ctx);
    expect(ids(items)).toEqual([
      "todoPick",
      "removeFromTodo",
      "move",
      "priority",
      "due",
      "estimate",
      "tags",
      "removeTag",
      "close",
      "delete",
    ]);
    expect(byId(items, "close")!.label).toBe("Close / Reopen");
    expect(byId(items, "removeTag")!.sub!.map((s) => [s.command, s.arg])).toEqual([
      ["removeTag", "bug"],
      ["removeTag", "ui"],
    ]);
  });

  it("selection on TODO: Move to heading without a key", () => {
    const items = rowMenuItems(todoTask, sel, ctx);
    expect(byId(items, "toHeading")).toMatchObject({ keys: "", command: "toHeading" });
    expect(byId(items, "remove")).toMatchObject({ keys: "Del", command: "remove" });
    expect(ids(items)).not.toContain("todoPick");
    expect(ids(items)).not.toContain("removeFromTodo");
  });

  it("selection on list: Remove from TODO is removeFromTodo", () => {
    const items = rowMenuItems({ ...boardIssue, view: "list" }, sel, ctx);
    expect(byId(items, "removeFromTodo")).toMatchObject({ label: "Remove from TODO", keys: "", command: "removeFromTodo" });
    expect(ids(items)).not.toContain("remove");
  });

  it("submenu picks carry their argument", () => {
    const items = rowMenuItems(boardIssue, row, ctx);
    const doing = byId(items, "move")!.sub!.find((s) => s.label === "Doing")!;
    expect(doing).toEqual({ label: "Doing", command: "move", arg: "doing", hint: "~" });
    const prio = byId(items, "priority")!.sub!;
    expect(prio.map((s) => s.label)).toEqual(["none", "!", "!!", "!!!"]);
    expect(prio[2]).toMatchObject({ command: "prio2", hint: "2" });
    expect(prio[2].arg).toBeUndefined();
  });

  it("no columns: no Move item", () => {
    expect(ids(rowMenuItems(boardIssue, row, { ...ctx, choices: [] }))).not.toContain("move");
  });
});

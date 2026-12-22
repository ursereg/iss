// The row menu's model (usability spec "Row menu", plan Task 4): which items a row (or a
// selection) gets, in which order, with labels and keys from the action table. Items carry a
// command (plus an argument for submenu picks) that the host runs through the tab's handlers,
// so an item does exactly what its key does. Pure.

import { ACTIONS, keysOf, type Command } from "./actions";

export type RowView = "todo" | "board" | "list";

export interface RowFacts {
  view: RowView;
  kind: "issue" | "task" | "heading";
  /** The issue's address; null for plain TODO tasks and headings. */
  address: string | null;
  /** Issue closed, or task crossed out. */
  closed: boolean;
  /** `summary.local || summary.new_issue`. */
  deletable: boolean;
  /** The row's issue has checklist items. Unset: no Checklist item. */
  checklist?: boolean;
  /** A local issue, and another local repo exists. Unset: no Move to repo… item. */
  movable?: boolean;
}

export interface MenuChoice {
  label: string;
  arg: string;
  hint?: string;
}

export interface MenuContext {
  /** Row mode: the row's columns (board, list) or marks (TODO); selection mode: the selection's columns. */
  choices: MenuChoice[];
  headings: string[];
  /** The selection's tags (selection mode). */
  tags: string[];
  hasLocalRepo: boolean;
}

export type MenuTarget = { mode: "row"; clear: boolean } | { mode: "selection"; count: number };

/** Call 2: a row inside a non-empty selection acts on the selection; any other row acts alone
 * and clears the selection (if there was one). */
export function menuTarget(selection: ReadonlySet<string>, rowId: string): MenuTarget {
  if (selection.size > 0 && selection.has(rowId)) return { mode: "selection", count: selection.size };
  return { mode: "row", clear: selection.size > 0 };
}

export interface MenuSubItem {
  label: string;
  command: Command;
  arg?: string;
  hint?: string;
}

export interface MenuItem {
  id: string;
  label: string;
  /** Tooltip: what the item does, for the ones that finish or remove something. */
  title?: string;
  /** Key text shown in the menu ("" for none). */
  keys: string;
  command?: Command;
  arg?: string;
  sub?: MenuSubItem[];
  local?: "openBeside";
  danger?: boolean;
  sepBefore?: boolean;
}

function labelOf(id: string): string {
  const a = ACTIONS.find((x) => x.id === id);
  if (!a) throw new Error(`unknown action: ${id}`);
  return a.label;
}

const PRIO_LABELS = ["none", "!", "!!", "!!!"] as const;
const PRIO_COMMANDS: readonly Command[] = ["prio0", "prio1", "prio2", "prio3"];

function priorityItem(): MenuItem {
  const bind = ACTIONS.find((a) => a.id === "priority")!.bind;
  return {
    id: "priority",
    label: labelOf("priority"),
    keys: keysOf("priority"),
    sub: PRIO_COMMANDS.map((command, i) => ({ label: PRIO_LABELS[i], command, hint: bind[command]?.[0]?.key })),
  };
}

function choiceSub(command: Command, choices: readonly MenuChoice[]): MenuSubItem[] {
  return choices.map((c) => ({ label: c.label, command, arg: c.arg, ...(c.hint !== undefined ? { hint: c.hint } : {}) }));
}

const item = (id: string, command: Command, label = labelOf(id), keys = keysOf(id)): MenuItem => ({
  id,
  label,
  keys,
  command,
});

/** Joins the non-empty groups, marking the first item of each later group with `sepBefore`. */
function joinGroups(groups: MenuItem[][]): MenuItem[] {
  const out: MenuItem[] = [];
  for (const g of groups) {
    if (g.length === 0) continue;
    g.forEach((it, i) => out.push(i === 0 && out.length > 0 ? { ...it, sepBefore: true } : it));
  }
  return out;
}

/** The menu's items, grouped open, TODO, fields, state, danger. */
export function rowMenuItems(f: RowFacts, t: MenuTarget, ctx: MenuContext): MenuItem[] {
  return t.mode === "selection" ? selectionItems(f, ctx) : rowItems(f, ctx);
}

function rowItems(f: RowFacts, ctx: MenuContext): MenuItem[] {
  const onTodo = f.view === "todo";

  if (f.kind === "heading") {
    // Headings exist on TODO only: rename and remove, nothing else applies.
    return joinGroups([
      [item("remove", "remove", "Remove heading")],
      [item("editTitle", "editTitle", "Rename heading")],
    ]);
  }

  const open: MenuItem[] = [];
  if (f.address !== null) {
    open.push(item("open", "open"));
    open.push({ id: "openBeside", label: labelOf("openAside"), keys: keysOf("openAside"), local: "openBeside" });
  }
  if (f.checklist) open.push(item("checklist", "checklist"));

  const todo: MenuItem[] = [];
  if (onTodo) {
    const title = f.kind === "task" ? "Remove task from TODO" : "Remove from TODO (issue stays)";
    todo.push({ ...item("remove", "remove"), title });
    if (ctx.headings.length > 0) {
      todo.push({ ...item("toHeading", "toHeading"), sub: choiceSub("toHeading", ctx.headings.map((h) => ({ label: h, arg: h }))) });
    }
    if (f.kind === "task" && ctx.hasLocalRepo) todo.push(item("toIssue", "toIssue", `${labelOf("toIssue")}…`));
  } else {
    todo.push(item("todoPick", "todoPick", labelOf("toTodo"), keysOf("toTodo")));
  }

  const fields: MenuItem[] = [];
  if (ctx.choices.length > 0) {
    fields.push({ ...item("move", "move", f.kind === "task" ? "Mark" : "Move to column"), sub: choiceSub("move", ctx.choices) });
  }
  fields.push(priorityItem(), item("due", "due"), item("estimate", "estimate"), item("tags", "tags"));
  fields.push(item("editTitle", "editTitle"));

  const closeLabel = f.kind === "task" ? (f.closed ? "Restore" : "Cross out") : f.closed ? "Reopen" : "Close";
  const closeTitle = `${closeLabel} ${f.kind}`;
  const state: MenuItem[] = [{ ...item("close", "close", closeLabel), title: closeTitle }, item("select", "select")];
  if (f.movable) state.push(item("moveRepo", "moveRepo"));

  const danger: MenuItem[] = f.deletable ? [{ ...item("delete", "delete"), title: "Delete file…", danger: true }] : [];

  return joinGroups([open, todo, fields, state, danger]);
}

function selectionItems(f: RowFacts, ctx: MenuContext): MenuItem[] {
  const onTodo = f.view === "todo";

  const todo: MenuItem[] = [];
  if (onTodo) {
    if (ctx.headings.length > 0) {
      // Decision 5: no key, since `h` acts on the cursor line only.
      todo.push({
        ...item("toHeading", "toHeading", labelOf("toHeading"), ""),
        sub: choiceSub("toHeading", ctx.headings.map((h) => ({ label: h, arg: h }))),
      });
    }
    todo.push({ ...item("remove", "remove"), title: "Remove from TODO (issues stay)" });
  } else {
    todo.push(item("todoPick", "todoPick", labelOf("toTodo"), keysOf("toTodo")));
    todo.push({ ...item("removeFromTodo", "removeFromTodo"), title: "Remove from TODO (issues stay)" });
  }

  const fields: MenuItem[] = [];
  if (ctx.choices.length > 0) fields.push({ ...item("move", "move", "Move to column"), sub: choiceSub("move", ctx.choices) });
  fields.push(priorityItem(), item("due", "due"), item("estimate", "estimate"), item("tags", "tags"));
  if (ctx.tags.length > 0) {
    fields.push({ ...item("removeTag", "removeTag"), sub: choiceSub("removeTag", ctx.tags.map((g) => ({ label: g, arg: g }))) });
  }

  const state: MenuItem[] = [{ ...item("close", "close", "Close / Reopen"), title: "Close or reopen the selected issues" }];
  const danger: MenuItem[] = [{ ...item("delete", "delete"), title: "Delete files…", danger: true }];

  return joinGroups([todo, fields, state, danger]);
}

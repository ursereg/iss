// Key -> command resolution and per-view key hints (design 2.8, plan Decisions 10 and 11;
// stage 4 Decision 21 for the Shift+letter keys).
// Pure: the shell's keyboard dispatcher turns a KeyboardEvent into a KeyInput and runs the
// focused tab's handler for the command.

export type Command =
  | "down" | "up" | "select" | "open" | "todo" | "todoPick" | "move" | "editTitle" | "close"
  | "new" | "filter" | "goto" | "splitAside" | "focus1" | "focus2" | "focus3" | "toggleDock"
  | "undo" | "prio0" | "prio1" | "prio2" | "prio3" | "due" | "estimate" | "tags" | "toHeading"
  | "addTask" | "addHeading" | "remove" | "toIssue" | "lineUp" | "lineDown" | "escape"
  | "selectAll" | "search" | "dockPreview" | "dockLog" | "dockSync" | "dockConflicts" | "dockLabels";

export interface KeyInput {
  key: string;
  ctrl: boolean;
  alt: boolean;
  shift: boolean;
  meta: boolean;
  inText: boolean;
  composing: boolean;
}

// Keys without Ctrl/Alt. Printable characters already carry Shift in `key` ("T", "A", "#"),
// so Shift is ignored for them; named keys (Enter, arrows, Delete) need Shift up.
const PLAIN: Record<string, Command> = {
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
  // Delete only: Backspace is too easy to hit, and a removed line has no undo yet.
  Delete: "remove",
  i: "toIssue",
  // Shift+letter (stage 4 Decision 21): select all shown, search, the dock's tabs.
  X: "selectAll",
  F: "search",
  P: "dockPreview", L: "dockLog", S: "dockSync", C: "dockConflicts", B: "dockLabels",
};

const CTRL: Record<string, Command> = {
  "\\": "splitAside",
  "1": "focus1", "2": "focus2", "3": "focus3",
  j: "toggleDock",
  z: "undo",
};

const ALT: Record<string, Command> = {
  "1": "focus1", "2": "focus2", "3": "focus3",
  ArrowUp: "lineUp", ArrowDown: "lineDown",
};

// Commands a text field keeps for itself: Ctrl+Z there is the field's own undo.
const TEXT_NATIVE: ReadonlySet<Command> = new Set<Command>(["undo"]);

export function resolveKey(e: KeyInput): Command | null {
  if (e.composing || e.key === "Process" || e.key === "Dead") return null;
  if (e.meta) return null;
  if (e.key === "Escape") return "escape";
  // Ctrl+Alt together is AltGr on Windows/Linux layouts (Polish ą, German \): typing, not a combo.
  if (e.ctrl && e.alt) return null;
  if (e.ctrl || e.alt) {
    if (e.shift) return null;
    const table = e.ctrl ? CTRL : ALT;
    const key = e.key.length === 1 ? e.key.toLowerCase() : e.key;
    const cmd = table[key] ?? null;
    if (cmd && e.inText && TEXT_NATIVE.has(cmd)) return null;
    return cmd;
  }
  if (e.inText) return null;
  if (e.key.length > 1 && e.shift) return null;
  return PLAIN[e.key] ?? null;
}

export type HintView = "todo" | "board" | "list" | "issue" | "config" | "none";

const GLOBAL: [string, string][] = [
  ["/", "filter"],
  ["g", "go to"],
  ["n", "new"],
  ["F", "search"],
  ["Ctrl+Z", "undo"],
  ["Ctrl+1..3", "group"],
  ["Ctrl+J", "dock"],
  ["P L S C B", "dock tab"],
];

const SELECTION: [string, string][] = [
  ["X", "all"],
  ["Esc", "clear"],
];

const ISSUE_FIELDS: [string, string][] = [
  ["0–3", "priority"],
  ["d", "due"],
  ["s", "estimate"],
  ["#", "tags"],
];

const HINTS: Record<HintView, [string, string][]> = {
  todo: [
    ["j/k", "move"],
    ["Alt+↑↓", "reorder"],
    ["x", "select"],
    ...SELECTION,
    ["Enter", "open"],
    ["m", "mark"],
    ["e", "edit"],
    ["c", "cross out"],
    ...ISSUE_FIELDS,
    ["h", "to heading"],
    ["a/A", "add task/heading"],
    ["i", "to issue"],
    ["Del", "remove"],
    ...GLOBAL,
  ],
  board: [
    ["j/k", "move"],
    ["x", "select"],
    ["Enter", "open"],
    ["t/T", "to TODO"],
    ["m", "column"],
    ["e", "edit"],
    ["c", "close"],
    ...ISSUE_FIELDS,
    ...GLOBAL,
  ],
  list: [
    ["j/k", "move"],
    ["x", "select"],
    ...SELECTION,
    ["Enter", "open"],
    ["t/T", "to TODO"],
    ["m", "column"],
    ["e", "edit"],
    ["c", "close"],
    ...ISSUE_FIELDS,
    ...GLOBAL,
  ],
  issue: [
    ["t/T", "to TODO"],
    ["m", "column"],
    ["e", "edit"],
    ["c", "close"],
    ...ISSUE_FIELDS,
    ["Ctrl+\\", "split aside"],
    ...GLOBAL,
  ],
  config: [...GLOBAL],
  none: [...GLOBAL],
};

export function hints(v: HintView): [key: string, label: string][] {
  return HINTS[v].map(([k, l]) => [k, l]);
}

const NON_TEXT_INPUTS = new Set(["checkbox", "radio", "button", "submit", "reset", "range", "color", "file", "image"]);

// Duck-typed (tagName, getAttribute, isContentEditable) so it works on any Element and in tests
// without a DOM implementation.
export function isTextTarget(el: Element | null): boolean {
  if (!el) return false;
  const tag = el.tagName.toUpperCase();
  if (tag === "TEXTAREA" || tag === "SELECT") return true;
  if (tag === "INPUT") {
    const type = (el.getAttribute("type") ?? "text").toLowerCase();
    return !NON_TEXT_INPUTS.has(type);
  }
  if ((el as HTMLElement).isContentEditable) return true;
  const ce = el.getAttribute("contenteditable");
  return ce !== null && ce.toLowerCase() !== "false";
}

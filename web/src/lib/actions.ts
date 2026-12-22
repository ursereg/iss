// The action table (usability plan Decision 1): every keyboard action described once. The key
// maps of lib/keys.ts, the status-line hints, the row menu, tooltips, the bulk bar's key hints
// and the `?` overlay all read from it. Pure.

export type Command =
  | "down" | "up" | "select" | "open" | "todo" | "todoPick" | "move" | "editTitle" | "close"
  | "new" | "filter" | "goto" | "splitAside" | "openAside" | "focus1" | "focus2" | "focus3" | "toggleDock"
  | "undo" | "prio0" | "prio1" | "prio2" | "prio3" | "due" | "estimate" | "tags" | "toHeading"
  | "addTask" | "addHeading" | "remove" | "toIssue" | "lineUp" | "lineDown" | "escape"
  | "selectAll" | "search" | "dockPreview" | "dockLog" | "dockSync" | "dockConflicts" | "dockLabels"
  | "rowMenu" | "keysHelp" | "checklist"
  // No key: the bulk bar's buttons and the row menu use them.
  | "delete" | "removeFromTodo" | "removeTag" | "moveRepo";

export type HintView = "todo" | "board" | "list" | "issue" | "config" | "none";

export type KeyGroup = "move" | "select" | "edit" | "todo" | "global" | "dock";

/** One key. `shift` only for named keys (F10): printable keys carry Shift in `key` ("T", "#"). */
export interface Binding {
  key: string;
  mod?: "ctrl" | "alt" | "shift";
}

export interface ActionDef {
  id: string;
  commands: readonly Command[];
  bind: Partial<Record<Command, readonly Binding[]>>;
  /** The key text shown everywhere ("" for none). */
  keys: string;
  /** One command's own key inside a multi-command action (a/A, t/T). */
  cmdKeys?: Partial<Record<Command, string>>;
  /** Menu, overlay and tooltip wording. */
  label: string;
  /** The overlay's wording in one view, where the key does more than one thing. */
  labelIn?: Partial<Record<HintView, string>>;
  /** Status-line word. */
  hint: string;
  hintIn?: Partial<Record<HintView, string>>;
  group: KeyGroup;
  views: readonly HintView[] | "all";
  inOverlay?: boolean;
}

const ROWS: readonly HintView[] = ["todo", "board", "list"];
const ISSUE_ROWS: readonly HintView[] = ["todo", "board", "list", "issue"];
const ISSUE_ONLY_ROWS: readonly HintView[] = ["board", "list", "issue"];

const k = (key: string): Binding[] => [{ key }];

export const ACTIONS: readonly ActionDef[] = [
  {
    id: "nav", commands: ["down", "up"],
    bind: { down: [{ key: "j" }, { key: "ArrowDown" }], up: [{ key: "k" }, { key: "ArrowUp" }] },
    keys: "j/k", cmdKeys: { down: "j", up: "k" }, label: "Move down / up", hint: "move",
    group: "move", views: ROWS,
  },
  {
    id: "column", commands: [], bind: {}, keys: "←/→", label: "Previous / next column", hint: "column",
    group: "move", views: ["board"],
  },
  {
    id: "reorder", commands: ["lineUp", "lineDown"],
    bind: { lineUp: [{ key: "ArrowUp", mod: "alt" }], lineDown: [{ key: "ArrowDown", mod: "alt" }] },
    keys: "Alt+↑↓", cmdKeys: { lineUp: "Alt+↑", lineDown: "Alt+↓" }, label: "Move line up / down", hint: "reorder",
    group: "move", views: ["todo"],
  },
  {
    id: "select", commands: ["select"], bind: { select: k("x") }, keys: "x", label: "Select", hint: "select",
    group: "select", views: ROWS,
  },
  {
    id: "selectAll", commands: ["selectAll"], bind: { selectAll: k("X") }, keys: "X", label: "Select all", hint: "all",
    group: "select", views: ROWS,
  },
  {
    id: "escape", commands: ["escape"], bind: {}, keys: "Esc", label: "Clear the selection", hint: "clear",
    group: "select", views: ROWS,
  },
  {
    id: "open", commands: ["open"], bind: { open: k("Enter") }, keys: "Enter", label: "Open", hint: "open",
    group: "move", views: ROWS,
  },
  {
    // The cursor row's issue beside the current group (layout openAside), as the row menu's item.
    // A text field keeps Ctrl+Enter for itself (lib/keys.ts TEXT_NATIVE: comment box, new issue).
    id: "openAside", commands: ["openAside"], bind: { openAside: [{ key: "Enter", mod: "ctrl" }] },
    keys: "Ctrl+Enter", label: "Open beside", hint: "beside", group: "move", views: ROWS,
  },
  {
    id: "toTodo", commands: ["todo", "todoPick"], bind: { todo: k("t"), todoPick: k("T") },
    keys: "t/T", cmdKeys: { todo: "t", todoPick: "T" }, label: "To TODO…", hint: "to TODO",
    group: "todo", views: ISSUE_ONLY_ROWS,
  },
  {
    id: "move", commands: ["move"], bind: { move: k("m") }, keys: "m", label: "Move to column", hint: "column",
    labelIn: { todo: "Move to column (task: mark)" }, hintIn: { todo: "column/mark" }, group: "edit", views: ISSUE_ROWS,
  },
  {
    id: "editTitle", commands: ["editTitle"], bind: { editTitle: k("e") }, keys: "e", label: "Edit title", hint: "edit",
    group: "edit", views: ISSUE_ROWS,
  },
  {
    id: "close", commands: ["close"], bind: { close: k("c") }, keys: "c", label: "Close / reopen issue", hint: "close",
    labelIn: { todo: "Close issue / cross out task" }, hintIn: { todo: "close/cross out" }, group: "edit", views: ISSUE_ROWS,
  },
  {
    id: "priority", commands: ["prio0", "prio1", "prio2", "prio3"],
    bind: { prio0: k("0"), prio1: k("1"), prio2: k("2"), prio3: k("3") },
    keys: "0–3", label: "Priority", hint: "priority", group: "edit", views: ISSUE_ROWS,
  },
  {
    id: "due", commands: ["due"], bind: { due: k("d") }, keys: "d", label: "Due…", hint: "due",
    group: "edit", views: ISSUE_ROWS,
  },
  {
    id: "estimate", commands: ["estimate"], bind: { estimate: k("s") }, keys: "s", label: "Estimate…", hint: "estimate",
    group: "edit", views: ISSUE_ROWS,
  },
  {
    id: "tags", commands: ["tags"], bind: { tags: k("#") }, keys: "#", label: "Tags…", hint: "tags",
    group: "edit", views: ISSUE_ROWS,
  },
  {
    // Unfold / fold the row's checklist. In `?` and the row menu.
    id: "checklist", commands: ["checklist"], bind: { checklist: k("l") }, keys: "l", label: "Checklist",
    hint: "checklist", group: "edit", views: ROWS,
  },
  {
    id: "toHeading", commands: ["toHeading"], bind: { toHeading: k("h") }, keys: "h", label: "Move to heading",
    hint: "to heading", group: "todo", views: ["todo"],
  },
  {
    id: "add", commands: ["addTask", "addHeading"], bind: { addTask: k("a"), addHeading: k("A") },
    keys: "a/A", cmdKeys: { addTask: "a", addHeading: "A" }, label: "Add task / heading", hint: "add task/heading",
    group: "todo", views: ["todo"],
  },
  {
    id: "toIssue", commands: ["toIssue"], bind: { toIssue: k("i") }, keys: "i", label: "Into a local issue",
    hint: "to issue", group: "todo", views: ["todo"],
  },
  {
    // Delete only: Backspace is too easy to hit.
    id: "remove", commands: ["remove"], bind: { remove: k("Delete") }, keys: "Del", label: "Remove from TODO",
    labelIn: { todo: "Remove from TODO (issue stays)" }, hint: "remove", group: "todo", views: ["todo"],
  },
  {
    id: "splitAside", commands: ["splitAside"], bind: { splitAside: [{ key: "\\", mod: "ctrl" }] }, keys: "Ctrl+\\",
    label: "Split the tab aside", hint: "split aside", group: "global", views: ["issue"],
  },
  {
    id: "rowMenu", commands: ["rowMenu"], bind: { rowMenu: [{ key: "ContextMenu" }, { key: "F10", mod: "shift" }] },
    keys: "Shift+F10", label: "Row menu", hint: "menu", group: "move", views: ROWS,
  },
  {
    id: "filter", commands: ["filter"], bind: { filter: k("/") }, keys: "/", label: "Filter", hint: "filter",
    group: "global", views: ROWS,
  },
  {
    id: "new", commands: ["new"], bind: { new: k("n") }, keys: "n", label: "New issue", hint: "new",
    group: "global", views: "all",
  },
  {
    // The top bar's one find box: full-text search, and a ref, address or GitLab URL to jump to.
    id: "search", commands: ["goto", "search"], bind: { goto: k("g"), search: k("F") }, keys: "g/F",
    label: "Find an issue", hint: "find",
    group: "global", views: "all",
  },
  {
    id: "undo", commands: ["undo"], bind: { undo: [{ key: "z", mod: "ctrl" }] }, keys: "Ctrl+Z", label: "Undo",
    hint: "undo", group: "global", views: "all",
  },
  {
    id: "focusGroup", commands: ["focus1", "focus2", "focus3"],
    bind: {
      focus1: [{ key: "1", mod: "ctrl" }, { key: "1", mod: "alt" }],
      focus2: [{ key: "2", mod: "ctrl" }, { key: "2", mod: "alt" }],
      focus3: [{ key: "3", mod: "ctrl" }, { key: "3", mod: "alt" }],
    },
    keys: "Ctrl+1..3", cmdKeys: { focus1: "Ctrl+1", focus2: "Ctrl+2", focus3: "Ctrl+3" },
    label: "Focus group 1–3", hint: "group", group: "global", views: "all",
  },
  {
    id: "toggleDock", commands: ["toggleDock"], bind: { toggleDock: [{ key: "j", mod: "ctrl" }] }, keys: "Ctrl+J",
    label: "Show / hide the dock", hint: "dock", group: "dock", views: "all",
  },
  {
    id: "dockPreview", commands: ["dockPreview"], bind: { dockPreview: k("P") }, keys: "P", label: "Preview",
    hint: "preview", group: "dock", views: "all",
  },
  {
    id: "dockLog", commands: ["dockLog"], bind: { dockLog: k("L") }, keys: "L", label: "Log", hint: "log",
    group: "dock", views: "all",
  },
  {
    id: "dockSync", commands: ["dockSync"], bind: { dockSync: k("S") }, keys: "S", label: "Sync", hint: "sync",
    group: "dock", views: "all",
  },
  {
    id: "dockConflicts", commands: ["dockConflicts"], bind: { dockConflicts: k("C") }, keys: "C", label: "Conflicts",
    hint: "conflicts", group: "dock", views: "all",
  },
  {
    id: "dockLabels", commands: ["dockLabels"], bind: { dockLabels: k("B") }, keys: "B", label: "Labels",
    hint: "labels", group: "dock", views: "all",
  },
  {
    id: "keysHelp", commands: ["keysHelp"], bind: { keysHelp: k("?") }, keys: "?", label: "Keys", hint: "keys",
    group: "global", views: "all",
  },
  // No key: the bulk bar and the row menu.
  {
    id: "delete", commands: ["delete"], bind: {}, keys: "", label: "Delete…", hint: "delete",
    group: "edit", views: ROWS, inOverlay: false,
  },
  {
    id: "moveRepo", commands: ["moveRepo"], bind: {}, keys: "", label: "Move to repo…", hint: "move to repo",
    group: "edit", views: ISSUE_ROWS, inOverlay: false,
  },
  {
    id: "removeFromTodo", commands: ["removeFromTodo"], bind: {}, keys: "", label: "Remove from TODO",
    hint: "remove from TODO", group: "todo", views: ROWS, inOverlay: false,
  },
  {
    id: "removeTag", commands: ["removeTag"], bind: {}, keys: "", label: "Remove tag", hint: "remove tag",
    group: "edit", views: ROWS, inOverlay: false,
  },
];

export interface KeyMaps {
  plain: Record<string, Command>;
  ctrl: Record<string, Command>;
  alt: Record<string, Command>;
  shiftNamed: Record<string, Command>;
}

export function bindings(): KeyMaps {
  const maps: KeyMaps = { plain: {}, ctrl: {}, alt: {}, shiftNamed: {} };
  for (const a of ACTIONS) {
    for (const [cmd, list] of Object.entries(a.bind) as [Command, readonly Binding[]][]) {
      for (const b of list) {
        const map = b.mod === "ctrl" ? maps.ctrl : b.mod === "alt" ? maps.alt : b.mod === "shift" ? maps.shiftNamed : maps.plain;
        map[b.key] = cmd;
      }
    }
  }
  return maps;
}

function findAction(idOrCommand: string): { action: ActionDef; cmd: Command | null } {
  const byId = ACTIONS.find((a) => a.id === idOrCommand);
  if (byId) return { action: byId, cmd: null };
  const byCmd = ACTIONS.find((a) => (a.commands as readonly string[]).includes(idOrCommand));
  if (byCmd) return { action: byCmd, cmd: idOrCommand as Command };
  throw new Error(`unknown action or command: ${idOrCommand}`);
}

/** The key text of an action id, or of a command (its own key inside its action when it has one). */
export function keysOf(idOrCommand: string): string {
  const { action, cmd } = findAction(idOrCommand);
  return (cmd && action.cmdKeys?.[cmd]) ?? action.keys;
}

/** A tooltip: "Close (c)", or the label alone when the action has no key. */
export function tip(label: string, id: string): string {
  const keys = keysOf(id);
  return keys ? `${label} (${keys})` : label;
}

function inView(a: ActionDef, v: HintView): boolean {
  return a.views === "all" || a.views.includes(v);
}

// The few keys the status line names per view; the `?` overlay lists them all.
const HINTS: Record<HintView, readonly string[]> = {
  todo: ["nav", "open", "add", "move", "close", "toHeading"],
  board: ["nav", "open", "move", "toTodo", "close", "filter"],
  list: ["nav", "open", "move", "toTodo", "select", "filter"],
  issue: ["editTitle", "move", "close", "toTodo", "splitAside", "undo"],
  config: ["search", "new", "undo"],
  none: ["search", "new", "undo"],
};

export function hintsFor(v: HintView): [key: string, label: string][] {
  return HINTS[v].map((id) => {
    const { action: a } = findAction(id);
    return [a.keys, a.hintIn?.[v] ?? a.hint];
  });
}

const GROUPS: readonly [KeyGroup, string][] = [
  ["move", "Move"],
  ["select", "Select"],
  ["edit", "Edit"],
  ["todo", "TODO"],
  ["global", "Global"],
  ["dock", "Dock"],
];

export interface OverlayGroup {
  group: KeyGroup;
  title: string;
  items: { keys: string; label: string }[];
}

/** The `?` overlay's groups for a view, or for the dock (its keys and the global ones). */
export function overlayGroups(scope: HintView | "dock"): OverlayGroup[] {
  const shown = ACTIONS.filter((a) => {
    if (a.inOverlay === false || a.keys === "") return false;
    if (scope === "dock") return (a.group === "dock" || a.group === "global") && a.views === "all";
    return inView(a, scope);
  });
  return GROUPS.map(([group, title]) => ({
    group,
    title,
    items: shown
      .filter((a) => a.group === group)
      .map((a) => ({ keys: a.keys, label: (scope !== "dock" && a.labelIn?.[scope]) || a.label })),
  })).filter((g) => g.items.length > 0);
}

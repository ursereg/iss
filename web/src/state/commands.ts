// Command handlers: each tab registers its own while mounted; the focused tab's run first, then
// the global ones. Stage 4 commands nobody handles yet say so in the status line.
import { notify } from "../data/notices";
import { focusedTab } from "../lib/layout";
import type { Command } from "../lib/keys";
import { layoutStore } from "./layoutStore";

type Handlers = Partial<Record<Command, () => void>>;

const tabHandlers = new Map<string, Handlers[]>();
const globalHandlers = new Map<Command, () => void>();

const NOT_BUILT: Partial<Record<Command, string>> = {
  new: "New issue",
  undo: "Undo",
  open: "Opening this row",
};

/** Register a tab's handlers (call in a component); returns the unregister function. */
export function registerCommands(tabId: string, handlers: Handlers): () => void {
  const list = tabHandlers.get(tabId) ?? [];
  list.push(handlers);
  tabHandlers.set(tabId, list);
  return () => {
    const l = tabHandlers.get(tabId);
    if (!l) return;
    const i = l.indexOf(handlers);
    if (i >= 0) l.splice(i, 1);
    if (l.length === 0) tabHandlers.delete(tabId);
  };
}

export function registerGlobal(cmd: Command, fn: () => void): () => void {
  globalHandlers.set(cmd, fn);
  return () => {
    if (globalHandlers.get(cmd) === fn) globalHandlers.delete(cmd);
  };
}

/** Runs a command; false when nothing handles it (the key then keeps its browser meaning). */
export function runCommand(cmd: Command): boolean {
  const tab = focusedTab(layoutStore.layout());
  const list = tab ? tabHandlers.get(tab.id) : undefined;
  if (list) {
    // Latest registration wins (a mode component over its view).
    for (let i = list.length - 1; i >= 0; i--) {
      const h = list[i][cmd];
      if (h) {
        h();
        return true;
      }
    }
  }
  const g = globalHandlers.get(cmd);
  if (g) {
    g();
    return true;
  }
  const what = NOT_BUILT[cmd];
  if (what) {
    notify(`${what}: not built yet`);
    return true;
  }
  return false;
}

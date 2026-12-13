// Command handlers: each tab registers its own while mounted; the focused tab's run first, then
// the global ones. Commands nobody handles yet say so in the status line. A handler may take an
// argument (a row menu's submenu pick); keys run commands without one.
import { notify } from "../data/notices";
import { focusedTab } from "../lib/layout";
import type { Command } from "../lib/keys";
import { layoutStore } from "./layoutStore";

export type Handler = (arg?: string) => void;
type Handlers = Partial<Record<Command, Handler>>;

const tabHandlers = new Map<string, Handlers[]>();
const globalHandlers = new Map<Command, Handler>();

const NOT_BUILT: Partial<Record<Command, string>> = {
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

export function registerGlobal(cmd: Command, fn: Handler): () => void {
  globalHandlers.set(cmd, fn);
  return () => {
    if (globalHandlers.get(cmd) === fn) globalHandlers.delete(cmd);
  };
}

/** Runs a command in the focused tab; false when nothing handles it (the key then keeps its
 * browser meaning). */
export function runCommand(cmd: Command, arg?: string): boolean {
  const tab = focusedTab(layoutStore.layout());
  return runCommandIn(tab?.id ?? null, cmd, arg);
}

/** Runs a command in the given tab (a row menu's tab, focused or not), then the globals. */
export function runCommandIn(tabId: string | null, cmd: Command, arg?: string): boolean {
  const list = tabId !== null ? tabHandlers.get(tabId) : undefined;
  if (list) {
    // Latest registration wins (a mode component over its view).
    for (let i = list.length - 1; i >= 0; i--) {
      const h = list[i][cmd];
      if (h) {
        h(arg);
        return true;
      }
    }
  }
  const g = globalHandlers.get(cmd);
  if (g) {
    g(arg);
    return true;
  }
  const what = NOT_BUILT[cmd];
  if (what) {
    notify(`${what}: not built yet`);
    return true;
  }
  return false;
}

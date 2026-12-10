// Which dock tab to show, and which conflict the Conflicts panel should bring forward (a log
// line's Resolve, a conflict marker). Not persisted.
import { createSignal } from "solid-js";
import { setDock, type DockTab } from "../lib/layout";
import { layoutStore } from "./layoutStore";

const [focus, setFocus] = createSignal<string | null>(null);

/** The issue address the Conflicts panel should show first, if any. */
export const conflictFocus = (): string | null => focus();

/** Opens the dock on `tab`. */
export function showDock(tab: DockTab): void {
  layoutStore.update((l) => setDock(l, { tab, open: true }));
}

/** Opens Dock: Conflicts on the issue at `address`. */
export function showConflict(address: string): void {
  setFocus(address);
  showDock("conflicts");
}

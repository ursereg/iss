// The `?` keys overlay (usability plan Task 7, spec Call 5): open or not, and which keys it lists.
// The scope is the focused tab's view, as the status line's hints; with focus in the dock, the
// dock's keys plus the global ones. Not persisted.
import { createSignal } from "solid-js";
import type { HintView } from "../lib/actions";
import type { Tab } from "../lib/layout";

const [open, setOpen] = createSignal(false);

export const keysOpen = (): boolean => open();
export function toggleKeys(): void {
  setOpen((o) => !o);
}
export function closeKeys(): void {
  setOpen(false);
}

/** What the overlay lists: the dock's keys, or the view of `tab` (same mapping as StatusLine). */
export function overlayScope(area: "groups" | "dock", tab: Tab | null): HintView | "dock" {
  if (area === "dock") return "dock";
  if (!tab) return "none";
  if (tab.view.kind === "project") return tab.view.mode;
  return tab.view.kind;
}

// The row menu's state (usability plan Task 5): each view registers what its rows are; a right
// click, the "⋯" button or the menu key opens the one menu host (ui/RowMenu.tsx) at a point. Opening
// moves the cursor to the row first, as a click does, so every item acts on the row it was opened
// on (Review Focus 1); a row outside the selection clears it (Call 2).
import { createSignal, untrack } from "solid-js";
import { menuTarget, type MenuContext, type MenuTarget, type RowFacts } from "../lib/rowMenu";
import { selected, setAnchor, setCursor, setSelected } from "./selectionStore";

export interface RowMenuSource {
  /** The row's facts; null when the tab has no such row (any more). */
  facts(rowId: string): RowFacts | null;
  context(rowId: string, t: MenuTarget): MenuContext;
}

export interface RowMenuOpen {
  tabId: string;
  rowId: string;
  x: number;
  y: number;
}

export type RowMenuState = RowMenuOpen & { target: MenuTarget };

const [sources, setSources] = createSignal<ReadonlyMap<string, RowMenuSource>>(new Map());
const [state, setState] = createSignal<RowMenuState | null>(null);
let focusBefore: Element | null = null;

/** Register a tab's rows (call in a view); returns the unregister function. */
export function registerRowMenu(tabId: string, src: RowMenuSource): () => void {
  setSources((m) => new Map(m).set(tabId, src));
  return () => {
    setSources((m) => {
      if (m.get(tabId) !== src) return m;
      const next = new Map(m);
      next.delete(tabId);
      return next;
    });
  };
}

export function rowMenuSource(tabId: string): RowMenuSource | null {
  return sources().get(tabId) ?? null;
}

export function openRowMenu(o: RowMenuOpen): void {
  const src = untrack(() => sources().get(o.tabId));
  if (!src || untrack(() => src.facts(o.rowId)) === null) return;
  const target = menuTarget(untrack(() => selected(o.tabId)), o.rowId);
  if (target.mode === "row" && target.clear) setSelected(o.tabId, new Set());
  setCursor(o.tabId, o.rowId);
  setAnchor(o.tabId, o.rowId);
  if (state() === null) focusBefore = typeof document === "undefined" ? null : document.activeElement;
  setState({ ...o, target });
}

/** The open menu, or null. A menu whose row (or tab) is gone reads as closed and stays closed. */
export function rowMenuState(): RowMenuState | null {
  const s = state();
  if (s === null) return null;
  const src = sources().get(s.tabId);
  if (!src || src.facts(s.rowId) === null) {
    setState(null);
    return null;
  }
  return s;
}

export function closeRowMenu(): void {
  setState(null);
}

/** What had the focus when the menu opened (the host gives it back on close). */
export function focusBeforeMenu(): Element | null {
  return focusBefore;
}

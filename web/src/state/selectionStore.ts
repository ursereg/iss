// Per-tab cursor and selection (not persisted). A cursor is an issue address, or
// `"line:" + JSON.stringify(LineRef)` for a TODO row that isn't an issue (see cursorRef).
import { createSignal, type Signal } from "solid-js";
import type { LineRef } from "../lib/todo";

interface TabSelection {
  cursor: Signal<string | null>;
  selected: Signal<ReadonlySet<string>>;
  anchor: Signal<string | null>;
}

const byTab = new Map<string, TabSelection>();

function get(tabId: string): TabSelection {
  let s = byTab.get(tabId);
  if (!s) {
    s = {
      cursor: createSignal<string | null>(null),
      selected: createSignal<ReadonlySet<string>>(new Set()),
      anchor: createSignal<string | null>(null),
    };
    byTab.set(tabId, s);
  }
  return s;
}

/** The cursor id of a TODO line: its address when it is an issue line, else the line ref. */
export function cursorRef(ref: LineRef): string {
  return "address" in ref ? ref.address : "line:" + JSON.stringify(ref);
}

export const cursor = (tabId: string): string | null => get(tabId).cursor[0]();
export const setCursor = (tabId: string, c: string | null): void => void get(tabId).cursor[1](c);
export const selected = (tabId: string): ReadonlySet<string> => get(tabId).selected[0]();
export const setSelected = (tabId: string, set: ReadonlySet<string>): void => void get(tabId).selected[1](set);
export const anchor = (tabId: string): string | null => get(tabId).anchor[0]();
export const setAnchor = (tabId: string, a: string | null): void => void get(tabId).anchor[1](a);

/** Forget a closed tab's selection. */
export function dropTab(tabId: string): void {
  byTab.delete(tabId);
}

// The List's optional columns (checklists spec, Decision 12): the checklist column, off by default,
// remembered in its own localStorage key (`"1"` when shown, absent when hidden).
import { createSignal } from "solid-js";

const KEY = "iss.list.checklist.v1";

function load(): boolean {
  try {
    return typeof window !== "undefined" && window.localStorage.getItem(KEY) === "1";
  } catch {
    return false; // localStorage can throw when blocked
  }
}

const [shown, setShown] = createSignal(load());

export const showChecklistColumn = (): boolean => shown();

export function setShowChecklistColumn(v: boolean): void {
  setShown(v);
  try {
    if (typeof window === "undefined") return;
    if (v) window.localStorage.setItem(KEY, "1");
    else window.localStorage.removeItem(KEY);
  } catch {
    // not remembered; the signal still holds it for this page
  }
}

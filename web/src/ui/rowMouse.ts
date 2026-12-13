// Mouse on a row (usability spec "Row menu" and Call 1): the right-click and double-click of the
// Board's cards, the List's rows and the TODO's lines, decided here for all three. A text field or
// open picker inside the row keeps its right-click (the browser's menu: copy, paste); any field or
// control keeps its double-click (a field selects a word).
import { isTextTarget } from "../lib/keys";

const PICKERS = "[role=listbox], [role=dialog], [role=menu]";
const CONTROLS = `input, textarea, select, button, a, [contenteditable]:not([contenteditable=false]), ${PICKERS}`;

/** The target is (inside) a text field, control or picker of the row: it keeps its double-click. */
function inRowControl(target: EventTarget | null): boolean {
  const t = target instanceof Element ? target : null;
  if (!t) return false;
  return isTextTarget(t) || t.closest(CONTROLS) !== null;
}

/** The target keeps the browser's context menu: a text field (copy, paste) or an open picker. A
 * button or link of the row does not: right-clicking a cell's button opens the row menu. */
export function keepsContextMenu(target: EventTarget | null): boolean {
  const t = target instanceof Element ? target : null;
  if (!t) return false;
  return isTextTarget(t) || t.closest(PICKERS) !== null;
}

/** Longer than any system's double-click interval: a title edit started this recently was started
 * by a click of the double-click that is now arriving. */
const DOUBLE_CLICK_MS = 800;

/** Whether a row's double-click opens the issue. Outside any field it does. Inside one it does
 * only for Call 1: the title field a click of this very double-click opened (at `titleEditAt`, the
 * starting click's timeStamp) is dropped and the issue opens; a field the user was already typing
 * in keeps the double-click (word selection). */
export function dblClickOpens(e: MouseEvent, titleEditAt: number): boolean {
  if (!inRowControl(e.target)) return true;
  const t = e.target as Element;
  return t.matches("input.issue-title, input.todo-title") && e.timeStamp - titleEditAt < DOUBLE_CLICK_MS;
}

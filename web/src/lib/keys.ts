// Key -> command resolution and per-view key hints (design 2.8, plan Decisions 10 and 11;
// stage 4 Decision 21 for the Shift+letter keys). Both come from the action table (lib/actions.ts).
// Pure: the shell's keyboard dispatcher turns a KeyboardEvent into a KeyInput and runs the
// focused tab's handler for the command.

import { bindings, hintsFor, type Command, type HintView } from "./actions";

export type { Command, HintView } from "./actions";

export interface KeyInput {
  key: string;
  ctrl: boolean;
  alt: boolean;
  shift: boolean;
  meta: boolean;
  inText: boolean;
  composing: boolean;
}

// Keys without Ctrl/Alt, from the action table (lib/actions.ts). Printable characters already
// carry Shift in `key` ("T", "A", "#"), so Shift is ignored for them; named keys (Enter, arrows,
// Delete) need Shift up, except the few bound with Shift (Shift+F10).
const { plain: PLAIN, ctrl: CTRL, alt: ALT, shiftNamed: SHIFT_NAMED } = bindings();

// Commands a text field keeps for itself: Ctrl+Z there is the field's own undo, Ctrl+Enter its
// own submit (comment box, new issue dialog).
const TEXT_NATIVE: ReadonlySet<Command> = new Set<Command>(["undo", "openAside"]);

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
  if (e.key.length > 1 && e.shift) return SHIFT_NAMED[e.key] ?? null;
  return PLAIN[e.key] ?? null;
}

export function hints(v: HintView): [key: string, label: string][] {
  return hintsFor(v);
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

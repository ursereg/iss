// One keydown listener for the whole app (design 2.8): key -> command -> focused tab's handler.
import { notify } from "../data/notices";
import { focusGroup, focusedTab, setDock, splitAside } from "../lib/layout";
import { isTextTarget, resolveKey, type Command } from "../lib/keys";
import { registerGlobal, runCommand } from "../state/commands";
import { showDock } from "../state/dockFocus";
import { layoutStore } from "../state/layoutStore";
import { closeKeys, keysOpen, toggleKeys } from "../state/overlay";
import { filterId } from "../views/FilterBox";

function focusInput(id: string): boolean {
  const el = document.getElementById(id);
  if (!(el instanceof HTMLInputElement)) return false;
  el.focus();
  el.select();
  return true;
}

function focusFilter(): void {
  const t = focusedTab(layoutStore.layout());
  if (!t || !focusInput(filterId(t.id))) notify("this view has no filter");
}

const focusFind = () => void focusInput("search");

// Enter and Space on a button or link keep their browser meaning.
function isActivatable(el: Element | null): boolean {
  if (!el) return false;
  const tag = el.tagName.toUpperCase();
  return tag === "BUTTON" || tag === "A" || tag === "SUMMARY" || el.getAttribute("role") === "button";
}

function onKeyDown(e: KeyboardEvent): void {
  if (e.defaultPrevented) return;
  const active = document.activeElement;
  const inText = isTextTarget(active);
  const cmd = resolveKey({
    key: e.key,
    ctrl: e.ctrlKey,
    alt: e.altKey,
    shift: e.shiftKey,
    meta: e.metaKey,
    inText,
    composing: e.isComposing,
  });
  if (!cmd) return;
  if (cmd === "open" && isActivatable(active)) return;
  // Escape in a text field leaves the field, before any view sees it.
  if (cmd === "escape" && inText) {
    (active as HTMLElement).blur();
    e.preventDefault();
    return;
  }
  // Escape closes the keys overlay first.
  if (cmd === "escape" && keysOpen()) {
    closeKeys();
    e.preventDefault();
    return;
  }
  if (runCommand(cmd)) e.preventDefault();
}

const GLOBALS: Partial<Record<Command, () => void>> = {
  filter: focusFilter,
  goto: focusFind,
  search: focusFind,
  splitAside: () => {
    const t = focusedTab(layoutStore.layout());
    if (t) layoutStore.update((l) => splitAside(l, t.id));
  },
  focus1: () => layoutStore.update((l) => focusGroup(l, 0)),
  focus2: () => layoutStore.update((l) => focusGroup(l, 1)),
  focus3: () => layoutStore.update((l) => focusGroup(l, 2)),
  toggleDock: () => layoutStore.update((l) => setDock(l, { open: !l.dock.open })),
  dockPreview: () => showDock("preview"),
  dockLog: () => showDock("log"),
  dockSync: () => showDock("sync"),
  dockConflicts: () => showDock("conflicts"),
  dockLabels: () => showDock("labels"),
  keysHelp: toggleKeys,
  escape: () => {
    const el = document.activeElement;
    if (el instanceof HTMLElement && el !== document.body) el.blur();
  },
};

/** Installs the listener and the global handlers; returns the uninstall function. */
export function installKeyboard(): () => void {
  const off = Object.entries(GLOBALS).map(([cmd, fn]) => registerGlobal(cmd as Command, fn));
  window.addEventListener("keydown", onKeyDown);
  return () => {
    window.removeEventListener("keydown", onKeyDown);
    off.forEach((f) => f());
  };
}

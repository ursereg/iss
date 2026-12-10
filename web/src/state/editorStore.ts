// Editor state per tab (stage 4 Decision 3): inactive tabs unmount, so drafts and an open
// both-versions choice live here, keyed by the tab id, which also survives `renamed` (the tab's
// address changes, its id doesn't). One signal per tab; pruned when the tab is gone.
import { createSignal, type Signal } from "solid-js";
import type { EditorState } from "../lib/editorDraft";

const editors = new Map<string, Signal<EditorState | undefined>>();

function signalOf(tabId: string): Signal<EditorState | undefined> {
  let s = editors.get(tabId);
  if (!s) {
    s = createSignal<EditorState | undefined>(undefined, { equals: false });
    editors.set(tabId, s);
  }
  return s;
}

export function getEditor(tabId: string): EditorState | undefined {
  return signalOf(tabId)[0]();
}

export function setEditor(tabId: string, s: EditorState): void {
  signalOf(tabId)[1](() => s);
}

export function pruneEditors(liveTabIds: ReadonlySet<string>): void {
  for (const id of [...editors.keys()]) if (!liveTabIds.has(id)) editors.delete(id);
}

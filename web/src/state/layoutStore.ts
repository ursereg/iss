// The panel model in a Solid signal, remembered in localStorage (design 2.4).
import { createSignal, type Accessor } from "solid-js";
import type { ConfigView } from "../api/types";
import { LAYOUT_KEY, closeTab, defaultLayout, normalize, type Layout } from "../lib/layout";
import { scopeExists } from "../lib/views";

type Storage2 = Pick<Storage, "getItem" | "setItem">;

export interface LayoutStore {
  layout: Accessor<Layout>;
  update(fn: (l: Layout) => Layout): void;
  /** Closes project tabs whose scope is gone from the config (run on each config load). */
  pruneScopes(config: ConfigView): void;
}

const SAVE_DELAY_MS = 200;

export function createLayoutStore(storage: Storage2, firstWorkspace: () => string | null): LayoutStore {
  let raw: unknown = null;
  // True while the layout is the untouched first-start default: the config may arrive after it
  // was built, and the first workspace's board belongs in it (design 2.4 "first start").
  let fresh = false;
  try {
    const text = storage.getItem(LAYOUT_KEY);
    if (text === null) fresh = true;
    else raw = JSON.parse(text);
  } catch {
    raw = null;
  }
  const [layout, setLayout] = createSignal<Layout>(normalize(raw, firstWorkspace()));

  let timer: ReturnType<typeof setTimeout> | null = null;
  const save = () => {
    if (timer !== null) clearTimeout(timer);
    timer = setTimeout(() => {
      timer = null;
      try {
        storage.setItem(LAYOUT_KEY, JSON.stringify(layout()));
      } catch {
        // Storage full or blocked: the layout just isn't remembered.
      }
    }, SAVE_DELAY_MS);
  };

  const set = (next: Layout) => {
    if (next === layout()) return;
    setLayout(next);
    save();
  };

  return {
    layout,
    update(fn) {
      set(fn(layout()));
    },
    pruneScopes(config) {
      if (config.error) return; // a broken config lists nothing; don't close tabs for it
      let l = layout();
      if (fresh) {
        fresh = false;
        const ws = config.workspaces[0]?.name ?? null;
        if (ws !== null && JSON.stringify(l) === JSON.stringify(defaultLayout(null))) l = defaultLayout(ws);
      }
      for (const t of Object.values(l.tabs)) {
        if (t.view.kind === "project" && !scopeExists(t.view.scope, config)) l = closeTab(l, t.id);
      }
      if (Object.keys(l.tabs).length === 0) l = defaultLayout(config.workspaces[0]?.name ?? null);
      set(l);
    },
  };
}

function memoryStorage(): Storage2 {
  const m = new Map<string, string>();
  return { getItem: (k) => m.get(k) ?? null, setItem: (k, v) => void m.set(k, v) };
}

function browserStorage(): Storage2 {
  try {
    if (typeof window !== "undefined" && window.localStorage) return window.localStorage;
  } catch {
    // localStorage can throw when blocked
  }
  return memoryStorage();
}

// The first workspace isn't known before the config loads; pruneScopes completes the first-start
// layout when it arrives.
export const layoutStore: LayoutStore = createLayoutStore(browserStorage(), () => null);

// The panel model in a Solid signal, remembered in localStorage (design 2.4).
import { createSignal, type Accessor } from "solid-js";
import type { ConfigView } from "../api/types";
import { LAYOUT_KEY, defaultLayout, normalize, setDock, type Layout } from "../lib/layout";

type Storage2 = Pick<Storage, "getItem" | "setItem">;

export interface LayoutStore {
  layout: Accessor<Layout>;
  update(fn: (l: Layout) => Layout): void;
  /** Run on each config load: completes the first-start layout. Project tabs whose scope the config
   * lacks stay open (the gap may be transient, e.g. a file mid-save); the view says so and the user
   * closes the tab. */
  applyConfig(config: ConfigView): void;
}

const SAVE_DELAY_MS = 200;

/** `dockHeight`: the dock's height on a fresh layout (default: lib/layout.ts's). */
export function createLayoutStore(
  storage: Storage2,
  firstWorkspace: () => string | null,
  dockHeight?: () => number,
): LayoutStore {
  const startLayout = (ws: string | null): Layout => {
    const l = defaultLayout(ws);
    return dockHeight ? setDock(l, { height: dockHeight() }) : l;
  };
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
  const [layout, setLayout] = createSignal<Layout>(fresh ? startLayout(firstWorkspace()) : normalize(raw, firstWorkspace()));
  const untouched = JSON.stringify(startLayout(null));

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
    applyConfig(config) {
      if (config.error || !fresh) return; // a broken config lists nothing
      fresh = false;
      const ws = config.workspaces[0]?.name ?? null;
      if (ws !== null && JSON.stringify(layout()) === untouched) set(startLayout(ws));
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

// The first workspace isn't known before the config loads; applyConfig completes the first-start
// layout when it arrives.
export const layoutStore: LayoutStore = createLayoutStore(
  browserStorage(),
  () => null,
  // About a fifth of the window.
  typeof window === "undefined" ? undefined : () => window.innerHeight / 5,
);

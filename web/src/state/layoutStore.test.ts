import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ConfigView } from "../api/types";
import { LAYOUT_KEY, defaultLayout, openView, type Layout } from "../lib/layout";
import { createLayoutStore } from "./layoutStore";

function memoryStorage(init: Record<string, string> = {}) {
  const data = new Map(Object.entries(init));
  return {
    data,
    getItem: vi.fn((k: string) => data.get(k) ?? null),
    setItem: vi.fn((k: string, v: string) => void data.set(k, v)),
  };
}

function config(names: string[]): ConfigView {
  return {
    error: null,
    ignore_synced: false,
    marks: {},
    remotes: [],
    workspaces: names.map((name) => ({
      name,
      closed_days: 14,
      columns: [],
      default_column: "backlog",
      priorities: {},
      projects: [],
    })),
  };
}

describe("layoutStore", () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  it("loads default when storage empty", () => {
    const s = createLayoutStore(memoryStorage(), () => "work");
    expect(s.layout()).toEqual(defaultLayout("work"));
  });

  it("persists after update", () => {
    const storage = memoryStorage();
    const s = createLayoutStore(storage, () => "work");
    s.update((l) => openView(l, { kind: "issue", address: "api/12" }));
    vi.advanceTimersByTime(199);
    expect(storage.setItem).not.toHaveBeenCalled();
    vi.advanceTimersByTime(1);
    expect(storage.setItem).toHaveBeenCalledTimes(1);
    const [key, value] = storage.setItem.mock.calls[0];
    expect(key).toBe(LAYOUT_KEY);
    const saved = JSON.parse(value) as Layout;
    expect(Object.values(saved.tabs).map((t) => t.view)).toContainEqual({ kind: "issue", address: "api/12" });
  });

  it("loads a stored layout through normalize", () => {
    const stored = defaultLayout("work");
    // An old or broken part: a fourth size that doesn't belong, an unknown dock tab.
    const raw = { ...stored, sizes: [0.2, 0.3, 0.5], dock: { open: false, height: 5, tab: "nope" } };
    const s = createLayoutStore(memoryStorage({ [LAYOUT_KEY]: JSON.stringify(raw) }), () => "work");
    expect(s.layout().tabs).toEqual(stored.tabs);
    expect(s.layout().sizes).toEqual([0.5, 0.5]);
    expect(s.layout().dock).toEqual({ open: false, height: 80, tab: "preview" });
  });

  it("falls back to default on corrupt storage", () => {
    const s = createLayoutStore(memoryStorage({ [LAYOUT_KEY]: "{not json" }), () => null);
    expect(s.layout()).toEqual(defaultLayout(null));
  });

  it("prunes project tabs whose scope vanished", () => {
    let l = defaultLayout("work");
    l = openView(l, { kind: "project", scope: { kind: "workspace", ws: "old" }, mode: "list", closed: "recent" });
    const storage = memoryStorage({ [LAYOUT_KEY]: JSON.stringify(l) });
    const s = createLayoutStore(storage, () => "work");
    expect(Object.keys(s.layout().tabs)).toHaveLength(3);
    s.pruneScopes(config(["work"]));
    const views = Object.values(s.layout().tabs).map((t) => t.view);
    expect(views).toHaveLength(2);
    expect(views.some((v) => v.kind === "project" && v.scope.kind === "workspace" && v.scope.ws === "old")).toBe(false);
    vi.advanceTimersByTime(200);
    expect(storage.setItem).toHaveBeenCalledTimes(1);
  });

  it("does not prune while the config has an error", () => {
    const s = createLayoutStore(memoryStorage({ [LAYOUT_KEY]: JSON.stringify(defaultLayout("work")) }), () => null);
    s.pruneScopes({ ...config([]), error: "bad toml" });
    expect(Object.keys(s.layout().tabs)).toHaveLength(2);
  });

  it("first start before the config arrives gains the first workspace's board", () => {
    const s = createLayoutStore(memoryStorage(), () => null);
    expect(s.layout()).toEqual(defaultLayout(null));
    s.pruneScopes(config(["home", "work"]));
    expect(s.layout()).toEqual(defaultLayout("home"));
  });
});

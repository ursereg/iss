// The panel model (design 2.4): tab groups side by side, at most three, and the bottom dock.
// Every function is pure and returns a new object (or the same one when nothing changes).
import { scopeFromString, scopeToString, viewKey, type Scope, type View } from "./views";

export type DockTab = "preview" | "log" | "sync" | "conflicts" | "labels";

export interface Tab {
  id: string;
  view: View;
  filter: string;
  sort: { id: string; desc: boolean } | null;
}

export interface Group {
  id: string;
  tabs: string[];
  active: string | null;
}

export interface Layout {
  v: 1;
  tabs: Record<string, Tab>;
  groups: Group[];
  sizes: number[];
  focus: number;
  dock: { open: boolean; height: number; tab: DockTab };
}

export const LAYOUT_KEY = "iss.layout.v1";
export const MAX_GROUPS = 3;
export const MIN_SIZE = 0.15;

const DOCK_TABS: readonly DockTab[] = ["preview", "log", "sync", "conflicts", "labels"];
const DOCK_MIN = 80;
const DOCK_MAX = 800;
const DOCK_DEFAULT = { open: true, height: 220, tab: "preview" as DockTab };

// ---- ids -------------------------------------------------------------------

function nextId(prefix: string, taken: Iterable<string>): string {
  let max = 0;
  const re = new RegExp(`^${prefix}(\\d+)$`);
  for (const id of taken) {
    const m = re.exec(id);
    if (m) max = Math.max(max, Number(m[1]));
  }
  return `${prefix}${max + 1}`;
}

const nextTabId = (l: Layout) => nextId("t", Object.keys(l.tabs));
const nextGroupId = (groups: Group[]) => nextId("g", groups.map((g) => g.id));

function groupOf(l: Layout, id: string): number {
  return l.groups.findIndex((g) => g.tabs.includes(id));
}

const clamp = (x: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, x));

// ---- sizes -----------------------------------------------------------------

/** Each size ≥ MIN_SIZE, sum 1; bad input (wrong length, non-positive sum) gives equal sizes. */
function fitSizes(sizes: number[], n: number): number[] {
  if (n <= 0) return [];
  const equal = Array.from({ length: n }, () => 1 / n);
  if (sizes.length !== n || sizes.some((s) => !Number.isFinite(s) || s < 0)) return equal;
  const sum = sizes.reduce((a, b) => a + b, 0);
  if (sum <= 0) return equal;
  let out = sizes.map((s) => s / sum);
  const min = Math.min(MIN_SIZE, 1 / n);
  // Pin the ones below the minimum, spread the rest proportionally; repeat until stable.
  const pinned = new Set<number>();
  for (let round = 0; round < n; round++) {
    let changed = false;
    out.forEach((s, i) => {
      if (!pinned.has(i) && s < min - 1e-12) {
        pinned.add(i);
        changed = true;
      }
    });
    if (!changed) break;
    const free = 1 - pinned.size * min;
    const freeSum = out.reduce((a, s, i) => (pinned.has(i) ? a : a + s), 0);
    out = out.map((s, i) => (pinned.has(i) ? min : freeSum > 0 ? (s / freeSum) * free : free / (n - pinned.size)));
  }
  return out;
}

// ---- group surgery (internal) ----------------------------------------------

/** Removes the group at `i` (unless it is the last one), giving its size to a neighbour. */
function dropGroup(l: Layout, i: number): Layout {
  if (l.groups.length <= 1) return l;
  const heir = i > 0 ? i - 1 : 1;
  const sizes = l.sizes.slice();
  sizes[heir] += sizes[i];
  sizes.splice(i, 1);
  const groups = l.groups.filter((_, k) => k !== i);
  let focus = l.focus;
  if (focus === i) focus = heir > i ? heir - 1 : heir;
  else if (focus > i) focus--;
  return { ...l, groups, sizes: fitSizes(sizes, groups.length), focus };
}

/** Takes tab `id` out of its group; the group's active tab moves to a neighbour; an emptied group is dropped. */
function detach(l: Layout, id: string): Layout {
  const gi = groupOf(l, id);
  if (gi < 0) return l;
  const g = l.groups[gi];
  const at = g.tabs.indexOf(id);
  const tabs = g.tabs.filter((t) => t !== id);
  const active = g.active === id ? (tabs[Math.min(at, tabs.length - 1)] ?? null) : g.active;
  const groups = l.groups.slice();
  groups[gi] = { ...g, tabs, active };
  const out = { ...l, groups };
  return tabs.length === 0 ? dropGroup(out, gi) : out;
}

/** Puts tab `id` into group `gi` at `index` (clamped), active, and focuses that group. */
function attach(l: Layout, id: string, gi: number, index: number): Layout {
  const g = l.groups[gi];
  const tabs = g.tabs.slice();
  tabs.splice(clamp(index, 0, tabs.length), 0, id);
  const groups = l.groups.slice();
  groups[gi] = { ...g, tabs, active: id };
  return { ...l, groups, focus: gi };
}

// ---- public transitions ----------------------------------------------------

export function defaultLayout(firstWorkspace: string | null): Layout {
  const tabs: Record<string, Tab> = { t1: { id: "t1", view: { kind: "todo" }, filter: "", sort: null } };
  const groups: Group[] = [{ id: "g1", tabs: ["t1"], active: "t1" }];
  let sizes = [1];
  if (firstWorkspace !== null) {
    tabs.t2 = {
      id: "t2",
      view: { kind: "project", scope: { kind: "workspace", ws: firstWorkspace }, mode: "board", closed: "recent" },
      filter: "",
      sort: null,
    };
    groups.push({ id: "g2", tabs: ["t2"], active: "t2" });
    sizes = [0.45, 0.55];
  }
  return { v: 1, tabs, groups, sizes, focus: 0, dock: { ...DOCK_DEFAULT } };
}

export function activateTab(l: Layout, id: string): Layout {
  const gi = groupOf(l, id);
  if (gi < 0) return l;
  const groups = l.groups.slice();
  groups[gi] = { ...groups[gi], active: id };
  return { ...l, groups, focus: gi };
}

/** Focuses the tab already showing `view` (Decision 15), or opens a new one after the active tab of the group. */
export function openView(l: Layout, view: View, opts?: { group?: number }): Layout {
  const key = viewKey(view);
  const existing = Object.values(l.tabs).find((t) => viewKey(t.view) === key);
  if (existing && groupOf(l, existing.id) >= 0) return activateTab(l, existing.id);
  const gi = clamp(opts?.group ?? l.focus, 0, l.groups.length - 1);
  const id = nextTabId(l);
  const g = l.groups[gi];
  const at = g.active === null ? g.tabs.length : g.tabs.indexOf(g.active) + 1;
  const withTab = { ...l, tabs: { ...l.tabs, [id]: { id, view, filter: "", sort: null } } };
  return attach(withTab, id, gi, at);
}

export function closeTab(l: Layout, id: string): Layout {
  if (!(id in l.tabs)) return l;
  const out = detach(l, id);
  const tabs = { ...out.tabs };
  delete tabs[id];
  return { ...out, tabs };
}

/** Shows another view in the same tab (Board/List switch). If that view is open elsewhere, focuses it instead. */
export function replaceView(l: Layout, id: string, view: View): Layout {
  const tab = l.tabs[id];
  if (!tab) return l;
  const key = viewKey(view);
  const other = Object.values(l.tabs).find((t) => t.id !== id && viewKey(t.view) === key);
  if (other) return activateTab(l, other.id);
  return { ...l, tabs: { ...l.tabs, [id]: { ...tab, view } } };
}

export function setFilter(l: Layout, id: string, text: string): Layout {
  const tab = l.tabs[id];
  if (!tab || tab.filter === text) return l;
  return { ...l, tabs: { ...l.tabs, [id]: { ...tab, filter: text } } };
}

export function setSort(l: Layout, id: string, sort: Tab["sort"]): Layout {
  const tab = l.tabs[id];
  if (!tab) return l;
  return { ...l, tabs: { ...l.tabs, [id]: { ...tab, sort } } };
}

/** Moves a tab to group `toGroup` at `index` (an index into that group's tabs without the moved tab). */
export function moveTab(l: Layout, id: string, toGroup: number, index: number): Layout {
  const from = groupOf(l, id);
  if (from < 0 || toGroup < 0 || toGroup >= l.groups.length) return l;
  const targetId = l.groups[toGroup].id;
  const detached = detach(l, id);
  const gi = detached.groups.findIndex((g) => g.id === targetId);
  if (gi < 0) return l;
  return attach(detached, id, gi, index);
}

/** Splits tab `id` off into a new group beside `group`; refused at MAX_GROUPS. */
export function splitTo(l: Layout, id: string, group: number, side: "left" | "right"): Layout {
  const from = groupOf(l, id);
  if (from < 0 || group < 0 || group >= l.groups.length || l.groups.length >= MAX_GROUPS) return l;
  if (from === group && l.groups[from].tabs.length === 1) return l; // splitting a lone tab off itself
  const at = side === "left" ? group : group + 1;
  const newGroup: Group = { id: nextGroupId(l.groups), tabs: [], active: null };
  const groups = l.groups.slice();
  groups.splice(at, 0, newGroup);
  const sizes = l.sizes.slice();
  const half = sizes[group] / 2;
  sizes[group] = half;
  sizes.splice(at, 0, half);
  const focus = l.focus >= at ? l.focus + 1 : l.focus;
  let out: Layout = { ...l, groups, sizes: fitSizes(sizes, groups.length), focus };
  out = detach(out, id);
  const gi = out.groups.findIndex((g) => g.id === newGroup.id);
  out = attach(out, id, gi, 0);
  return out;
}

/** `Ctrl+\`: split the tab off to the right; at MAX_GROUPS (or when it is alone) move it to the next group, wrapping. */
export function splitAside(l: Layout, id: string): Layout {
  const gi = groupOf(l, id);
  if (gi < 0) return l;
  const alone = l.groups[gi].tabs.length === 1;
  if (l.groups.length < MAX_GROUPS && !alone) return splitTo(l, id, gi, "right");
  if (l.groups.length === 1) return l;
  const to = (gi + 1) % l.groups.length;
  return moveTab(l, id, to, l.groups[to].tabs.length);
}

/** Open beside (usability Decision 7): a view already open in a group other than the focused
 * one is activated and focused there; otherwise it opens in the focused group and is split aside. */
export function openAside(l: Layout, view: View): Layout {
  const key = viewKey(view);
  const existing = Object.values(l.tabs).find((t) => viewKey(t.view) === key);
  if (existing) {
    const gi = groupOf(l, existing.id);
    if (gi >= 0 && gi !== l.focus) return activateTab(l, existing.id);
  }
  const opened = openView(l, view);
  const id = focusedTab(opened)?.id;
  return id === undefined ? opened : splitAside(opened, id);
}

export function focusGroup(l: Layout, n: number): Layout {
  if (!Number.isInteger(n) || n < 0 || n >= l.groups.length || n === l.focus) return l;
  return { ...l, focus: n };
}

export function setSizes(l: Layout, sizes: number[]): Layout {
  if (sizes.length !== l.groups.length) return l;
  return { ...l, sizes: fitSizes(sizes, l.groups.length) };
}

export function setDock(l: Layout, patch: Partial<Layout["dock"]>): Layout {
  const dock = { ...l.dock, ...patch };
  dock.height = Math.round(clamp(Number.isFinite(dock.height) ? dock.height : DOCK_DEFAULT.height, DOCK_MIN, DOCK_MAX));
  return { ...l, dock };
}

/** Issue tabs follow a `renamed` event (old address → new address). */
export function renameAddresses(l: Layout, map: Record<string, string>): Layout {
  let tabs: Record<string, Tab> | null = null;
  for (const t of Object.values(l.tabs)) {
    if (t.view.kind === "issue" && Object.hasOwn(map, t.view.address)) {
      tabs ??= { ...l.tabs };
      tabs[t.id] = { ...t, view: { kind: "issue", address: map[t.view.address] } };
    }
  }
  return tabs ? { ...l, tabs } : l;
}

export function focusedTab(l: Layout): Tab | null {
  const g = l.groups[l.focus];
  return g?.active ? (l.tabs[g.active] ?? null) : null;
}

// ---- normalize -------------------------------------------------------------

const isObj = (x: unknown): x is Record<string, unknown> => typeof x === "object" && x !== null && !Array.isArray(x);
const isStr = (x: unknown): x is string => typeof x === "string" && x !== "";

function readScope(x: unknown): Scope | null {
  if (!isObj(x)) return null;
  if (x.kind === "all") return { kind: "all" };
  if (x.kind === "workspace" && isStr(x.ws)) return { kind: "workspace", ws: x.ws };
  if (x.kind === "project" && isStr(x.ws) && isStr(x.project)) return { kind: "project", ws: x.ws, project: x.project };
  if (x.kind === "repo" && isStr(x.key)) return { kind: "repo", key: x.key };
  return null;
}

function readView(x: unknown): View | null {
  if (!isObj(x)) return null;
  if (x.kind === "todo") return { kind: "todo" };
  if (x.kind === "config") return { kind: "config" };
  if (x.kind === "issue") return isStr(x.address) ? { kind: "issue", address: x.address } : null;
  if (x.kind === "project") {
    const scope = readScope(x.scope);
    // Round-trip through the URL form so a scope the URL can't carry is refused too.
    if (!scope || !scopeFromString(scopeToString(scope))) return null;
    return { kind: "project", scope, mode: x.mode === "list" ? "list" : "board", closed: x.closed === "all" ? "all" : "recent" };
  }
  return null;
}

function readTab(id: string, x: unknown): Tab | null {
  if (!isObj(x)) return null;
  const view = readView(x.view);
  if (!view) return null;
  const s = x.sort;
  const sort = isObj(s) && isStr(s.id) ? { id: s.id, desc: s.desc === true } : null;
  return { id, view, filter: typeof x.filter === "string" ? x.filter : "", sort };
}

/** A remembered layout made valid, keeping what is valid; garbage gives the default layout. */
export function normalize(raw: unknown, firstWorkspace: string | null): Layout {
  if (!isObj(raw) || raw.v !== 1 || !isObj(raw.tabs) || !Array.isArray(raw.groups)) return defaultLayout(firstWorkspace);

  const candidates: Record<string, Tab> = {};
  for (const [id, t] of Object.entries(raw.tabs)) {
    const tab = readTab(id, t);
    if (tab) candidates[id] = tab;
  }

  const used = new Set<string>();
  const usedViews = new Set<string>();
  const groups: Group[] = [];
  const groupIds = new Set<string>();
  for (const rg of raw.groups) {
    if (!isObj(rg) || !Array.isArray(rg.tabs)) continue;
    const tabs: string[] = [];
    for (const id of rg.tabs) {
      if (typeof id !== "string" || !(id in candidates) || used.has(id)) continue;
      const key = viewKey(candidates[id].view);
      if (usedViews.has(key)) continue; // one tab per view
      used.add(id);
      usedViews.add(key);
      tabs.push(id);
    }
    const target = groups.length >= MAX_GROUPS ? groups[MAX_GROUPS - 1] : null;
    if (target) {
      target.tabs.push(...tabs);
      continue;
    }
    const gid = isStr(rg.id) && !groupIds.has(rg.id) ? rg.id : nextId("g", groupIds);
    groupIds.add(gid);
    groups.push({ id: gid, tabs, active: typeof rg.active === "string" ? rg.active : null });
  }

  const kept = groups.filter((g) => g.tabs.length > 0);
  if (kept.length === 0) return defaultLayout(firstWorkspace);
  for (const g of kept) if (g.active === null || !g.tabs.includes(g.active)) g.active = g.tabs[0];

  const tabs: Record<string, Tab> = {};
  for (const id of used) tabs[id] = candidates[id];

  // Sizes only survive if they belonged to exactly these groups.
  const rs = raw.sizes;
  const sizesOk =
    kept.length === groups.length &&
    Array.isArray(rs) &&
    rs.length === kept.length &&
    rs.every((s) => typeof s === "number" && Number.isFinite(s) && s > 0) &&
    Math.abs((rs as number[]).reduce((a, b) => a + b, 0) - 1) < 0.01;
  const sizes = sizesOk ? fitSizes(rs as number[], kept.length) : fitSizes([], kept.length);

  const focus = typeof raw.focus === "number" && Number.isFinite(raw.focus) ? clamp(Math.trunc(raw.focus), 0, kept.length - 1) : 0;

  const rd = isObj(raw.dock) ? raw.dock : {};
  const height = typeof rd.height === "number" && Number.isFinite(rd.height) ? rd.height : DOCK_DEFAULT.height;
  const dock = {
    open: typeof rd.open === "boolean" ? rd.open : DOCK_DEFAULT.open,
    height: Math.round(clamp(height, DOCK_MIN, DOCK_MAX)),
    tab: DOCK_TABS.includes(rd.tab as DockTab) ? (rd.tab as DockTab) : DOCK_DEFAULT.tab,
  };

  return { v: 1, tabs, groups: kept, sizes, focus, dock };
}

import { describe, expect, it } from "vitest";
import {
  closeTab,
  defaultLayout,
  focusGroup,
  focusedTab,
  moveTab,
  normalize,
  openAside,
  openView,
  renameAddresses,
  setDock,
  setSizes,
  splitAside,
  splitTo,
  MAX_GROUPS,
  MIN_SIZE,
  type Layout,
} from "./layout";
import { viewKey, type View } from "./views";

const issue = (address: string): View => ({ kind: "issue", address });
const board = (ws: string): View => ({ kind: "project", scope: { kind: "workspace", ws }, mode: "board", closed: "recent" });
const sum = (xs: number[]) => xs.reduce((a, b) => a + b, 0);
const keys = (l: Layout, g: number) => l.groups[g].tabs.map((id) => viewKey(l.tabs[id].view));

function valid(l: Layout) {
  expect(l.groups.length).toBeGreaterThan(0);
  expect(l.groups.length).toBeLessThanOrEqual(MAX_GROUPS);
  expect(l.sizes.length).toBe(l.groups.length);
  expect(sum(l.sizes)).toBeCloseTo(1, 9);
  for (const s of l.sizes) expect(s).toBeGreaterThanOrEqual(MIN_SIZE - 1e-9);
  expect(l.focus).toBeGreaterThanOrEqual(0);
  expect(l.focus).toBeLessThan(l.groups.length);
  const ids = l.groups.flatMap((g) => g.tabs);
  expect(new Set(ids).size).toBe(ids.length);
  expect(ids.sort()).toEqual(Object.keys(l.tabs).sort());
  for (const g of l.groups) if (g.tabs.length) expect(g.tabs).toContain(g.active);
}

describe("layout", () => {
  it("default layout is TODO left board right preview dock", () => {
    const l = defaultLayout("work");
    valid(l);
    expect(keys(l, 0)).toEqual(["todo"]);
    expect(keys(l, 1)).toEqual(["project:ws:work:board:recent"]);
    expect(l.sizes).toEqual([0.45, 0.55]);
    expect(l.focus).toBe(0);
    expect(l.dock).toEqual({ open: true, height: 220, tab: "preview" });
    const none = defaultLayout(null);
    valid(none);
    expect(none.groups.length).toBe(1);
  });

  it("open existing view focuses it", () => {
    const l = defaultLayout("work");
    const out = openView(l, board("work"));
    expect(Object.keys(out.tabs).length).toBe(2);
    expect(out.focus).toBe(1);
    expect(focusedTab(out)?.view).toEqual(board("work"));
  });

  it("open adds after active in focused group", () => {
    let l = defaultLayout("work");
    l = focusGroup(l, 1);
    l = openView(l, issue("work:api#1"));
    l = openView(l, issue("work:api#2"));
    expect(keys(l, 1)).toEqual(["project:ws:work:board:recent", "issue:work:api#1", "issue:work:api#2"]);
    // activate the board, then open: goes right after it
    l = openView(l, board("work"));
    l = openView(l, issue("work:api#3"));
    expect(keys(l, 1)[1]).toBe("issue:work:api#3");
    expect(focusedTab(l)?.view).toEqual(issue("work:api#3"));
    // explicit group
    l = openView(l, issue("x:y#1"), { group: 0 });
    expect(keys(l, 0)).toEqual(["todo", "issue:x:y#1"]);
    expect(l.focus).toBe(0);
    expect(new Set(Object.keys(l.tabs)).size).toBe(6);
    valid(l);
  });

  it("close removes empty group and keeps sizes summing to 1", () => {
    let l = defaultLayout("work");
    l = openView(l, issue("a:b#1"), { group: 1 });
    l = splitAside(l, l.groups[1].active!);
    expect(l.groups.length).toBe(3);
    valid(l);
    const lone = l.groups[0].tabs[0];
    l = closeTab(l, lone);
    expect(l.groups.length).toBe(2);
    valid(l);
    // closing the active tab activates a neighbour
    const g = l.groups[0];
    l = closeTab(l, g.tabs[0]);
    valid(l);
    // the last group stays even when empty
    let one = defaultLayout(null);
    one = closeTab(one, "t1");
    expect(one.groups).toEqual([{ id: "g1", tabs: [], active: null }]);
    expect(one.sizes).toEqual([1]);
    expect(focusedTab(one)).toBeNull();
  });

  it("split aside creates group up to three then moves", () => {
    let l = defaultLayout(null);
    l = openView(l, issue("a:b#1"));
    l = openView(l, issue("a:b#2"));
    l = splitAside(l, l.groups[0].active!);
    expect(l.groups.length).toBe(2);
    expect(keys(l, 1)).toEqual(["issue:a:b#2"]);
    expect(l.focus).toBe(1);
    l = splitAside(l, Object.values(l.tabs).find((t) => viewKey(t.view) === "issue:a:b#1")!.id);
    expect(l.groups.length).toBe(3);
    expect(keys(l, 1)).toEqual(["issue:a:b#1"]);
    valid(l);
    // at three groups: the TODO tab moves to the next group
    const todo = Object.values(l.tabs).find((t) => t.view.kind === "todo")!.id;
    l = openView(l, issue("a:b#3"), { group: 0 });
    l = splitAside(l, todo);
    expect(l.groups.length).toBe(3);
    expect(keys(l, 1)).toEqual(["issue:a:b#1", "todo"]);
    // wrapping from the last group to the first
    const last = l.groups[2].tabs[0];
    l = openView(l, issue("a:b#4"), { group: 2 });
    l = splitAside(l, last);
    expect(keys(l, 0)).toContain("issue:a:b#2");
    valid(l);
  });

  it("split refused at three groups", () => {
    let l = defaultLayout("work");
    l = openView(l, issue("a:b#1"), { group: 0 });
    l = splitTo(l, l.groups[0].active!, 0, "left");
    expect(l.groups.length).toBe(3);
    expect(keys(l, 0)).toEqual(["issue:a:b#1"]);
    valid(l);
    l = openView(l, issue("a:b#2"), { group: 2 });
    const before = l;
    expect(splitTo(l, l.groups[2].active!, 2, "right")).toBe(before);
  });

  it("move tab between groups", () => {
    let l = defaultLayout("work");
    l = openView(l, issue("a:b#1"), { group: 1 });
    const t = l.groups[1].active!;
    l = moveTab(l, t, 0, 0);
    expect(keys(l, 0)).toEqual(["issue:a:b#1", "todo"]);
    expect(keys(l, 1)).toEqual(["project:ws:work:board:recent"]);
    expect(l.focus).toBe(0);
    expect(focusedTab(l)?.id).toBe(t);
    // moving the last tab of a group drops that group
    l = moveTab(l, l.groups[1].tabs[0], 0, 99);
    expect(l.groups.length).toBe(1);
    expect(keys(l, 0)).toEqual(["issue:a:b#1", "todo", "project:ws:work:board:recent"]);
    valid(l);
    // reorder inside a group
    l = moveTab(l, t, 0, 2);
    expect(keys(l, 0)[2]).toBe("issue:a:b#1");
    expect(moveTab(l, t, 5, 0)).toBe(l);
  });

  it("focus group out of range is no-op", () => {
    const l = defaultLayout("work");
    expect(focusGroup(l, 2)).toBe(l);
    expect(focusGroup(l, -1)).toBe(l);
    expect(focusGroup(l, 1).focus).toBe(1);
  });

  it("sizes clamped and normalised", () => {
    const l = defaultLayout("work");
    expect(setSizes(l, [2, 2]).sizes).toEqual([0.5, 0.5]);
    const tiny = setSizes(l, [0.01, 0.99]).sizes;
    expect(tiny[0]).toBeCloseTo(MIN_SIZE, 9);
    expect(tiny[1]).toBeCloseTo(1 - MIN_SIZE, 9);
    expect(setSizes(l, [1])).toBe(l);
    expect(setDock(l, { height: 5 }).dock.height).toBe(80);
    expect(setDock(l, { height: 5000 }).dock.height).toBe(800);
    expect(setDock(l, { tab: "log", open: false }).dock).toEqual({ open: false, height: 220, tab: "log" });
  });

  it("rename addresses retargets issue tabs", () => {
    let l = openView(defaultLayout("work"), issue("work:api#new-1"));
    l = renameAddresses(l, { "work:api#new-1": "work:api#42" });
    expect(Object.values(l.tabs).some((t) => viewKey(t.view) === "issue:work:api#42")).toBe(true);
    expect(Object.values(l.tabs).some((t) => viewKey(t.view) === "issue:work:api#new-1")).toBe(false);
    expect(renameAddresses(l, { "x:y#1": "x:y#2" })).toBe(l);
  });

  it("normalize repairs bad input", () => {
    const tab = (id: string, view: unknown) => ({ id, view, filter: "", sort: null });
    const raw = {
      v: 1,
      tabs: {
        a: tab("a", { kind: "todo" }),
        b: tab("b", board("work")),
        c: tab("c", issue("x:y#1")),
        d: tab("d", issue("x:y#2")),
        e: tab("e", { kind: "weird" }),
        f: tab("f", { kind: "project", scope: { kind: "nope" }, mode: "board", closed: "recent" }),
        orphan: tab("orphan", issue("x:y#3")),
      },
      groups: [
        { id: "g1", tabs: ["a", "e", "ghost"], active: "e" },
        { id: "g2", tabs: ["b", "a"], active: "b" },
        { id: "g3", tabs: ["c", "f"], active: "c" },
        { id: "g4", tabs: ["d"], active: "d" },
      ],
      sizes: [1, 1],
      focus: 7,
      dock: { open: false, height: 5, tab: "bogus" },
    };
    const l = normalize(raw, "work");
    valid(l);
    expect(l.groups.map((g) => g.tabs)).toEqual([["a"], ["b"], ["c", "d"]]);
    expect(l.groups[0].active).toBe("a");
    expect(Object.keys(l.tabs).sort()).toEqual(["a", "b", "c", "d"]);
    expect(l.sizes).toEqual([1 / 3, 1 / 3, 1 / 3]);
    expect(l.focus).toBe(2);
    expect(l.dock).toEqual({ open: false, height: 80, tab: "preview" });

    const two = normalize({ ...raw, groups: raw.groups.slice(0, 2), sizes: [1, 1] }, "work");
    expect(two.sizes).toEqual([0.5, 0.5]);
    const kept = normalize({ ...raw, groups: raw.groups.slice(0, 2), sizes: [0.3, 0.7], focus: 1 }, "work");
    expect(kept.sizes[0]).toBeCloseTo(0.3, 9);
    expect(kept.focus).toBe(1);
    // a valid layout survives unchanged
    const d = defaultLayout("work");
    expect(normalize(JSON.parse(JSON.stringify(d)), "work")).toEqual(d);
  });

  it("config view survives normalize", () => {
    const l = openView(defaultLayout("work"), { kind: "config" });
    const back = normalize(JSON.parse(JSON.stringify(l)), "work");
    expect(back).toEqual(l);
    expect(Object.values(back.tabs).some((t) => viewKey(t.view) === "config")).toBe(true);
  });

  it("normalize falls back to default on garbage", () => {
    for (const raw of ["x", null, { v: 2 }, 3, [], { v: 1, tabs: {}, groups: [] }]) {
      expect(normalize(raw, "work")).toEqual(defaultLayout("work"));
    }
    expect(normalize({ v: 1, tabs: { a: { view: { kind: "weird" } } }, groups: [{ tabs: ["a"] }] }, null)).toEqual(
      defaultLayout(null),
    );
  });
});

describe("openAside", () => {
  it("openAside opens in a new group beside", () => {
    let l = defaultLayout(null);
    l = openAside(l, issue("a:b#1"));
    expect(l.groups.length).toBe(2);
    expect(keys(l, 0)).toEqual(["todo"]);
    expect(keys(l, 1)).toEqual(["issue:a:b#1"]);
    expect(l.focus).toBe(1);
    expect(focusedTab(l)?.view).toEqual(issue("a:b#1"));
    valid(l);
  });

  it("openAside on a tab already open elsewhere just focuses it", () => {
    let l = defaultLayout("work");
    l = openView(l, issue("a:b#1"), { group: 1 });
    l = openView(l, board("work"));
    l = focusGroup(l, 0);
    const before = Object.keys(l.tabs).length;
    l = openAside(l, issue("a:b#1"));
    expect(l.groups.length).toBe(2);
    expect(Object.keys(l.tabs).length).toBe(before);
    expect(l.focus).toBe(1);
    expect(focusedTab(l)?.view).toEqual(issue("a:b#1"));
    expect(keys(l, 1)).toEqual(["project:ws:work:board:recent", "issue:a:b#1"]);
    valid(l);
  });

  it("openAside at three groups moves to the next group", () => {
    let l = defaultLayout("work");
    l = openView(l, issue("a:b#1"), { group: 1 });
    l = splitAside(l, l.groups[1].active!);
    expect(l.groups.length).toBe(3);
    l = focusGroup(l, 0);
    l = openAside(l, issue("a:b#2"));
    expect(l.groups.length).toBe(3);
    expect(keys(l, 0)).toEqual(["todo"]);
    expect(keys(l, 1)).toEqual(["project:ws:work:board:recent", "issue:a:b#2"]);
    expect(l.focus).toBe(1);
    expect(focusedTab(l)?.view).toEqual(issue("a:b#2"));
    valid(l);
  });
});

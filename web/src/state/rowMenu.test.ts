import { createSignal } from "solid-js";
import { afterEach, describe, expect, test } from "vitest";
import type { MenuContext, RowFacts } from "../lib/rowMenu";
import { registerCommands, runCommandIn } from "./commands";
import { closeRowMenu, openRowMenu, registerRowMenu, rowMenuState, type RowMenuSource } from "./rowMenu";
import { anchor, cursor, selected, setAnchor, setCursor, setSelected } from "./selectionStore";

const facts = (address: string): RowFacts => ({ view: "board", kind: "issue", address, closed: false, deletable: false });
const ctx: MenuContext = { choices: [], headings: [], tags: [], hasLocalRepo: false };
const source = (rows: string[]): RowMenuSource => ({
  facts: (id) => (rows.includes(id) ? facts(id) : null),
  context: () => ctx,
});

const offs: (() => void)[] = [];
afterEach(() => {
  closeRowMenu();
  offs.splice(0).forEach((f) => f());
});

describe("row menu state", () => {
  test("openRowMenu moves the cursor to the row before anything runs", () => {
    const tab = "rm-cursor";
    offs.push(registerRowMenu(tab, source(["me:api#1", "me:api#2"])));
    setCursor(tab, "me:api#1");
    setAnchor(tab, "me:api#1");
    const seen: (string | null)[] = [];
    offs.push(registerCommands(tab, { close: () => seen.push(cursor(tab)) }));

    openRowMenu({ tabId: tab, rowId: "me:api#2", x: 10, y: 20 });
    expect(cursor(tab)).toBe("me:api#2");
    expect(anchor(tab)).toBe("me:api#2");
    expect(rowMenuState()).toMatchObject({ tabId: tab, rowId: "me:api#2", x: 10, y: 20 });
    runCommandIn(tab, "close");
    expect(seen).toEqual(["me:api#2"]);
  });

  test("outside the selection: selection cleared, row mode", () => {
    const tab = "rm-outside";
    offs.push(registerRowMenu(tab, source(["a", "b", "c"])));
    setSelected(tab, new Set(["a", "b"]));
    openRowMenu({ tabId: tab, rowId: "c", x: 0, y: 0 });
    expect(selected(tab).size).toBe(0);
    expect(rowMenuState()?.target).toEqual({ mode: "row", clear: true });
    expect(cursor(tab)).toBe("c");
  });

  test("inside: selection kept, selection mode with its count", () => {
    const tab = "rm-inside";
    offs.push(registerRowMenu(tab, source(["a", "b", "c"])));
    setSelected(tab, new Set(["a", "b", "c"]));
    openRowMenu({ tabId: tab, rowId: "b", x: 0, y: 0 });
    expect([...selected(tab)].sort()).toEqual(["a", "b", "c"]);
    expect(rowMenuState()?.target).toEqual({ mode: "selection", count: 3 });
    expect(cursor(tab)).toBe("b");
    expect(anchor(tab)).toBe("b");
  });

  test("no source or no facts: nothing opens", () => {
    const tab = "rm-none";
    setCursor(tab, "a");
    openRowMenu({ tabId: tab, rowId: "b", x: 0, y: 0 });
    expect(rowMenuState()).toBeNull();
    expect(cursor(tab)).toBe("a");

    offs.push(registerRowMenu(tab, source(["a"])));
    setSelected(tab, new Set(["a"]));
    openRowMenu({ tabId: tab, rowId: "b", x: 0, y: 0 });
    expect(rowMenuState()).toBeNull();
    expect(cursor(tab)).toBe("a");
    expect(selected(tab).size).toBe(1);
  });

  test("menu closes when its row is gone", () => {
    const tab = "rm-gone";
    const [rows, setRows] = createSignal(["a", "b"]);
    offs.push(registerRowMenu(tab, { facts: (id) => (rows().includes(id) ? facts(id) : null), context: () => ctx }));
    openRowMenu({ tabId: tab, rowId: "b", x: 0, y: 0 });
    expect(rowMenuState()).not.toBeNull();
    setRows(["a"]);
    expect(rowMenuState()).toBeNull();
    // It stays closed when the row comes back.
    setRows(["a", "b"]);
    expect(rowMenuState()).toBeNull();
  });

  test("the menu closes when its tab's source goes", () => {
    const tab = "rm-unregister";
    const off = registerRowMenu(tab, source(["a"]));
    openRowMenu({ tabId: tab, rowId: "a", x: 0, y: 0 });
    expect(rowMenuState()).not.toBeNull();
    off();
    expect(rowMenuState()).toBeNull();
  });
});

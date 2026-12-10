import { describe, expect, it } from "vitest";
import { all, range, renameIds, toggle } from "./selection";

const order = ["a", "b", "c", "d", "e"];

describe("selection", () => {
  it("toggle", () => {
    const sel = new Set(["a"]);
    expect([...toggle(sel, "b")].sort()).toEqual(["a", "b"]);
    expect([...toggle(sel, "a")]).toEqual([]);
    expect([...sel]).toEqual(["a"]); // input untouched
  });

  it("range from anchor either direction", () => {
    expect([...range(new Set(), order, "b", "d")].sort()).toEqual(["b", "c", "d"]);
    expect([...range(new Set(["e"]), order, "d", "b")].sort()).toEqual(["b", "c", "d", "e"]);
  });

  it("range without anchor selects one", () => {
    expect([...range(new Set(), order, null, "c")]).toEqual(["c"]);
    expect([...range(new Set(), order, "gone", "c")]).toEqual(["c"]);
  });

  it("renameIds replaces renamed ids only", () => {
    const sel = new Set(["w:a#new-1", "w:a#3", "line:{}"]);
    const out = renameIds(sel, { "w:a#new-1": "w:a#42", "w:b#9": "w:b#10" });
    expect([...out].sort()).toEqual(["line:{}", "w:a#3", "w:a#42"]);
    expect(out).not.toBe(sel);
    expect([...sel].sort()).toEqual(["line:{}", "w:a#3", "w:a#new-1"]);
  });

  it("all", () => {
    expect([...all(order)]).toEqual(order);
  });
});

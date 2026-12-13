import { describe, expect, test } from "vitest";
import type { Tab } from "../lib/layout";
import type { View } from "../lib/views";
import { closeKeys, keysOpen, overlayScope, toggleKeys } from "./overlay";

const tab = (view: View): Tab => ({ id: "t", view, filter: "", sort: null });

describe("keys overlay", () => {
  test("scope follows the focused tab's view", () => {
    expect(overlayScope("groups", tab({ kind: "todo" }))).toBe("todo");
    const board: View = { kind: "project", scope: { kind: "all" }, mode: "board", closed: "recent" };
    expect(overlayScope("groups", tab(board))).toBe("board");
    expect(overlayScope("groups", tab({ ...board, mode: "list" }))).toBe("list");
    expect(overlayScope("groups", tab({ kind: "issue", address: "me:api#1" }))).toBe("issue");
    expect(overlayScope("groups", null)).toBe("none");
  });

  test("dock area gives the dock scope", () => {
    expect(overlayScope("dock", tab({ kind: "todo" }))).toBe("dock");
    expect(overlayScope("dock", null)).toBe("dock");
  });

  test("toggle and close", () => {
    expect(keysOpen()).toBe(false);
    toggleKeys();
    expect(keysOpen()).toBe(true);
    toggleKeys();
    expect(keysOpen()).toBe(false);
    toggleKeys();
    closeKeys();
    expect(keysOpen()).toBe(false);
  });
});

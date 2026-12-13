import { afterEach, describe, expect, test, vi } from "vitest";
import { focusedTab } from "../lib/layout";
import { registerCommands, registerGlobal, runCommand, runCommandIn } from "./commands";
import { layoutStore } from "./layoutStore";

const offs: (() => void)[] = [];
afterEach(() => {
  offs.splice(0).forEach((f) => f());
});

describe("commands", () => {
  test("runCommandIn uses that tab even when another is focused", () => {
    const focused = focusedTab(layoutStore.layout())!.id;
    const mine = vi.fn();
    const theirs = vi.fn();
    offs.push(registerCommands(focused, { close: theirs }));
    offs.push(registerCommands("other-tab", { close: mine }));
    expect(runCommandIn("other-tab", "close")).toBe(true);
    expect(mine).toHaveBeenCalledOnce();
    expect(theirs).not.toHaveBeenCalled();
    expect(runCommand("close")).toBe(true);
    expect(theirs).toHaveBeenCalledOnce();
  });

  test("the argument reaches the handler", () => {
    const h = vi.fn();
    offs.push(registerCommands("t-arg", { move: h }));
    runCommandIn("t-arg", "move", "doing");
    expect(h).toHaveBeenCalledWith("doing");
  });

  test("latest registration wins", () => {
    const first = vi.fn();
    const second = vi.fn();
    offs.push(registerCommands("t-late", { due: first }));
    offs.push(registerCommands("t-late", { due: second }));
    runCommandIn("t-late", "due");
    expect(second).toHaveBeenCalledOnce();
    expect(first).not.toHaveBeenCalled();
  });

  test("falls back to the global handler", () => {
    const g = vi.fn();
    offs.push(registerGlobal("keysHelp", g));
    offs.push(registerCommands("t-global", { due: vi.fn() }));
    expect(runCommandIn("t-global", "keysHelp", "x")).toBe(true);
    expect(g).toHaveBeenCalledWith("x");
    expect(runCommandIn("t-global", "removeTag")).toBe(false);
  });
});

import { afterEach, expect, test, vi } from "vitest";
import { dismiss, notices, notify } from "./notices";

afterEach(() => notices().forEach((n) => dismiss(n.id)));

test("a notice's action runs once and takes the notice away", () => {
  const run = vi.fn();
  notify("closed api#1", "info", { label: "Undo", run });
  const n = notices().at(-1)!;
  expect(n.action?.label).toBe("Undo");
  n.action!.run();
  n.action!.run();
  expect(run).toHaveBeenCalledOnce();
  expect(notices()).not.toContain(n);
});

import { QueryClient } from "@tanstack/query-core";
import { describe, expect, test } from "vitest";
import { applyEvent } from "./events";
import { qk } from "./queryClient";

const hooks = { renamed: () => undefined };

function setup() {
  const qc = new QueryClient();
  qc.setQueryData(qk.conflicts, []);
  qc.setQueryData(qk.search("a"), { hits: [] });
  qc.setQueryData(qk.configFiles, []);
  qc.setQueryData(qk.log("all", null), { entries: [], next_before: null });
  return { qc };
}

const invalidated = (qc: QueryClient, key: readonly unknown[]) => qc.getQueryState(key)!.isInvalidated;

describe("applyEvent", () => {
  test("issues event invalidates conflicts and search", () => {
    const { qc } = setup();
    applyEvent(qc, "issues", { changed: [], removed: [{ key: "k", address: "me:api#1" }] }, hooks);
    expect(invalidated(qc, qk.conflicts)).toBe(true);
    expect(invalidated(qc, qk.search("a"))).toBe(true);
    expect(invalidated(qc, qk.configFiles)).toBe(false);
  });

  test("config event invalidates config files", () => {
    const { qc } = setup();
    applyEvent(qc, "config", { error: null }, hooks);
    expect(invalidated(qc, qk.configFiles)).toBe(true);
    expect(invalidated(qc, qk.conflicts)).toBe(false);
  });

  test("log event invalidates every log page", () => {
    const { qc } = setup();
    applyEvent(qc, "log", {}, hooks);
    expect(invalidated(qc, qk.log("all", null))).toBe(true);
  });
});

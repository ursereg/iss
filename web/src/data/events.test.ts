import { QueryClient, QueryObserver } from "@tanstack/query-core";
import { describe, expect, test, vi } from "vitest";
import { applyEvent, noteRenamed } from "./events";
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

  test("an event during a first load refetches it: its answer may predate the change", async () => {
    const qc = new QueryClient();
    let answer!: (v: unknown) => void;
    const queryFn = vi.fn(() => new Promise((r) => (answer = r)));
    const key = qk.log("all", null);
    const off = new QueryObserver(qc, { queryKey: key, queryFn, staleTime: Infinity }).subscribe(() => undefined);
    applyEvent(qc, "log", {}, hooks);
    applyEvent(qc, "log", {}, hooks);
    answer("old");
    await vi.waitFor(() => expect(queryFn).toHaveBeenCalledTimes(2));
    answer("new");
    await vi.waitFor(() => expect(qc.getQueryData(key)).toBe("new"));
    expect(queryFn).toHaveBeenCalledTimes(2);
    off();
  });

  test("an issues, lists, sync or hello event during the first load refetches it too", async () => {
    const events = [
      [qk.issues, "issues", { changed: [], removed: [] }],
      [qk.todo, "lists", { todo_revision: "r2", pending: 0 }],
      [qk.state, "sync", { running: false }],
      [qk.config, "hello", {}],
    ] as const;
    for (const [key, type, data] of events) {
      const qc = new QueryClient();
      let answer!: (v: unknown) => void;
      const queryFn = vi.fn(() => new Promise((r) => (answer = r)));
      const off = new QueryObserver(qc, { queryKey: key, queryFn, staleTime: Infinity }).subscribe(() => undefined);
      applyEvent(qc, type, data, hooks);
      answer({ issues: [], revision: "r1" });
      await vi.waitFor(() => expect(queryFn, type).toHaveBeenCalledTimes(2));
      off();
    }
  });

  test("an issues event does not refetch an address a rename took away", () => {
    const { qc } = setup();
    for (const a of ["me:api#1", "me:web#2", "me:api#3"]) qc.setQueryData(qk.issue(a), { address: a });
    applyEvent(qc, "renamed", { renamed: { "me:api#1": "me:web#2" } }, hooks);
    const ev = {
      changed: [{ key: "k2", address: "me:web#2" }],
      removed: [{ key: "k1", address: "me:api#1" }, { key: "k3", address: "me:api#3" }],
    };
    applyEvent(qc, "issues", ev, hooks);
    expect(invalidated(qc, qk.issue("me:api#1"))).toBe(false);
    expect(invalidated(qc, qk.issue("me:web#2"))).toBe(true);
    expect(invalidated(qc, qk.issue("me:api#3"))).toBe(true);
  });

  test("a write's rename counts too, and a move back makes the address live again", () => {
    const { qc } = setup();
    qc.setQueryData(qk.issue("me:api#1"), { address: "me:api#1" });
    noteRenamed(qc, { "me:api#1": "me:web#2" });
    noteRenamed(qc, { "me:web#2": "me:api#1" });
    applyEvent(qc, "issues", { changed: [], removed: [{ key: "k1", address: "me:api#1" }] }, hooks);
    expect(invalidated(qc, qk.issue("me:api#1"))).toBe(true);
  });
});

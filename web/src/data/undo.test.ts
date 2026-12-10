import { QueryClient } from "@tanstack/query-core";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import type { LogEntryView } from "../api/types";
import { dismiss, notices } from "./notices";
import { pickUndo, undoLast } from "./undo";

function entry(id: string, over: Partial<LogEntryView> = {}): LogEntryView {
  return {
    id, kind: "edit", origin: "app", addresses: ["me:api#1"], report: [], targets: [],
    time: "2026-12-10T10:00:00", undoable: true, undo_refusal: null, undoes: null, ...over,
  };
}

const picked = (r: ReturnType<typeof pickUndo>) => ("entry" in r ? r.entry.id : r.none);

beforeEach(() => {
  for (const n of notices()) dismiss(n.id);
});
afterEach(() => vi.unstubAllGlobals());

describe("pickUndo", () => {
  test("picks the newest own entry", () => {
    expect(picked(pickUndo([entry("e3"), entry("e2"), entry("e1")]))).toBe("e3");
  });

  test("skips undo entries and undone entries", () => {
    const log = [
      entry("u1", { kind: "undo", undoes: "e2" }),
      entry("e2"),
      entry("e1", { undoable: false, undo_refusal: "already undone" }),
      entry("e0"),
    ];
    expect(picked(pickUndo(log))).toBe("e0");
  });

  test("cli and sync entries are not own", () => {
    const log = [entry("c1", { origin: "cli" }), entry("s1", { origin: "sync", kind: "sync" }), entry("a1")];
    expect(picked(pickUndo(log))).toBe("a1");
  });

  test("refused newest own entry is still the pick", () => {
    const log = [entry("e2", { undoable: false, undo_refusal: "title has changed since" }), entry("e1")];
    expect(picked(pickUndo(log))).toBe("e2");
  });

  test("skips entries this client has undone", () => {
    expect(picked(pickUndo([entry("e2"), entry("e1")], new Set(["e2"])))).toBe("e1");
  });

  test("none gives the message", () => {
    expect(picked(pickUndo([entry("c1", { origin: "cli" })]))).toBe(
      "Nothing of yours to undo in the last 200 operations",
    );
    expect(picked(pickUndo([]))).toBe("Nothing of yours to undo in the last 200 operations");
  });
});

describe("undoLast", () => {
  function server(entries: LogEntryView[]) {
    return vi.fn(async (url: string) => {
      const body = url.startsWith("/api/log") ? { entries, next_before: null } : { renamed: {}, report: [] };
      return new Response(JSON.stringify(body), { status: 200, headers: { "Content-Type": "application/json" } });
    });
  }

  test("refused newest own entry is reported, nothing older is undone", async () => {
    const fetchMock = server([entry("e2", { undoable: false, undo_refusal: "title has changed since" }), entry("e1")]);
    vi.stubGlobal("fetch", fetchMock);
    await undoLast(new QueryClient());
    const calls = fetchMock.mock.calls as unknown[][];
    expect(calls.map((c) => c[0])).toEqual(["/api/log?filter=all&limit=200"]);
    expect(calls.every((c) => (c[1] as RequestInit).method === "GET")).toBe(true);
    expect(notices().map((n) => n.text)).toEqual(["Can't undo: title has changed since"]);
  });

  test("undoes the picked entry", async () => {
    const fetchMock = server([entry("c1", { origin: "cli" }), entry("e1")]);
    vi.stubGlobal("fetch", fetchMock);
    await undoLast(new QueryClient());
    const post = (fetchMock.mock.calls as unknown[][])[1];
    expect(post[0]).toBe("/api/undo");
    expect(JSON.parse((post[1] as RequestInit).body as string)).toEqual({ entry_id: "e1" });
    expect(notices().map((n) => n.text)).toEqual(["Undone"]);
  });

  test("nothing own posts nothing and says so", async () => {
    const fetchMock = server([entry("c1", { origin: "cli" })]);
    vi.stubGlobal("fetch", fetchMock);
    await undoLast(new QueryClient());
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(notices().map((n) => n.text)).toEqual(["Nothing of yours to undo in the last 200 operations"]);
  });

  test("a second Ctrl+Z while the first runs is ignored; the next one skips the undone entry", async () => {
    // The log never shows the undo (as right after one): only the client's memory stops a repeat.
    let release!: () => void;
    const gate = new Promise<void>((r) => (release = r));
    const fetchMock = vi.fn(async (url: string) => {
      if (url === "/api/undo") await gate;
      const body = url.startsWith("/api/log")
        ? { entries: [entry("d2"), entry("d1")], next_before: null }
        : { renamed: {}, report: [] };
      return new Response(JSON.stringify(body), { status: 200, headers: { "Content-Type": "application/json" } });
    });
    vi.stubGlobal("fetch", fetchMock);
    const qc = new QueryClient();
    const first = undoLast(qc);
    await vi.waitFor(() => expect(fetchMock.mock.calls.length).toBe(2)); // log read, undo posted
    await undoLast(qc); // in flight: ignored, nothing fetched
    expect(fetchMock).toHaveBeenCalledTimes(2);
    release();
    await first;
    await undoLast(qc);
    const posts = (fetchMock.mock.calls as unknown[][]).filter((c) => c[0] === "/api/undo");
    expect(posts.map((c) => JSON.parse((c[1] as RequestInit).body as string).entry_id)).toEqual(["d2", "d1"]);
  });
});

import { describe, expect, test } from "vitest";
import type { LogEntryView } from "../api/types";
import {
  changeLines,
  entrySummary,
  fmtDur,
  fmtValue,
  reportOf,
  resolvableAddresses,
  targetsOf,
  timeLabel,
  undoneIds,
} from "./log";

function entry(p: Partial<LogEntryView>): LogEntryView {
  return {
    id: "e1",
    time: "2026-12-10T10:00:00+00:00",
    origin: "app",
    kind: "edit",
    addresses: [],
    targets: [],
    report: [],
    undoes: null,
    undoable: null,
    undo_refusal: null,
    ...p,
  };
}

function target(address: string, fields: Record<string, unknown> = {}, extra: Record<string, unknown> = {}) {
  return { address, key: `${address}.md`, repo: address.split("#")[0], fields, ...extra };
}

const ref = (a: string) => a.replace(/^.*\//, "");

describe("log", () => {
  test("fmtDur matches fmt_dur", () => {
    expect(fmtDur(0)).toBe("");
    expect(fmtDur(null)).toBe("");
    expect(fmtDur(undefined)).toBe("");
    expect(fmtDur(60)).toBe("1m");
    expect(fmtDur(30)).toBe("0m");
    expect(fmtDur(3600)).toBe("1h");
    expect(fmtDur(5400)).toBe("1h30m");
    expect(fmtDur(10800)).toBe("3h");
    expect(fmtDur(2700)).toBe("45m");
  });

  test("values by field", () => {
    expect(fmtValue("estimate", 5400)).toBe("1h30m");
    expect(fmtValue("estimate", null)).toBe("—");
    expect(fmtValue("estimate", 0)).toBe("—");
    expect(fmtValue("tags", ["a", "b"])).toBe("#a #b");
    expect(fmtValue("tags", [])).toBe("—");
    expect(fmtValue("tags", null)).toBe("—");
    expect(fmtValue("priority", 0)).toBe("none");
    expect(fmtValue("priority", null)).toBe("none");
    expect(fmtValue("priority", 3)).toBe("!!!");
    expect(fmtValue("closed", true)).toBe("closed");
    expect(fmtValue("closed", false)).toBe("open");
    expect(fmtValue("due", null)).toBe("—");
    expect(fmtValue("due", "2026-12-24")).toBe("2026-12-24");
    expect(fmtValue("title", "Fix it")).toBe("Fix it");
    expect(fmtValue("column", "doing")).toBe("doing");
    expect(fmtValue("column", null)).toBe("—");
  });

  test("targets and report entries", () => {
    const e = entry({
      targets: [{ address: "api#1", key: "k", repo: "r" }],
      report: [{ where: "TODO.md", msg: "added", kind: "info" }, { where: "api", msg: "m", kind: "conflict", address: "api#2" }],
    });
    expect(targetsOf(e)).toEqual([{ address: "api#1", key: "k", repo: "r", fields: {} }]);
    expect(reportOf(e.report)).toEqual([
      { where: "TODO.md", msg: "added", kind: "info", address: null },
      { where: "api", msg: "m", kind: "conflict", address: "api#2" },
    ]);
  });

  test("change lines of an edit and a description diff", () => {
    const hunks = [
      { start: 0, old: ["a", "b", "b"], new: ["b", "c", "d"] },
      { start: 9, old: ["x"], new: [] },
    ];
    const e = entry({
      targets: [
        target("api#1", {
          title: { old: "Old", new: "New" },
          priority: { old: 0, new: 2 },
          description: { diff: hunks, old_hash: "h1", new_hash: "h2" },
        }),
        target("api#2", { tags: { old: [], new: ["x"] } }),
      ],
    });
    expect(changeLines(e)).toEqual([
      { address: "api#1", field: "title", old: "Old", new: "New" },
      { address: "api#1", field: "priority", old: "none", new: "!!" },
      { address: "api#1", field: "description", added: 2, removed: 3, hunks },
      { address: "api#2", field: "tags", old: "—", new: "#x" },
    ]);
  });

  test("summaries per kind", () => {
    const s = (p: Partial<LogEntryView>, find?: (id: string) => LogEntryView | undefined) =>
      entrySummary(entry(p), ref, find);
    expect(s({ kind: "edit", addresses: ["home/api#1"], targets: [target("home/api#1", { title: { old: "a", new: "b" }, priority: { old: 0, new: 1 } })] })).toBe(
      "edit api#1: title, priority",
    );
    expect(
      s({ kind: "edit", addresses: ["api#1"], targets: [target("api#1", { new_comment: { old: "", new: "x" } }, { comment_filed: true })] }),
    ).toBe("edit api#1: new_comment, comment");
    expect(s({ kind: "edit", addresses: ["api#1"], targets: [target("api#1", {}, { comment_filed: true })] })).toBe("edit api#1: comment");
    const seven = Array.from({ length: 7 }, (_, i) =>
      target(`api#${i + 1}`, i === 0 ? { priority: { old: 0, new: 1 }, tags: { old: [], new: ["a"] } } : { priority: { old: 0, new: 1 } }),
    );
    expect(s({ kind: "bulk", addresses: seven.map((t) => t.address), targets: seven })).toBe("bulk 7 issues: priority, tags");
    expect(s({ kind: "close", addresses: ["api#4"], targets: [target("api#4", { closed: { old: false, new: true } })] })).toBe("close api#4");
    expect(s({ kind: "close", addresses: ["api#4"], targets: [target("api#4", { closed: { old: true, new: false } })] })).toBe("reopen api#4");
    expect(s({ kind: "new", addresses: ["mgmt#6"], targets: [target("mgmt#6")] })).toBe("new mgmt#6");
    expect(s({ kind: "delete", addresses: ["api#3"], targets: [target("api#3", {}, { content: "x" })] })).toBe("delete api#3");
    expect(s({ kind: "todo", addresses: ["api#1"] })).toBe("todo: TODO.md");
    const undone = entry({ id: "old", kind: "delete", addresses: ["api#3"] });
    expect(s({ kind: "undo", undoes: "old" }, (id) => (id === "old" ? undone : undefined))).toBe("undo: delete api#3");
    expect(s({ kind: "undo", undoes: "gone" }, () => undefined)).toBe("undo: an operation");
    expect(s({ kind: "undo", undoes: "old" })).toBe("undo: an operation");
    expect(s({ kind: "sync-push", addresses: ["a#1", "a#2", "a#3"] })).toBe("sync-push 3 issues");
    expect(s({ kind: "sync-pull", addresses: ["a#1", "a#2"] })).toBe("sync-pull 2 issues");
    expect(s({ kind: "sync-pull", addresses: ["a#1"] })).toBe("sync-pull 1 issue");
    expect(s({ kind: "conflict", addresses: ["api#2"] })).toBe("conflict api#2");
    expect(
      s({
        kind: "skipped",
        addresses: ["api#2"],
        report: [{ where: "api", msg: "refused: closed upstream", kind: "refused", address: "api#2" }],
      }),
    ).toBe("skipped api#2: refused: closed upstream");
    expect(s({ kind: "skipped", report: [{ where: "gitlab", msg: "no token", kind: "refused", address: null }] })).toBe(
      "skipped: no token",
    );
  });

  test("move entry reads old → new", () => {
    const short = (a: string) => a.replace(/^me:/, "");
    const e = entry({
      kind: "move",
      addresses: ["me:mgmt#5", "me:api#21"],
      targets: [target("me:mgmt#5", {}, { to_address: "me:api#21" })],
    });
    expect(entrySummary(e, short)).toBe("move mgmt#5 → api#21");
    expect(entrySummary(entry({ kind: "move", addresses: ["me:mgmt#5"] }), short)).toBe("move mgmt#5");
  });

  test("undone ids", () => {
    const es = [entry({ id: "a" }), entry({ id: "b", kind: "undo", undoes: "a" }), entry({ id: "c", kind: "undo", undoes: "x" })];
    expect(undoneIds(es)).toEqual(new Set(["a", "x"]));
  });

  test("resolvable only while in conflict", () => {
    const still = new Set(["api#2", "web#1"]);
    const inConflict = (a: string) => still.has(a);
    expect(resolvableAddresses(entry({ kind: "conflict", addresses: ["api#2"] }), inConflict)).toEqual(["api#2"]);
    expect(resolvableAddresses(entry({ kind: "conflict", addresses: ["api#3"] }), inConflict)).toEqual([]);
    const run = entry({
      kind: "sync-pull",
      addresses: ["api#2", "web#1", "api#5"],
      report: [
        { where: "api", msg: "conflict", kind: "conflict", address: "api#2" },
        { where: "api", msg: "conflict", kind: "conflict", address: "api#5" },
        { where: "web", msg: "pulled", kind: "info", address: "web#1" },
        { where: "web", msg: "conflict", kind: "conflict", address: null },
      ],
    });
    expect(resolvableAddresses(run, inConflict)).toEqual(["api#2"]);
    expect(resolvableAddresses(entry({ kind: "edit", addresses: ["api#2"] }), inConflict)).toEqual([]);
  });

  test("time today and earlier", () => {
    const now = new Date(2026, 11, 10, 15, 0);
    expect(timeLabel(new Date(2026, 11, 10, 9, 5).toISOString(), now)).toBe("09:05");
    expect(timeLabel(new Date(2026, 11, 9, 23, 59).toISOString(), now)).toBe("Dec 9 23:59");
    expect(timeLabel(new Date(2025, 0, 3, 7, 0).toISOString(), now)).toBe("Jan 3 07:00");
  });
});

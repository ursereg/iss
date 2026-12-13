import { describe, expect, it } from "vitest";
import type { IssueFull } from "../../api/types";
import { parseDescMode, stripRows } from "./description";

function issue(o: Partial<IssueFull> = {}): IssueFull {
  return {
    address: "home/api/a.md",
    assignees: [],
    author: null,
    base: {},
    bubble: false,
    checklist: null,
    closed: false,
    column: "todo",
    comment_count: 0,
    comment_waiting: false,
    comments: [],
    conflict: false,
    conflict_notes: null,
    description: "",
    due: null,
    estimate: 0,
    estimate_text: null,
    iid: null,
    key: "a",
    local: true,
    mark: "",
    milestone: null,
    new_comment: "",
    new_issue: false,
    on_todo: false,
    path: "/x/a.md",
    priority: 0,
    project: "p",
    recent: false,
    remote: "",
    repo: "api",
    revision: "r1",
    short_ref: "api#1",
    tags: [],
    title: "A",
    todo_heading: null,
    unknown_tags: [],
    unpushed: [],
    updated: null,
    url: null,
    workspace: "home",
    ...o,
  };
}

describe("parseDescMode", () => {
  it("defaults to side by side", () => {
    expect(parseDescMode(null)).toBe("side");
    expect(parseDescMode("split")).toBe("side");
  });
  it("keeps a stored mode", () => {
    expect(parseDescMode("source")).toBe("source");
    expect(parseDescMode("preview")).toBe("preview");
    expect(parseDescMode("side")).toBe("side");
  });
});

describe("stripRows", () => {
  it("is empty when nothing differs", () => {
    expect(stripRows(issue({ local: false }))).toEqual([]);
  });

  it("an issue not in GitLab yet is one row", () => {
    expect(stripRows(issue({ local: false, new_issue: true, unpushed: ["title", "column"] }))).toEqual([{ kind: "new" }]);
  });

  it("a local issue has no strip", () => {
    expect(stripRows(issue({ local: true, unpushed: ["title"], base: { title: "B" } }))).toEqual([]);
  });

  it("fields show old and current values as the log does", () => {
    const rows = stripRows(
      issue({
        local: false,
        title: "Slow query on /orders",
        closed: true,
        priority: 2,
        tags: ["perf"],
        unpushed: ["title", "closed", "priority", "tags"],
        base: { title: "Slow query", closed: false, priority: 0, tags: [] },
      }),
    );
    expect(rows).toEqual([
      { kind: "field", field: "title", old: "Slow query", now: "Slow query on /orders" },
      { kind: "field", field: "closed", old: "open", now: "closed" },
      { kind: "field", field: "tags", old: "—", now: "#perf" },
      { kind: "field", field: "priority", old: "none", now: "!!" },
    ]);
  });

  it("the description is counted and diffed, long unchanged runs folded", () => {
    const same = Array.from({ length: 10 }, (_, i) => `keep ${i}`).join("\n");
    const rows = stripRows(
      issue({
        local: false,
        description: `${same}\nnew a\nnew b`,
        unpushed: ["description"],
        base: { description: `${same}\nold line\n` },
      }),
    );
    expect(rows).toHaveLength(1);
    const r = rows[0];
    if (r.kind !== "description") throw new Error("not a description row");
    expect([r.added, r.removed]).toEqual([2, 1]);
    expect(r.lines[0]).toEqual({ skip: 8 });
    const shown = r.lines.slice(1).map((l) => ("skip" in l ? "…" : `${l.op}:${l.text}`));
    expect(shown).toEqual(["same:keep 8", "same:keep 9", "del:old line", "add:new a", "add:new b"]);
  });
});

import { describe, expect, test } from "vitest";
import type {
  BulkResponse,
  ChangeSetModel,
  ConfigView,
  IssueSummary,
  PartResultView,
  TodoLineView,
  TodoView,
  WorkspaceView,
} from "../api/types";
import {
  type BulkAction,
  bulkCommand,
  bulkCommands,
  bulkOutcome,
  bulkRequest,
  changeSet,
  closeOrReopen,
  columnChoicesFor,
  outcomeSummary,
  rekeyLines,
  tagsInSelection,
} from "./bulk";
import { cursorRef } from "../state/selectionStore";
import { lineRef } from "./todo";

const empty: ChangeSetModel = {
  add_tags: [],
  remove_tags: [],
  fields: {},
  delete: false,
  todo_remove: false,
};

function issue(
  address: string,
  extra: Partial<IssueSummary> = {},
): IssueSummary {
  return {
    address,
    bubble: false,
    assignees: [],
    checklist: null,
    closed: false,
    column: "todo",
    comment_count: 0,
    comment_waiting: false,
    conflict: false,
    due: null,
    estimate: 0,
    estimate_text: null,
    iid: null,
    key: address,
    local: true,
    mark: " ",
    new_issue: false,
    on_todo: false,
    path: address,
    priority: 0,
    project: "p",
    recent: false,
    remote: "",
    repo: "r",
    revision: "rev",
    short_ref: address,
    tags: [],
    title: address,
    todo_heading: null,
    unknown_tags: [],
    unpushed: [],
    updated: null,
    url: null,
    workspace: "home",
    ...extra,
  };
}

const todoLines: TodoLineView[] = [
  { index: 0, kind: "other", text: "# TODO", heading: null },
  { index: 1, kind: "heading", text: "## Today", heading: "Today" },
  {
    index: 2,
    kind: "task",
    text: "- [ ] buy milk #errand",
    heading: "Today",
    tags: ["errand"],
    struck: false,
  },
  {
    index: 3,
    kind: "task",
    text: "- [ ] ~~call mum~~ #family",
    heading: "Today",
    tags: ["family"],
    struck: true,
  },
  {
    index: 4,
    kind: "issue",
    text: "- [ ] api#1",
    heading: "Today",
    address: "api#1",
  },
  { index: 5, kind: "other", text: "some note", heading: "Today" },
];
const todo: TodoView = { revision: "todo-rev", lines: todoLines };
const id = (i: number) => cursorRef(lineRef(todoLines[i]));

describe("changeSet", () => {
  test("each action maps to its change set", () => {
    const cases: [BulkAction, Partial<ChangeSetModel>][] = [
      [{ kind: "column", column: "doing" }, { fields: { column: "doing" } }],
      [{ kind: "addTag", tag: "#bug" }, { add_tags: ["bug"] }],
      [{ kind: "removeTag", tag: "bug" }, { remove_tags: ["bug"] }],
      [{ kind: "priority", value: 2 }, { fields: { priority: 2 } }],
      [{ kind: "due", value: "2026-12-31" }, { fields: { due: "2026-12-31" } }],
      [{ kind: "due", value: "" }, { fields: { due: null } }],
      [{ kind: "estimate", value: "2h" }, { fields: { estimate: "2h" } }],
      [{ kind: "estimate", value: "" }, { fields: { estimate: 0 } }],
      [{ kind: "close" }, { fields: { closed: true } }],
      [{ kind: "reopen" }, { fields: { closed: false } }],
      [{ kind: "toTodo", heading: "Today" }, { todo_heading: "Today" }],
      [{ kind: "removeFromTodo" }, { todo_remove: true }],
      [{ kind: "delete" }, { delete: true }],
    ];
    expect(new Set(cases.map(([a]) => a.kind)).size).toBe(11);
    for (const [a, want] of cases)
      expect(changeSet(a)).toEqual({ ...empty, ...want });
  });
});

describe("bulkRequest", () => {
  test("addresses and task lines split", () => {
    const { req, ignored } = bulkRequest(
      new Set(["api#1", "web#2", id(2)]),
      { kind: "close" },
      todo,
    );
    expect(req.addresses).toEqual(["api#1", "web#2"]);
    expect(req.todo_lines).toEqual([2]);
    expect(req.change).toEqual({ ...empty, fields: { closed: true } });
    expect(ignored).toEqual([]);
  });

  test("task line index is the file line, found again after TODO.md moved", () => {
    const moved: TodoView = {
      revision: "r2",
      lines: [
        { index: 0, kind: "other", text: "new top", heading: null },
        ...todoLines.map((l) => ({ ...l, index: l.index + 1 })),
      ],
    };
    const { req } = bulkRequest(new Set([id(2)]), { kind: "close" }, moved);
    expect(req.todo_lines).toEqual([3]);
    expect(req.todo_revision).toBe("r2");
  });

  test("headings, other lines and vanished lines are not sent and are reported", () => {
    const gone = cursorRef({ kind: "task", text: "- [ ] gone", index: 9 });
    const bad = "line:{not json";
    const { req, ignored } = bulkRequest(
      new Set([id(1), id(5), gone, bad, "api#2"]),
      { kind: "priority", value: 1 },
      todo,
    );
    expect(req.addresses).toEqual(["api#2"]);
    expect(req.todo_lines).toEqual([]);
    expect(ignored).toEqual(["## Today", "some note", gone, bad]);
    // without a TODO, a line id can't be resolved
    expect(
      bulkRequest(new Set([id(2)]), { kind: "close" }, undefined).ignored,
    ).toEqual([id(2)]);
  });

  test("todo_revision is sent with task lines and with TODO actions", () => {
    expect(
      bulkRequest(new Set([id(2)]), { kind: "close" }, todo).req.todo_revision,
    ).toBe("todo-rev");
    expect(
      bulkRequest(
        new Set(["api#1"]),
        { kind: "toTodo", heading: "Today" },
        todo,
      ).req.todo_revision,
    ).toBe("todo-rev");
    expect(
      bulkRequest(new Set(["api#1"]), { kind: "removeFromTodo" }, todo).req
        .todo_revision,
    ).toBe("todo-rev");
    expect(
      bulkRequest(new Set(["api#1"]), { kind: "column", column: "doing" }, todo)
        .req.todo_revision,
    ).toBeUndefined();
    expect(
      bulkRequest(new Set(["api#1"]), { kind: "removeFromTodo" }, undefined).req
        .todo_revision,
    ).toBeUndefined();
  });
});

test("outcome counts and lists skipped", () => {
  const res: BulkResponse = {
    entry_id: "e1",
    renamed: {},
    report: [
      { where: "api", msg: "api#1: column", kind: "info", address: "api#1" },
      { where: "web", msg: "web#2: skipped: workspace web has no column doing", kind: "refused", address: "web#2" },
      { where: "TODO.md", msg: "line 2: struck", kind: "info", address: null },
    ],
    results: [
      { address: "api#1", ok: true },
      {
        address: "web#2",
        ok: false,
        reason: "workspace web has no column doing",
      },
      { address: "", line: 2, ok: true },
      { address: "", line: 3, ok: false, reason: null },
    ],
  };
  const out = bulkOutcome(res, (p) => p.address || `line ${p.line}`);
  expect(out.changed).toBe(2);
  expect(out.unchanged).toBe(0);
  expect(out.skipped).toEqual([
    { label: "web#2", reason: "workspace web has no column doing" },
    { label: "line 3", reason: "" },
  ]);
});

test("parts that already had the value count as unchanged", () => {
  const label = (p: PartResultView) => p.address || `line ${p.line}`;
  // Reopen on two open issues and an unstruck task: applied, nothing written, no log entry.
  const none: BulkResponse = {
    entry_id: null,
    renamed: {},
    report: [],
    results: [
      { address: "api#1", ok: true },
      { address: "api#2", ok: true },
      { address: "", line: 2, ok: true },
    ],
  };
  const out = bulkOutcome(none, label);
  expect(out).toEqual({ changed: 0, unchanged: 3, skipped: [] });
  expect(outcomeSummary({ ...out, ignored: [] })).toBe("3 unchanged");
  // One written, one already so, one skipped.
  const some: BulkResponse = {
    entry_id: "e2",
    renamed: {},
    report: [
      { where: "api", msg: "api#1: closed", kind: "info", address: "api#1" },
      { where: "api", msg: "api#3: skipped: conflict open", kind: "refused", address: "api#3" },
    ],
    results: [
      { address: "api#1", ok: true },
      { address: "api#2", ok: true },
      { address: "api#3", ok: false, reason: "conflict open" },
    ],
  };
  const mixed = bulkOutcome(some, label);
  expect(mixed.changed).toBe(1);
  expect(mixed.unchanged).toBe(1);
  expect(outcomeSummary({ ...mixed, ignored: ["x"] })).toBe("1 changed · 1 unchanged · 1 skipped · 1 ignored");
  expect(outcomeSummary({ changed: 2, unchanged: 0, skipped: [], ignored: [] })).toBe("2 changed");
  expect(outcomeSummary({ changed: 0, unchanged: 0, skipped: [1], ignored: [] })).toBe("0 changed · 1 skipped");
});

test("column choices on a TODO selection come from its issue lines", () => {
  const ws = (name: string, cols: string[]): WorkspaceView => ({
    name,
    closed_days: 7,
    default_column: cols[0],
    priorities: {},
    projects: [],
    columns: cols.map((n) => ({ name: n, mark: n[0], label: null })),
  });
  const config: ConfigView = {
    ignore_synced: false,
    marks: {},
    remotes: [],
    workspaces: [ws("home", ["todo", "doing"]), ws("work", ["backlog", "review"])],
  };
  const issues = new Map([["api#1", issue("api#1", { workspace: "work" })]]);
  // The issue line (api#1) and a plain task: the issue's workspace's columns only.
  expect(columnChoicesFor(new Set([id(4), id(2)]), issues, config).map((c) => c.name)).toEqual([
    "backlog",
    "review",
  ]);
  // Only plain tasks: nothing to offer.
  expect(columnChoicesFor(new Set([id(2), id(3)]), issues, config)).toEqual([]);
});

test("close or reopen", () => {
  const issues = new Map([
    ["api#1", issue("api#1", { closed: true })],
    ["api#2", issue("api#2", { closed: true })],
    ["api#3", issue("api#3")],
  ]);
  expect(closeOrReopen(new Set(["api#1", "api#2"]), issues, todo)).toBe(
    "reopen",
  );
  expect(closeOrReopen(new Set(["api#1", "api#3"]), issues, todo)).toBe(
    "close",
  );
  expect(closeOrReopen(new Set(["api#1", id(3)]), issues, todo)).toBe("reopen");
  expect(closeOrReopen(new Set(["api#1", id(2)]), issues, todo)).toBe("close");
});

test("column choices union across workspaces", () => {
  const ws = (name: string, cols: [string, string][]): WorkspaceView => ({
    name,
    closed_days: 7,
    default_column: cols[0][0],
    priorities: {},
    projects: [],
    columns: cols.map(([n, mark]) => ({ name: n, mark, label: null })),
  });
  const config: ConfigView = {
    ignore_synced: false,
    marks: {},
    remotes: [],
    workspaces: [
      ws("home", [
        ["todo", " "],
        ["doing", "/"],
        ["done", "x"],
      ]),
      ws("work", [
        ["backlog", "b"],
        ["doing", ">"],
        ["review", "r"],
      ]),
    ],
  };
  const issues = new Map([
    ["w#1", issue("w#1", { workspace: "work" })],
    ["h#1", issue("h#1", { workspace: "home" })],
  ]);
  expect(columnChoicesFor(new Set(["w#1", "h#1"]), issues, config)).toEqual([
    { name: "backlog", mark: "b" },
    { name: "doing", mark: ">" },
    { name: "review", mark: "r" },
    { name: "todo", mark: " " },
    { name: "done", mark: "x" },
  ]);
  expect(
    columnChoicesFor(new Set(["h#1"]), issues, config).map((c) => c.name),
  ).toEqual(["todo", "doing", "done"]);
});

test("tags in selection", () => {
  const issues = new Map([
    ["api#1", issue("api#1", { tags: ["bug", "ui"] })],
    ["api#2", issue("api#2", { tags: ["zeta"] })],
  ]);
  expect(
    tagsInSelection(new Set(["api#1", id(2), id(1)]), issues, todo),
  ).toEqual(["bug", "errand", "ui"]);
});

test("selected task lines follow a bulk write", () => {
  const struck = todoLines.map((l) =>
    l.index === 2 ? { ...l, text: "- [ ] ~~buy milk~~ #errand", struck: true } : l,
  );
  const after: TodoView = { revision: "todo-rev2", lines: struck };
  const map = rekeyLines(["api#1", id(2), id(3)], todo, after);
  expect(map.has("api#1")).toBe(false);
  expect(map.get(id(2))).toBe(cursorRef(lineRef(struck[2])));
  expect(map.get(id(3))).toBe(id(3));
  // A line removed: the others are found by their text, the removed one is lost.
  const removed: TodoView = {
    revision: "todo-rev3",
    lines: todoLines.filter((l) => l.index !== 2).map((l, i) => ({ ...l, index: i })),
  };
  const m2 = rekeyLines([id(2), id(3)], todo, removed);
  expect(m2.get(id(2))).toBeNull();
  expect(m2.get(id(3))).toBe(cursorRef(lineRef(removed.lines[2])));
});

describe("bulk bar commands", () => {
  const list = { list: true, closeKind: "close" as const };
  const todoCtx = { list: false, closeKind: "close" as const };

  test("bulkCommands keep today's keys", () => {
    const both = ["tags", "due", "estimate", "prio0", "prio1", "prio2", "prio3", "close", "escape", "move", "delete", "removeFromTodo", "removeTag"];
    expect(new Set(bulkCommands(true))).toEqual(new Set([...both, "todo", "todoPick", "remove"]));
    expect(new Set(bulkCommands(false))).toEqual(new Set([...both, "remove"]));
    expect(bulkCommands(true).length).toBe(both.length + 3);
    expect(bulkCommands(false).length).toBe(both.length + 1);
  });

  test("move with a column runs it, without opens the picker", () => {
    expect(bulkCommand("move", "Doing", list)).toEqual({ run: { kind: "column", column: "Doing" } });
    expect(bulkCommand("move", undefined, list)).toEqual({ open: "column" });
    expect(bulkCommand("move", undefined, todoCtx)).toEqual({ open: "column" });
  });

  test("to TODO with a heading on a list sends; on the TODO it is not the bar's", () => {
    expect(bulkCommand("todo", "Today", list)).toEqual({ run: { kind: "toTodo", heading: "Today" } });
    expect(bulkCommand("todoPick", "Today", list)).toEqual({ run: { kind: "toTodo", heading: "Today" } });
    expect(bulkCommand("todo", undefined, list)).toEqual({ open: "heading" });
    expect(bulkCommand("todoPick", undefined, list)).toEqual({ open: "heading" });
    expect(bulkCommand("todo", "Today", todoCtx)).toBeNull();
    expect(bulkCommand("todoPick", undefined, todoCtx)).toBeNull();
  });

  test("remove keeps its meaning per context", () => {
    expect(bulkCommand("remove", undefined, list)).toEqual({ confirmDelete: true });
    expect(bulkCommand("remove", undefined, todoCtx)).toEqual({ run: { kind: "removeFromTodo" } });
    expect(bulkCommand("removeFromTodo", undefined, list)).toEqual({ run: { kind: "removeFromTodo" } });
  });

  test("delete asks first", () => {
    expect(bulkCommand("delete", undefined, list)).toEqual({ confirmDelete: true });
    expect(bulkCommand("delete", undefined, todoCtx)).toEqual({ confirmDelete: true });
  });

  test("removeTag needs a tag", () => {
    expect(bulkCommand("removeTag", "bug", list)).toEqual({ run: { kind: "removeTag", tag: "bug" } });
    expect(bulkCommand("removeTag", undefined, list)).toBeNull();
  });

  test("close uses the computed kind", () => {
    expect(bulkCommand("close", undefined, list)).toEqual({ run: { kind: "close" } });
    expect(bulkCommand("close", undefined, { list: false, closeKind: "reopen" })).toEqual({ run: { kind: "reopen" } });
  });

  test("the other commands map as the keys do", () => {
    expect(bulkCommand("prio2", undefined, list)).toEqual({ run: { kind: "priority", value: 2 } });
    expect(bulkCommand("tags", undefined, list)).toEqual({ open: "addTag" });
    expect(bulkCommand("due", undefined, todoCtx)).toEqual({ open: "due" });
    expect(bulkCommand("estimate", undefined, list)).toEqual({ open: "estimate" });
    expect(bulkCommand("escape", undefined, list)).toEqual({ clear: true });
    expect(bulkCommand("down", undefined, list)).toBeNull();
    expect(bulkCommand("open", undefined, list)).toBeNull();
  });
});

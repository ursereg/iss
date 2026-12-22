import { QueryClient } from "@tanstack/query-core";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import type { ConfigView, IssueSummary, TodoLineView, TodoView } from "../api/types";
import { setSettings } from "../state/settingsStore";
import {
  addToTodo,
  closeToggleRequest,
  ensureHeading,
  issueEditRequest,
  moveTo,
  sendToTodo,
  taskEditRequest,
  todoHeadingFor,
} from "./actions";
import { dismiss, notices } from "./notices";

function summary(over: Partial<IssueSummary> = {}): IssueSummary {
  return {
    address: "me/api#1", bubble: false, closed: false, column: "todo", comment_count: 0, comment_waiting: false,
    assignees: [],
    checklist: null,
    conflict: false, due: null, estimate: 0, estimate_text: null, iid: 1, key: "me/api", local: true,
    mark: " ", new_issue: false, on_todo: false, path: "api/1.md", priority: 0, project: "p",
    recent: false, remote: "me", repo: "api", revision: "r7", short_ref: "api#1", tags: [],
    title: "Fix it", todo_heading: null, unknown_tags: [], unpushed: [], updated: null, url: null,
    workspace: "w", ...over,
  };
}

const config = {
  error: null,
  ignore_synced: false,
  marks: { " ": ["todo"], "/": ["doing"], x: ["done"], "?": ["hold"] },
  remotes: [],
  workspaces: [
    {
      name: "w", closed_days: 7, default_column: "todo", priorities: {}, projects: [],
      columns: [
        { name: "todo", mark: " ", label: null },
        { name: "doing", mark: "/", label: null },
        { name: "done", mark: "x", label: null },
      ],
    },
  ],
} as unknown as ConfigView;

function line(over: Partial<TodoLineView> = {}): TodoLineView {
  return { index: 4, kind: "task", text: "- [ ] task", heading: null, struck: false, ...over };
}

const todo: TodoView = {
  revision: "t3",
  lines: [
    { index: 0, kind: "heading", text: "## Now", heading: "Now" },
    { index: 1, kind: "issue", text: "- [ ] api#2", heading: null, address: "me/api#2" },
    { index: 2, kind: "heading", text: "## Later", heading: "Later" },
  ],
};

beforeEach(() => {
  for (const n of notices()) dismiss(n.id);
});
afterEach(() => {
  vi.unstubAllGlobals();
  setSettings({ lastHeading: null });
});

describe("issue requests", () => {
  test("a column is sent by name", () => {
    const r = issueEditRequest(summary(), "column", "doing", { config });
    expect(r).toEqual({ address: "me/api#1", revision: "r7", changes: { column: "doing" }, add_tags: [], remove_tags: [] });
  });

  test("a column the workspace lacks is an error", () => {
    expect(issueEditRequest(summary(), "column", "hold", { config })).toEqual({ error: "workspace w has no column hold" });
  });

  test("due empty clears, bad date is an error", () => {
    expect(issueEditRequest(summary(), "due", "", { config })).toMatchObject({ changes: { due: null } });
    expect(issueEditRequest(summary(), "due", "2026-12-24", { config })).toMatchObject({ changes: { due: "2026-12-24" } });
    expect(issueEditRequest(summary(), "due", "24.12.", { config })).toHaveProperty("error");
  });

  test("estimate empty is zero, text passes through", () => {
    expect(issueEditRequest(summary(), "estimate", "", { config })).toMatchObject({ changes: { estimate: 0 } });
    expect(issueEditRequest(summary(), "estimate", "1d 4h", { config })).toMatchObject({ changes: { estimate: "1d 4h" } });
  });

  test("tags parse", () => {
    expect(issueEditRequest(summary(), "tags", "#a  b #", { config })).toMatchObject({ changes: { tags: ["a", "b"] } });
  });

  test("empty title is an error", () => {
    expect(issueEditRequest(summary(), "title", "   ", { config })).toHaveProperty("error");
    expect(issueEditRequest(summary(), "title", " New ", { config })).toMatchObject({ changes: { title: "New" } });
  });

  test("priority outside 0-3 is an error", () => {
    expect(issueEditRequest(summary(), "priority", 2, { config })).toMatchObject({ changes: { priority: 2 } });
    expect(issueEditRequest(summary(), "priority", 4, { config })).toHaveProperty("error");
  });
});

describe("task requests", () => {
  test("task due and est empty clear", () => {
    expect(taskEditRequest(line(), "t3", "due", "")).toEqual({ line: 4, revision: "t3", due: "" });
    expect(taskEditRequest(line(), "t3", "estimate", "")).toEqual({ line: 4, revision: "t3", est: "" });
    expect(taskEditRequest(line(), "t3", "estimate", "2h")).toEqual({ line: 4, revision: "t3", est: "2h" });
    expect(taskEditRequest(line(), "t3", "due", "soon")).toHaveProperty("error");
  });

  test("close toggles for issue and task", () => {
    expect(closeToggleRequest(summary({ closed: false }))).toMatchObject({ revision: "r7", changes: { closed: true } });
    expect(closeToggleRequest(summary({ closed: true }))).toMatchObject({ changes: { closed: false } });
    expect(closeToggleRequest(line({ struck: false }), "t3")).toEqual({ line: 4, revision: "t3", struck: true });
    expect(closeToggleRequest(line({ struck: true }), "t3")).toEqual({ line: 4, revision: "t3", struck: false });
  });
});

describe("send to todo", () => {
  test("send to todo skips issue already on todo", async () => {
    const fetchMock = vi.fn();
    vi.stubGlobal("fetch", fetchMock);
    const r = await sendToTodo(new QueryClient(), summary({ address: "me/api#2", short_ref: "api#2", on_todo: true }), "Later", todo);
    expect(r).toBe("already");
    expect(fetchMock).not.toHaveBeenCalled();
    expect(notices().map((n) => n.text)).toEqual(["api#2 is already on the TODO under Now"]);
  });

  test("sends to heading and remembers it", async () => {
    const next: TodoView = { ...todo, revision: "t4" };
    const fetchMock = vi.fn(async (_url: string, _init: RequestInit) =>
      new Response(JSON.stringify({ todo: next, renamed: {}, report: [] }), { status: 200, headers: { "Content-Type": "application/json" } }),
    );
    vi.stubGlobal("fetch", fetchMock);
    const r = await sendToTodo(new QueryClient(), summary(), "Later", todo);
    expect(r).toBe("sent");
    expect(JSON.parse(fetchMock.mock.calls[0][1].body as string)).toEqual({ address: "me/api#1", heading: "Later", revision: "t3" });
    expect(todoHeadingFor(todo)).toBe("Later");
  });

  test("a new heading is added at the end first, then the issue under it", async () => {
    const withSoon: TodoView = {
      revision: "t4",
      lines: [...todo.lines, { index: 3, kind: "heading", text: "## Soon", heading: "Soon" }],
    };
    const after: TodoView = { ...withSoon, revision: "t5" };
    const replies = [withSoon, after];
    const fetchMock = vi.fn(async (_url: string, _init: RequestInit) =>
      new Response(JSON.stringify({ todo: replies.shift(), renamed: {}, report: [] }), { status: 200, headers: { "Content-Type": "application/json" } }),
    );
    vi.stubGlobal("fetch", fetchMock);
    expect(await sendToTodo(new QueryClient(), summary(), "Soon", todo)).toBe("sent");
    expect(fetchMock.mock.calls.map((c) => c[0])).toEqual(["/api/todo/add-heading", "/api/todo/add"]);
    expect(JSON.parse(fetchMock.mock.calls[0][1].body as string)).toEqual({ name: "Soon", before: null, revision: "t3" });
    expect(JSON.parse(fetchMock.mock.calls[1][1].body as string)).toEqual({ address: "me/api#1", heading: "Soon", revision: "t4" });
    expect(todoHeadingFor(withSoon)).toBe("Soon");
  });

  test("an existing heading is not added again; a failed add-heading sends nothing more", async () => {
    const fetchMock = vi.fn(async () => new Response(JSON.stringify({ detail: "bad name" }), { status: 400 }));
    vi.stubGlobal("fetch", fetchMock);
    const qc = new QueryClient();
    expect(await ensureHeading(qc, todo, "Later")).toBe(todo);
    expect(fetchMock).not.toHaveBeenCalled();
    expect(await addToTodo(qc, "me/api#1", " x", todo)).toBe(false);
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  test("no heading asks when the file has headings", async () => {
    const fetchMock = vi.fn();
    vi.stubGlobal("fetch", fetchMock);
    expect(await sendToTodo(new QueryClient(), summary(), null, todo)).toBe("ask");
    expect(fetchMock).not.toHaveBeenCalled();
  });

  test("heading falls back to null when last one is gone", () => {
    setSettings({ lastHeading: "Now" });
    expect(todoHeadingFor(todo)).toBe("Now");
    setSettings({ lastHeading: "Gone" });
    expect(todoHeadingFor(todo)).toBeNull();
  });
});

describe("move", () => {
  test("moveTo sends the summary revision and says old → new", async () => {
    const moved = { ...summary({ address: "me/web#4", short_ref: "web#4" }), description: "", comments: [] };
    const fetchMock = vi.fn(async (_url: string, _init: RequestInit) =>
      new Response(JSON.stringify({ address: "me/web#4", issue: moved, revision: "r8", renamed: { "me/api#1": "me/web#4" }, report: [] }), {
        status: 200,
        headers: { "Content-Type": "application/json" },
      }),
    );
    vi.stubGlobal("fetch", fetchMock);
    expect(await moveTo(new QueryClient(), summary(), "w/p/web")).toBe(true);
    expect(JSON.parse(fetchMock.mock.calls[0][1].body as string)).toEqual({ address: "me/api#1", to: "w/p/web", revision: "r7" });
    expect(notices().map((n) => n.text)).toEqual(["moved api#1 → web#4"]);
  });
});

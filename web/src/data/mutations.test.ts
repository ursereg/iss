import { QueryClient } from "@tanstack/query-core";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import type { IssueFull, IssueList, IssueSummary, TodoView } from "../api/types";
import { editIssue, onRenamed, todoMove } from "./mutations";
import { dismiss, notices } from "./notices";
import { qk } from "./queryClient";

function summary(address: string, over: Partial<IssueSummary> = {}): IssueSummary {
  return {
    address, bubble: false, closed: false, column: "todo", comment_count: 0, comment_waiting: false,
    conflict: false, due: null, estimate: 0, estimate_text: null, iid: 1, key: address, local: true,
    mark: " ", new_issue: false, on_todo: false, path: `${address}.md`, priority: 0, project: "p",
    recent: false, remote: "me", repo: "api", revision: "r1", short_ref: "api#1", tags: [],
    title: address, todo_heading: null, unknown_tags: [], unpushed: [], updated: null, url: null,
    workspace: "w", ...over,
  };
}

function respond(status: number, body: unknown) {
  return vi.fn(async () => new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } }));
}

const full = (address: string, title: string) =>
  ({ ...summary(address, { title }), description: "d", comments: [] }) as unknown as IssueFull;

beforeEach(() => {
  for (const n of notices()) dismiss(n.id);
});
afterEach(() => {
  vi.unstubAllGlobals();
  onRenamed(null);
});

describe("mutations", () => {
  test("todo move sets todo from response", async () => {
    const todo: TodoView = { lines: [], revision: "t2" };
    vi.stubGlobal("fetch", respond(200, { todo, renamed: {}, report: [] }));
    const qc = new QueryClient();
    qc.setQueryData(qk.todo, { lines: [], revision: "t1" });
    const r = await todoMove(qc, { revision: "t1", line: 3, before: 1 } as never);
    expect(r.ok).toBe(true);
    expect(qc.getQueryData(qk.todo)).toEqual(todo);
    expect(notices()).toHaveLength(0);
  });

  test("stale todo revision refetches and reports, no retry", async () => {
    const fetchMock = respond(409, { error: "TODO.md has changed", candidates: [], config_error: false });
    vi.stubGlobal("fetch", fetchMock);
    const qc = new QueryClient();
    qc.setQueryData(qk.todo, { lines: [], revision: "t1" });
    const spy = vi.spyOn(qc, "invalidateQueries");
    const r = await todoMove(qc, { revision: "t1", line: 3, before: 1 } as never);
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.error.status).toBe(409);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(spy.mock.calls.map((c) => (c[0] as { queryKey: unknown }).queryKey)).toEqual([qk.todo]);
    expect(qc.getQueryState(qk.todo)!.isInvalidated).toBe(true);
    const n = notices();
    expect(n).toHaveLength(1);
    expect(n[0].kind).toBe("error");
    expect(n[0].text).toContain("TODO.md changed");
  });

  test("edit sets issue caches", async () => {
    const issue = full("a", "edited");
    vi.stubGlobal("fetch", respond(200, { address: "a", issue, revision: "r2", renamed: {}, report: [] }));
    const qc = new QueryClient();
    qc.setQueryData<IssueList>(qk.issues, { issues: [summary("a"), summary("b")], problems: [] });
    const r = await editIssue(qc, { address: "a", revision: "r1", changes: { title: "edited" }, add_tags: [], remove_tags: [] });
    expect(r.ok).toBe(true);
    const l = qc.getQueryData<IssueList>(qk.issues)!;
    expect(l.issues.map((s) => [s.address, s.title])).toEqual([["a", "edited"], ["b", "b"]]);
    expect(l.issues[0]).not.toHaveProperty("description");
    expect(qc.getQueryData(qk.issue("a"))).toEqual(issue);
  });

  test("edit 409 with issue updates cache and reports", async () => {
    const current = full("a", "changed on the list");
    const fetchMock = respond(409, { error: "issue changed", issue: current, candidates: [], config_error: false });
    vi.stubGlobal("fetch", fetchMock);
    const qc = new QueryClient();
    qc.setQueryData<IssueList>(qk.issues, { issues: [summary("a")], problems: [] });
    const r = await editIssue(qc, { address: "a", revision: "r1", changes: { priority: 2 }, add_tags: [], remove_tags: [] });
    expect(r.ok).toBe(false);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(qc.getQueryData<IssueList>(qk.issues)!.issues[0].title).toBe("changed on the list");
    expect(qc.getQueryData(qk.issue("a"))).toEqual(current);
    const n = notices();
    expect(n).toHaveLength(1);
    expect(n[0]).toMatchObject({ kind: "error", text: "issue changed" });
  });

  test("network error becomes a notice and ok false", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => { throw new TypeError("Failed to fetch"); }));
    const r = await todoMove(new QueryClient(), { revision: "t1", line: 0 } as never);
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.error.status).toBe(0);
    expect(notices()).toHaveLength(1);
    expect(notices()[0].kind).toBe("error");
  });

  test("renamed map in a response calls the hook", async () => {
    const hook = vi.fn();
    onRenamed(hook);
    vi.stubGlobal("fetch", respond(200, { todo: { lines: [], revision: "t2" }, renamed: { x: "y" }, report: [] }));
    await todoMove(new QueryClient(), { revision: "t1", line: 0 } as never);
    expect(hook).toHaveBeenCalledWith({ x: "y" });
  });
});

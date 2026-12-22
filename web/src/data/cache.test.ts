import { QueryClient } from "@tanstack/query-core";
import { describe, expect, test, vi } from "vitest";
import type { IssueFull, IssueList, IssueSummary, StateView, SyncStateView, TodoView } from "../api/types";
import { patchIssues, upsertIssue } from "./cache";
import { applyEvent } from "./events";
import { qk } from "./queryClient";

function summary(address: string, over: Partial<IssueSummary> = {}): IssueSummary {
  return {
    address, bubble: false, closed: false, column: "todo", comment_count: 0, comment_waiting: false,
    assignees: [],
    checklist: null,
    conflict: false, due: null, estimate: 0, estimate_text: null, iid: 1, key: address, local: true,
    mark: " ", new_issue: false, on_todo: false, path: `${address}.md`, priority: 0, project: "p",
    recent: false, remote: "me", repo: "api", revision: "r1", short_ref: "api#1", tags: [],
    title: address, todo_heading: null, unknown_tags: [], unpushed: [], updated: null, url: null,
    workspace: "w", ...over,
  };
}

const list = (...issues: IssueSummary[]): IssueList => ({ issues, problems: [] });
const noHooks = { renamed: () => {} };

function state(over: Partial<StateView> = {}): StateView {
  return {
    config_error: null, frontend: true, pending: 0, remotes: [], root: "/x",
    sync: {} as SyncStateView, todo_revision: "t1", version: "0", ...over,
  };
}

describe("cache", () => {
  test("patch replaces in place, appends new, drops removed", () => {
    const problems = [{ path: "x.md", message: "bad" }] as unknown as IssueList["problems"];
    const before: IssueList = { issues: [summary("a"), summary("b"), summary("c")], problems };
    const after = patchIssues(before, [summary("b", { title: "B2" }), summary("d")], [{ key: "a", address: "a" }]);
    expect(after.issues.map((s) => s.address)).toEqual(["b", "c", "d"]);
    expect(after.issues[0].title).toBe("B2");
    expect(after.problems).toBe(problems);
    expect(before.issues).toHaveLength(3);
  });

  test("upsert keeps summary fields only", () => {
    const full = { ...summary("a", { title: "new" }), description: "long", comments: [] } as unknown as IssueFull;
    const after = upsertIssue(list(summary("a"), summary("b")), full);
    expect(after.issues.map((s) => s.address)).toEqual(["a", "b"]);
    expect(after.issues[0].title).toBe("new");
    expect(after.issues[0]).not.toHaveProperty("description");
    expect(after.issues[0]).not.toHaveProperty("comments");
    expect(upsertIssue(list(), full).issues).toHaveLength(1);
  });

  test("hello invalidates everything", () => {
    const qc = new QueryClient();
    const spy = vi.spyOn(qc, "invalidateQueries");
    applyEvent(qc, "hello", {}, noHooks);
    expect(spy).toHaveBeenCalledTimes(1);
    expect(spy.mock.calls[0]).toEqual([{ queryKey: [], exact: false }]); // the empty key matches every query
  });

  test("issues event patches list and invalidates full issue", () => {
    const qc = new QueryClient();
    qc.setQueryData(qk.issues, list(summary("a"), summary("b")));
    const spy = vi.spyOn(qc, "invalidateQueries");
    applyEvent(qc, "issues", { changed: [summary("a", { title: "A2" })], removed: [{ key: "b", address: "b" }] }, noHooks);
    const l = qc.getQueryData<IssueList>(qk.issues)!;
    expect(l.issues.map((s) => [s.address, s.title])).toEqual([["a", "A2"]]);
    const keys = spy.mock.calls.map((c) => (c[0] as { queryKey: unknown }).queryKey);
    expect(keys).toEqual([qk.issue("a"), qk.issue("b"), qk.conflicts, ["search"]]);
  });

  test("lists event refetches todo only when revision changed", () => {
    const qc = new QueryClient();
    const todo: TodoView = { lines: [], revision: "t1" };
    qc.setQueryData(qk.todo, todo);
    qc.setQueryData(qk.state, state());
    const spy = vi.spyOn(qc, "invalidateQueries");
    const keys = () => spy.mock.calls.map((c) => (c[0] as { queryKey: unknown }).queryKey);

    applyEvent(qc, "lists", { todo_revision: "t1", pending: 2 }, noHooks);
    expect(keys()).toEqual([qk.pending]);
    expect(qc.getQueryData<StateView>(qk.state)!.pending).toBe(2);

    spy.mockClear();
    applyEvent(qc, "lists", { todo_revision: "t2", pending: 0 }, noHooks);
    expect(keys()).toEqual([qk.todo, qk.pending]);
    expect(qc.getQueryData<StateView>(qk.state)!.todo_revision).toBe("t2");
  });

  test("renamed event calls hook", () => {
    const renamed = vi.fn();
    applyEvent(new QueryClient(), "renamed", { renamed: { "me:api#new-1": "me:api#7" } }, { renamed });
    expect(renamed).toHaveBeenCalledWith({ "me:api#new-1": "me:api#7" });
  });

  test("sync and remotes events patch state", () => {
    const qc = new QueryClient();
    qc.setQueryData(qk.state, state());
    const sync = { running: true } as unknown as SyncStateView;
    applyEvent(qc, "sync", sync, noHooks);
    const remotes = [{ name: "gl", reachable: false }] as unknown as StateView["remotes"];
    applyEvent(qc, "remotes", { remotes }, noHooks);
    const s = qc.getQueryData<StateView>(qk.state)!;
    expect(s.sync).toEqual(sync);
    expect(s.remotes).toEqual(remotes);
    expect(s.todo_revision).toBe("t1");
  });
});

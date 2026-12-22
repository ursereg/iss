import { QueryClient } from "@tanstack/query-core";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import type { IssueFull, IssueList, IssueSummary, TodoView } from "../api/types";
import {
  bulkEdit, deleteIssue, editIssue, moveIssue, newIssue, onRenamed, resolveConflict, startSync, todoMove, undoEntry,
} from "./mutations";
import { dismiss, notices } from "./notices";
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

  test("moveIssue drops the old address and adds the new one; todo refetched", async () => {
    const moved = full("b", "moved");
    const fetchMock = respond(200, { address: "b", issue: moved, revision: "r2", renamed: { a: "b" }, report: [] });
    vi.stubGlobal("fetch", fetchMock);
    const hook = vi.fn();
    onRenamed(hook);
    const qc = new QueryClient();
    qc.setQueryData<IssueList>(qk.issues, { issues: [summary("a"), summary("c")], problems: [] });
    const spy = vi.spyOn(qc, "invalidateQueries");
    const r = await moveIssue(qc, { address: "a", to: "w/p/web", revision: "r1" });
    expect(r.ok).toBe(true);
    const init = (fetchMock.mock.calls as unknown[][])[0] as [string, RequestInit];
    expect(init[0]).toContain("/api/issue/move");
    expect(JSON.parse(init[1].body as string)).toEqual({ address: "a", to: "w/p/web", revision: "r1" });
    expect(qc.getQueryData<IssueList>(qk.issues)!.issues.map((s) => s.address).sort()).toEqual(["b", "c"]);
    expect(qc.getQueryData(qk.issue("b"))).toEqual(moved);
    expect(spy.mock.calls.map((c) => (c[0] as { queryKey: unknown }).queryKey)).toContainEqual(qk.todo);
    expect(hook).toHaveBeenCalledWith({ a: "b" });
  });

  test("the rename hook runs before the caches change (readers follow first)", async () => {
    vi.stubGlobal("fetch", respond(200, { address: "b", issue: full("b", "moved"), revision: "r2", renamed: { a: "b" }, report: [] }));
    const qc = new QueryClient();
    qc.setQueryData<IssueList>(qk.issues, { issues: [summary("a")], problems: [] });
    const seen: string[][] = [];
    onRenamed(() => seen.push(qc.getQueryData<IssueList>(qk.issues)!.issues.map((s) => s.address)));
    await moveIssue(qc, { address: "a", to: "w/p/web", revision: "r1" });
    expect(seen).toEqual([["a"]]);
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

  const keysOf = (spy: { mock: { calls: unknown[][] } }) =>
    spy.mock.calls.map((c) => (c[0] as { queryKey: unknown }).queryKey);

  test("bulk 409 refetches todo and issues, no retry", async () => {
    const fetchMock = respond(409, { error: "TODO.md has changed", candidates: [], config_error: false });
    vi.stubGlobal("fetch", fetchMock);
    const qc = new QueryClient();
    const spy = vi.spyOn(qc, "invalidateQueries");
    const r = await bulkEdit(qc, { addresses: ["a"], change: {} as never, todo_lines: [3], todo_revision: "t1" });
    expect(r.ok).toBe(false);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(keysOf(spy)).toEqual(expect.arrayContaining([qk.todo, qk.issues]));
    expect(notices()).toHaveLength(1);
    expect(notices()[0].text.startsWith("Nothing changed")).toBe(true);
  });

  test("delete removes the issue from the list", async () => {
    vi.stubGlobal("fetch", respond(200, { renamed: {}, report: [] }));
    const qc = new QueryClient();
    qc.setQueryData<IssueList>(qk.issues, { issues: [summary("a"), summary("b")], problems: [] });
    qc.setQueryData(qk.issue("a"), full("a", "a"));
    const spy = vi.spyOn(qc, "invalidateQueries");
    const r = await deleteIssue(qc, "a");
    expect(r.ok).toBe(true);
    expect(qc.getQueryData<IssueList>(qk.issues)!.issues.map((s) => s.address)).toEqual(["b"]);
    expect(qc.getQueryData(qk.issue("a"))).toBeUndefined();
    expect(keysOf(spy)).toContainEqual(qk.todo);
  });

  test("new issue is upserted", async () => {
    const issue = full("n", "new one");
    vi.stubGlobal("fetch", respond(200, { address: "n", issue, revision: "r1", renamed: {}, report: [] }));
    const qc = new QueryClient();
    qc.setQueryData<IssueList>(qk.issues, { issues: [summary("a")], problems: [] });
    const r = await newIssue(qc, { where: "me:api", line: "new one", body: "" });
    expect(r.ok).toBe(true);
    expect(qc.getQueryData<IssueList>(qk.issues)!.issues.map((s) => s.address)).toEqual(["a", "n"]);
    expect(qc.getQueryData(qk.issue("n"))).toEqual(issue);
  });

  test("undo refused reports the reason", async () => {
    vi.stubGlobal("fetch", respond(409, { error: "a: title has changed since", candidates: [], config_error: false }));
    const r = await undoEntry(new QueryClient(), "e1");
    expect(r.ok).toBe(false);
    expect(notices().map((n) => n.text)).toEqual(["Can't undo: a: title has changed since"]);
  });

  test("undo ok reports and refetches log and todo", async () => {
    const fetchMock = respond(200, { renamed: {}, report: [{ where: "a", msg: "title restored", kind: "info" }] });
    vi.stubGlobal("fetch", fetchMock);
    const qc = new QueryClient();
    const spy = vi.spyOn(qc, "invalidateQueries");
    const r = await undoEntry(qc, "e1");
    expect(r.ok).toBe(true);
    const init = (fetchMock.mock.calls as unknown[][])[0][1] as RequestInit;
    expect(JSON.parse(init.body as string)).toEqual({ entry_id: "e1" });
    expect(notices().map((n) => n.text)).toEqual(["Undone: title restored"]);
    expect(keysOf(spy)).toEqual(expect.arrayContaining([["log"], qk.todo]));
  });

  test("resolve 409 refetches conflicts", async () => {
    vi.stubGlobal("fetch", respond(409, { error: "issue changed", candidates: [], config_error: false }));
    const qc = new QueryClient();
    const spy = vi.spyOn(qc, "invalidateQueries");
    const r = await resolveConflict(qc, { address: "a", field: "title", take: "theirs", revision: "r1" });
    expect(r.ok).toBe(false);
    expect(keysOf(spy)).toContainEqual(qk.conflicts);
    expect(notices()).toHaveLength(1);
  });

  test("a sync that finished before its start was answered stays finished", async () => {
    const qc = new QueryClient();
    const idle = { running: false, params: null, started: null, progress: null, last: null };
    const running = { ...idle, running: true, started: "now" };
    qc.setQueryData(qk.state, { sync: idle });
    const done = { ...idle, last: { ok: true } };
    vi.stubGlobal("fetch", vi.fn(async () => {
      // The event stream is ahead of the answer.
      qc.setQueryData(qk.state, { sync: done });
      return new Response(JSON.stringify(running), { status: 200, headers: { "Content-Type": "application/json" } });
    }));
    const req = { push: true, dry_run: true, all_closed: false, remotes: null, workspaces: null, new_labels: null };
    expect((await startSync(qc, req as unknown as Parameters<typeof startSync>[1])).ok).toBe(true);
    expect(qc.getQueryData<{ sync: unknown }>(qk.state)!.sync).toEqual(done);
  });

  test("startSync sends the whole request", async () => {
    const fetchMock = respond(202, { running: true });
    vi.stubGlobal("fetch", fetchMock);
    const req = { push: true, dry_run: true, all_closed: true, new_labels: "group" as const, workspaces: ["home"] };
    const r = await startSync(new QueryClient(), req);
    expect(r.ok).toBe(true);
    const init = (fetchMock.mock.calls as unknown[][])[0][1] as RequestInit;
    expect(JSON.parse(init.body as string)).toEqual(req);
  });
});

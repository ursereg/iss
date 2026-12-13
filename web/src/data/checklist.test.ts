import { QueryClient } from "@tanstack/query-core";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import type { IssueFull, IssueList, IssueSummary } from "../api/types";
import { panelHeight, tickItem } from "./checklist";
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

const DESC = "intro\n\n- [ ] one\n- [x] two\n  - [ ] three\n\n```\n- [ ] fenced\n```";
const full = (address: string, description: string, revision = "r1") =>
  ({ ...summary(address, { revision, checklist: [1, 3] }), description, comments: [] }) as unknown as IssueFull;

function respond(status: number, body: unknown) {
  return vi.fn(async (_url: string, _init?: RequestInit) =>
    new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } }));
}

beforeEach(() => {
  for (const n of notices()) dismiss(n.id);
});
afterEach(() => vi.unstubAllGlobals());

describe("tickItem", () => {
  test("tick sends only that line with the panel's revision", async () => {
    const issue = full("a", DESC, "r7");
    const after = full("a", DESC.replace("- [ ] three", "- [x] three"), "r8");
    const fetchMock = respond(200, { address: "a", issue: after, revision: "r8", renamed: {}, report: [] });
    vi.stubGlobal("fetch", fetchMock);
    const qc = new QueryClient();
    qc.setQueryData<IssueList>(qk.issues, { issues: [summary("a")], problems: [] });
    expect(await tickItem(qc, issue, 4)).toBe("ok");
    expect(fetchMock).toHaveBeenCalledTimes(1);
    const body = JSON.parse(fetchMock.mock.calls[0][1]!.body as string);
    expect(body.revision).toBe("r7");
    expect(body.address).toBe("a");
    expect(Object.keys(body.changes)).toEqual(["description"]);
    const sent = (body.changes.description as string).split("\n");
    const orig = DESC.split("\n");
    expect(sent).toHaveLength(orig.length);
    expect(sent.map((l, i) => (l === orig[i] ? null : i)).filter((i) => i !== null)).toEqual([4]);
    expect(sent[4]).toBe("  - [x] three");
    expect(qc.getQueryData(qk.issue("a"))).toEqual(after);
  });

  test("stale tick sends nothing and reloads", async () => {
    const fetchMock = respond(200, {});
    vi.stubGlobal("fetch", fetchMock);
    const qc = new QueryClient();
    const issue = full("a", DESC);
    qc.setQueryData(qk.issue("a"), issue);
    const spy = vi.spyOn(qc, "invalidateQueries");
    for (const line of [0, 1, 7, 99]) expect(await tickItem(qc, issue, line)).toBe("stale");
    expect(fetchMock).not.toHaveBeenCalled();
    expect(spy.mock.calls.map((c) => (c[0] as { queryKey: unknown }).queryKey)).toContainEqual(qk.issue("a"));
    expect(qc.getQueryState(qk.issue("a"))!.isInvalidated).toBe(true);
  });

  test("a 409 tick is stale and leaves the current issue in the cache", async () => {
    const current = full("a", DESC + "\nadded elsewhere", "r9");
    vi.stubGlobal("fetch", respond(409, { error: "issue changed", issue: current, candidates: [], config_error: false }));
    const qc = new QueryClient();
    qc.setQueryData<IssueList>(qk.issues, { issues: [summary("a")], problems: [] });
    expect(await tickItem(qc, full("a", DESC), 2)).toBe("stale");
    expect(qc.getQueryData(qk.issue("a"))).toEqual(current);
    expect(notices().map((n) => n.text)).toEqual(["issue changed"]);
  });

  test("other errors are errors", async () => {
    vi.stubGlobal("fetch", respond(500, { error: "boom" }));
    expect(await tickItem(new QueryClient(), full("a", DESC), 2)).toBe("error");
  });
});

test("panelHeight", () => {
  expect(panelHeight(0, 22)).toBe(22);
  expect(panelHeight(1, 22)).toBe(22);
  expect(panelHeight(5, 22)).toBe(110);
});

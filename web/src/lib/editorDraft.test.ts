import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { IssueFull, IssueResponse } from "../api/types";
import {
  choose,
  debounce,
  edit,
  incoming,
  initEditor,
  leave,
  notPushedRows,
  refused,
  renamed,
  SaveQueue,
  sameValue,
  saved,
  saveRequest,
  revertRequest,
  valueOf,
} from "./editorDraft";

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

function response(i: IssueFull): IssueResponse {
  return { address: i.address, issue: i, renamed: {}, report: [], revision: i.revision };
}

describe("values", () => {
  it("valueOf maps estimate, due and tags", () => {
    const i = issue({ estimate_text: null, due: null, tags: ["x"] });
    expect(valueOf(i, "estimate")).toBe("");
    expect(valueOf(i, "due")).toBe("");
    expect(valueOf(i, "tags")).toEqual(["x"]);
    expect(valueOf(issue({ estimate_text: "2h", due: "2026-12-31" }), "estimate")).toBe("2h");
  });

  it("sameValue normalises text and compares tag sets", () => {
    expect(sameValue("description", "x\r\ny\n", "x\ny")).toBe(true);
    expect(sameValue("title", " A ", "A")).toBe(true);
    expect(sameValue("tags", ["a", "b"], ["b", "a"])).toBe(true);
    expect(sameValue("tags", ["a"], ["a", "b"])).toBe(false);
    expect(sameValue("column", "todo", "doing")).toBe(false);
  });
});

describe("incoming", () => {
  it("incoming: untouched fields follow", () => {
    const s = incoming(initEditor(issue()), issue({ revision: "r2", priority: 3 }));
    expect(valueOf(s.issue, "priority")).toBe(3);
    expect(s.revision).toBe("r2");
  });

  it("same revision: unchanged", () => {
    const s = edit(initEditor(issue()), "title", "A typed");
    expect(incoming(s, issue({ title: "B" }))).toBe(s);
  });

  it("incoming: typed field moved on disk → clash keeps mine", () => {
    const s = incoming(edit(initEditor(issue()), "title", "A typed"), issue({ revision: "r2", title: "B" }));
    expect(s.clashes.title).toEqual({ mine: "A typed", theirs: "B" });
    expect(s.drafts.title?.text).toBe("A typed");
    expect(saveRequest(s, "title")).toBeNull();
  });

  it("incoming: disk reached what I typed → draft dropped", () => {
    const s = incoming(edit(initEditor(issue()), "title", "A typed"), issue({ revision: "r2", title: "A typed" }));
    expect(s.drafts.title).toBeUndefined();
    expect(s.clashes.title).toBeUndefined();
  });

  it("incoming: other field changed, typed field kept without clash", () => {
    const s = incoming(edit(initEditor(issue()), "title", "A typed"), issue({ revision: "r2", priority: 2 }));
    expect(s.drafts.title).toEqual({ base: "A", text: "A typed" });
    expect(s.clashes.title).toBeUndefined();
    expect(saveRequest(s, "title")?.revision).toBe("r2");
  });
});

describe("saves", () => {
  it("leave drops a draft equal to the file, keeps a changed one", () => {
    let s = edit(initEditor(issue()), "title", "A ");
    expect(leave(s, "title").drafts.title).toBeUndefined();
    s = edit(s, "title", "B");
    expect(leave(s, "title").drafts.title?.text).toBe("B");
  });

  it("server-normalised save keeps the typed text and raises no clash", () => {
    let s = edit(initEditor(issue()), "description", "x\n");
    expect(saveRequest(s, "description")?.changes).toEqual({ description: "x\n" });
    s = saved(s, "description", response(issue({ revision: "r2", description: "x" })), "x\n");
    expect(s.drafts.description?.text).toBe("x\n");
    expect(s.clashes.description).toBeUndefined();
    expect(saveRequest(s, "description")).toBeNull();
    expect(s.revision).toBe("r2");
  });

  it("an estimate the server reformats is adopted, so an undo shows without a clash", () => {
    let s = edit(initEditor(issue({ estimate_text: null })), "estimate", "1d");
    const sent = s.drafts.estimate?.text ?? null;
    expect(saveRequest(s, "estimate")?.changes).toEqual({ estimate: "1d" });
    s = saved(s, "estimate", response(issue({ revision: "r2", estimate: 8, estimate_text: "8h" })), sent);
    expect(s.drafts.estimate).toBeUndefined();
    expect(valueOf(s.issue, "estimate")).toBe("8h");
    expect(leave(s, "estimate").drafts.estimate).toBeUndefined();
    // The undo (or any outside change) puts the old value back: shown, no clash.
    s = incoming(s, issue({ revision: "r3", estimate: 0, estimate_text: null }));
    expect(s.clashes.estimate).toBeUndefined();
    expect(s.drafts.estimate).toBeUndefined();
    expect(valueOf(s.issue, "estimate")).toBe("");
  });

  it("a field typed in while its save was in flight keeps the typed text", () => {
    let s = edit(initEditor(issue()), "estimate", "1d");
    const sent = s.drafts.estimate?.text ?? null;
    s = edit(s, "estimate", "1d 2h");
    s = saved(s, "estimate", response(issue({ revision: "r2", estimate: 8, estimate_text: "8h" })), sent);
    expect(s.drafts.estimate).toEqual({ base: "8h", text: "1d 2h" });
    expect(s.clashes.estimate).toBeUndefined();
    expect(saveRequest(s, "estimate")?.changes).toEqual({ estimate: "1d 2h" });
  });

  it("saveRequest uses the revision of the latest response", () => {
    let s = edit(initEditor(issue()), "title", "T2");
    s = edit(s, "description", "more");
    expect(saveRequest(s, "title")?.revision).toBe("r1");
    s = saved(s, "title", response(issue({ revision: "r2", title: "T2" })), "T2");
    const req = saveRequest(s, "description");
    expect(req?.revision).toBe("r2");
    expect(req?.changes).toEqual({ description: "more" });
    expect(req?.address).toBe("home/api/a.md");
  });

  it("wire values", () => {
    let s = edit(initEditor(issue({ estimate_text: "1h", due: "2026-12-31" })), "estimate", "");
    expect(saveRequest(s, "estimate")?.changes).toEqual({ estimate: 0 });
    s = edit(s, "estimate", "2h");
    expect(saveRequest(s, "estimate")?.changes).toEqual({ estimate: "2h" });
    s = edit(s, "due", "");
    expect(saveRequest(s, "due")?.changes).toEqual({ due: null });
    s = edit(s, "tags", ["a"]);
    expect(saveRequest(s, "tags")?.changes).toEqual({ tags: ["a"] });
  });

  it("no request without a draft or when nothing changed", () => {
    const s = initEditor(issue());
    expect(saveRequest(s, "title")).toBeNull();
    expect(saveRequest(edit(s, "priority", 0), "priority")).toBeNull();
  });

  it("refused with current: clash only when the field moved", () => {
    const s = edit(initEditor(issue()), "title", "A typed");
    const other = refused(s, "title", issue({ revision: "r2", column: "doing" }));
    expect(other.clashes.title).toBeUndefined();
    expect(saveRequest(other, "title")?.revision).toBe("r2");
    const moved = refused(s, "title", issue({ revision: "r2", title: "B" }));
    expect(moved.clashes.title).toEqual({ mine: "A typed", theirs: "B" });
    expect(refused(s, "title", null)).toBe(s);
  });

  it("choose mine re-bases, choose theirs drops", () => {
    const s = incoming(edit(initEditor(issue()), "title", "A typed"), issue({ revision: "r2", title: "B" }));
    const mine = choose(s, "title", "mine");
    expect(mine.clashes.title).toBeUndefined();
    expect(mine.drafts.title).toEqual({ base: "B", text: "A typed" });
    expect(saveRequest(mine, "title")).toMatchObject({ revision: "r2", changes: { title: "A typed" } });
    const theirs = choose(s, "title", "theirs");
    expect(theirs.clashes.title).toBeUndefined();
    expect(theirs.drafts.title).toBeUndefined();
    expect(valueOf(theirs.issue, "title")).toBe("B");
  });

  it("renamed keeps drafts", () => {
    const s = incoming(edit(initEditor(issue()), "title", "A typed"), issue({ revision: "r2", title: "B" }));
    const r = renamed(edit(s, "priority", 2), "home/api/b.md");
    expect(r.address).toBe("home/api/b.md");
    expect(r.drafts.priority?.text).toBe(2);
    expect(r.clashes.title).toEqual({ mine: "A typed", theirs: "B" });
    expect(saveRequest(r, "priority")?.address).toBe("home/api/b.md");
  });
});

describe("not pushed", () => {
  it("not-pushed rows: none for local and new issues, base order for GitLab", () => {
    expect(notPushedRows(issue({ local: true, unpushed: ["title"], base: { title: "old" } }))).toEqual([]);
    expect(notPushedRows(issue({ local: false, new_issue: true, unpushed: ["title"] }))).toEqual([]);
    const i = issue({
      local: false,
      title: "new",
      priority: 2,
      estimate: 7200,
      unpushed: ["estimate", "priority", "title", "milestone"],
      base: { title: "old", priority: 0, estimate: 3600 },
    });
    expect(notPushedRows(i)).toEqual([
      { field: "title", old: "old", now: "new" },
      { field: "priority", old: 0, now: 2 },
      { field: "estimate", old: 3600, now: 7200 },
    ]);
  });

  it("revert sends the base value with the current revision", () => {
    const i = issue({ local: false, revision: "r9", unpushed: ["title"], base: { title: "old" } });
    expect(revertRequest(i, "title")).toEqual({
      address: "home/api/a.md",
      revision: "r9",
      changes: { title: "old" },
      add_tags: [],
      remove_tags: [],
    });
  });
});

describe("async helpers", () => {
  it("save queue runs jobs in order", async () => {
    const q = new SaveQueue();
    const log: string[] = [];
    let release!: () => void;
    const first = q.run(
      () =>
        new Promise<void>((_res, rej) => {
          log.push("1 start");
          release = () => {
            log.push("1 end");
            rej(new Error("boom"));
          };
        }),
    );
    const second = q.run(async () => {
      log.push("2 start");
      return 2;
    });
    await Promise.resolve();
    await Promise.resolve();
    expect(log).toEqual(["1 start"]);
    release();
    await expect(first).rejects.toThrow("boom");
    expect(await second).toBe(2);
    expect(log).toEqual(["1 start", "1 end", "2 start"]);
  });

  describe("debounce", () => {
    beforeEach(() => vi.useFakeTimers());
    afterEach(() => vi.useRealTimers());

    it("debounce flush runs the pending call", () => {
      const fn = vi.fn();
      const d = debounce(1000, fn);
      d.call();
      d.call();
      expect(d.pending()).toBe(true);
      d.flush();
      expect(fn).toHaveBeenCalledTimes(1);
      expect(d.pending()).toBe(false);
      d.flush();
      vi.advanceTimersByTime(2000);
      expect(fn).toHaveBeenCalledTimes(1);
      d.call();
      d.cancel();
      vi.advanceTimersByTime(2000);
      expect(fn).toHaveBeenCalledTimes(1);
      d.call();
      vi.advanceTimersByTime(999);
      expect(fn).toHaveBeenCalledTimes(1);
      vi.advanceTimersByTime(1);
      expect(fn).toHaveBeenCalledTimes(2);
    });
  });
});

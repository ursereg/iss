import { describe, expect, it } from "vitest";
import type { IssueSummary, TodoLineView } from "../api/types";
import { type FilterSubject, matches, parseFilter, subjectOfSummary, subjectOfTodoLine } from "./filter";

function subj(o: Partial<FilterSubject> = {}): FilterSubject {
  return {
    title: "Fix login timeout",
    ref: "api#1",
    tags: [],
    priority: 0,
    column: null,
    remote: "work",
    repoKey: "work/example/api",
    due: null,
    closed: false,
    conflict: false,
    unpushed: false,
    onTodo: false,
    local: false,
    assignees: [],
    me: null,
    ...o,
  };
}

const m = (text: string, s: FilterSubject) => matches(parseFilter(text), s);

describe("filter", () => {
  it("words match title and ref, all must match", () => {
    expect(m("login fix", subj())).toBe(true);
    expect(m("LOGIN", subj())).toBe(true);
    expect(m("api#1", subj({ title: "Other" }))).toBe(true);
    expect(m("login nope", subj())).toBe(false);
  });

  it("tag matches tags and column", () => {
    expect(m("#backend", subj({ tags: ["backend"] }))).toBe(true);
    expect(m("#Backend", subj({ tags: ["backend"] }))).toBe(true);
    expect(m("#backend", subj({ tags: ["ui"] }))).toBe(false);
    expect(m("#doing", subj({ column: "doing", tags: [] }))).toBe(true);
  });

  it("priority levels are exact", () => {
    expect(m("!!", subj({ priority: 2 }))).toBe(true);
    expect(m("!!", subj({ priority: 3 }))).toBe(false);
    expect(m("!", subj({ priority: 1 }))).toBe(true);
    expect(m("!!!", subj({ priority: 3 }))).toBe(true);
  });

  it("col remote repo", () => {
    expect(m("col:doing", subj({ column: "doing" }))).toBe(true);
    expect(m("col:doing", subj({ column: "todo" }))).toBe(false);
    expect(m("repo:api", subj())).toBe(true);
    expect(m("repo:example/api", subj())).toBe(true);
    expect(m("repo:work/example/api", subj())).toBe(true);
    expect(m("repo:ap", subj())).toBe(false);
    expect(m("remote:me", subj({ remote: "me" }))).toBe(true);
    expect(m("remote:me", subj())).toBe(false);
  });

  it("due comparisons and none", () => {
    expect(m("due<2026-12-15", subj({ due: "2026-12-14" }))).toBe(true);
    expect(m("due<2026-12-15", subj({ due: "2026-12-15" }))).toBe(false);
    expect(m("due<2026-12-15", subj({ due: null }))).toBe(false);
    expect(m("due<=2026-12-15", subj({ due: "2026-12-15" }))).toBe(true);
    expect(m("due>2026-12-15", subj({ due: "2026-12-16" }))).toBe(true);
    expect(m("due>=2026-12-15", subj({ due: "2026-12-14" }))).toBe(false);
    expect(m("due:none", subj({ due: null }))).toBe(true);
    expect(m("due:none", subj({ due: "2026-12-15" }))).toBe(false);
    expect(m("due:2026-12-15", subj({ due: "2026-12-15" }))).toBe(true);
    expect(m("due:2026-12-15", subj({ due: "2026-12-16" }))).toBe(false);
  });

  it("is keys", () => {
    expect(m("is:closed", subj({ closed: true }))).toBe(true);
    expect(m("is:closed", subj())).toBe(false);
    expect(m("is:open", subj())).toBe(true);
    expect(m("is:open", subj({ closed: true }))).toBe(false);
    expect(m("is:conflict", subj({ conflict: true }))).toBe(true);
    expect(m("is:conflict", subj())).toBe(false);
    expect(m("is:unpushed", subj({ unpushed: true }))).toBe(true);
    expect(m("is:unpushed", subj())).toBe(false);
    expect(m("is:todo", subj({ onTodo: true }))).toBe(true);
    expect(m("is:todo", subj())).toBe(false);
    expect(m("is:local", subj({ local: true }))).toBe(true);
    expect(m("is:local", subj())).toBe(false);
  });

  it("negation", () => {
    expect(m("-is:todo", subj())).toBe(true);
    expect(m("-is:todo", subj({ onTodo: true }))).toBe(false);
    expect(m("-#backend", subj({ tags: ["backend"] }))).toBe(false);
    expect(m("-#backend", subj())).toBe(true);
    expect(m("-login", subj())).toBe(false);
    expect(m("-login", subj({ title: "Other" }))).toBe(true);
    expect(parseFilter("-").terms).toEqual([{ neg: false, k: "word", v: "-" }]);
  });

  it("quoted phrase", () => {
    expect(parseFilter('"fix login"').terms).toEqual([{ neg: false, k: "word", v: "fix login" }]);
    expect(m('"fix login"', subj())).toBe(true);
    expect(m('"fix login"', subj({ title: "login fix" }))).toBe(false);
    expect(m('-"fix login"', subj())).toBe(false);
  });

  it("bad tokens are reported and ignored", () => {
    const f = parseFilter("due<2026-13-45 is:weird login");
    expect(f.bad.map((b) => b.token)).toEqual(["due<2026-13-45", "is:weird"]);
    expect(f.terms).toEqual([{ neg: false, k: "word", v: "login" }]);
    expect(matches(f, subj())).toBe(true);
    expect(parseFilter("due:2026-02-30").bad).toHaveLength(1);
  });

  it("unknown key is a word", () => {
    expect(parseFilter("foo:bar").terms).toEqual([{ neg: false, k: "word", v: "foo:bar" }]);
  });

  it("assignee terms: @me, @user, -@me, @none", () => {
    const mine = subj({ assignees: ["jdoe", "MMac"], me: "mmac" });
    const theirs = subj({ assignees: ["jdoe"], me: "mmac" });
    const nobody = subj({ assignees: [], me: "mmac" });
    const noMe = subj({ assignees: ["mmac"], me: null });
    expect(parseFilter("@me").terms).toEqual([{ neg: false, k: "assignee", v: "me" }]);
    expect(parseFilter("-@Me").terms).toEqual([{ neg: true, k: "assignee", v: "me" }]);
    expect(m("@me", mine)).toBe(true);
    expect(m("@me", theirs)).toBe(false);
    expect(m("@me", nobody)).toBe(false);
    expect(m("@me", noMe)).toBe(false);
    expect(m("-@me", mine)).toBe(false);
    expect(m("-@me", theirs)).toBe(true);
    expect(m("-@me", noMe)).toBe(true);
    expect(m("@jdoe", mine)).toBe(true);
    expect(m("@JDoe", theirs)).toBe(true);
    expect(m("@mmac", mine)).toBe(true);
    expect(m("@other", mine)).toBe(false);
    expect(m("-@jdoe", theirs)).toBe(false);
    expect(m("@none", nobody)).toBe(true);
    expect(m("@none", theirs)).toBe(false);
    expect(m("-@none", theirs)).toBe(true);
    expect(m("@me login", mine)).toBe(true);
    expect(parseFilter("@").terms).toEqual([{ neg: false, k: "word", v: "@" }]);
    expect(parseFilter('"@me"').terms).toEqual([{ neg: false, k: "word", v: "@me" }]);
  });

  it("assignees and me come from the summary and the remote's username", () => {
    const summary = {
      title: "t",
      short_ref: "api#1",
      tags: [],
      priority: 0,
      column: "todo",
      remote: "work",
      repo: "work/example/api",
      due: null,
      closed: false,
      conflict: false,
      unpushed: [],
      on_todo: false,
      local: false,
      assignees: ["mmac"],
    } as unknown as IssueSummary;
    const names = new Map([["work", "mmac"]]);
    expect(m("@me", subjectOfSummary(summary, names))).toBe(true);
    expect(m("@me", subjectOfSummary(summary))).toBe(false);
    expect(m("@me", subjectOfSummary({ ...summary, remote: "other" }, names))).toBe(false);
    const line: TodoLineView = { index: 1, kind: "issue", text: "- [ ] t", heading: null, title: "t" };
    expect(m("@me", subjectOfTodoLine(line, summary, names))).toBe(true);
    const task: TodoLineView = { index: 2, kind: "task", text: "- [ ] milk", heading: null, title: "milk" };
    expect(m("@me", subjectOfTodoLine(task, undefined, names))).toBe(false);
    expect(m("@none", subjectOfTodoLine(task, undefined, names))).toBe(true);
  });

  it("empty filter matches all", () => {
    expect(parseFilter("   ").terms).toEqual([]);
    expect(m("", subj())).toBe(true);
    expect(m("", subj({ closed: true }))).toBe(true);
  });

  it("task line subject", () => {
    const line: TodoLineView = {
      index: 3,
      kind: "task",
      text: "- [x] ~~buy milk~~ #home !",
      heading: "Today",
      mark: "x",
      title: "buy milk",
      struck: true,
      tags: ["home"],
      priority: 1,
      due: null,
    };
    const s = subjectOfTodoLine(line, undefined);
    expect(s.closed).toBe(true);
    expect(s.onTodo).toBe(true);
    expect(s.local).toBe(false);
    expect(m("is:closed milk #home !", s)).toBe(true);
    expect(m("col:doing", s)).toBe(false);
    expect(m("-col:doing", s)).toBe(true);
  });

  it("issue line uses its summary", () => {
    const summary = {
      title: "Fix login timeout",
      short_ref: "api#1",
      tags: ["backend"],
      priority: 2,
      column: "doing",
      remote: "work",
      repo: "work/example/api",
      due: "2026-12-14",
      closed: false,
      conflict: false,
      unpushed: ["title"],
      on_todo: false,
      local: false,
    } as unknown as IssueSummary;
    expect(subjectOfSummary(summary)).toEqual(
      subj({ tags: ["backend"], priority: 2, column: "doing", due: "2026-12-14", unpushed: true }),
    );
    const line: TodoLineView = { index: 1, kind: "issue", text: "- [ ] stale", heading: null, title: "stale" };
    const s = subjectOfTodoLine(line, summary);
    expect(s.onTodo).toBe(true);
    expect(m("login col:doing is:unpushed", s)).toBe(true);
  });
});

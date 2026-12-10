import { describe, expect, it } from "vitest";
import type { ColumnView, ConfigView, IssueSummary, WorkspaceView } from "../api/types";
import {
  boardColumns,
  inScope,
  remoteColorVar,
  scopeExists,
  scopeFromString,
  scopeToString,
  viewFromLocation,
  viewKey,
  viewTitle,
  viewToLocation,
  type Scope,
  type View,
} from "./views";

const col = (name: string, mark = " "): ColumnView => ({ name, label: null, mark });
const ws = (name: string, columns: ColumnView[], projects: WorkspaceView["projects"]): WorkspaceView => ({
  name,
  columns,
  default_column: columns[0].name,
  closed_days: 14,
  priorities: {},
  projects,
});
const repo = (name: string, key: string, remote: string) => ({
  name,
  key,
  ref: name,
  remote,
  path: key,
  local: remote === "home",
  catchall: false,
  watch: false,
  labels: null,
});
const remote = (name: string, local: boolean) => ({
  name,
  local,
  url: local ? null : `https://${name}.example`,
  readonly: false,
  username: null,
  new_labels: "ask",
  timeout: 10,
});

const config: ConfigView = {
  error: null,
  ignore_synced: false,
  marks: {},
  remotes: [remote("work", false), remote("home", true), remote("oss", false)],
  workspaces: [
    ws("work", [col("todo"), col("doing", "/"), col("done", "x")], [
      { name: "backend", repos: [repo("api", "work/api", "work")] },
    ]),
    ws("oss", [col("todo"), col("doing", "/"), col("done", "x")], [
      { name: "lib", repos: [repo("lib", "oss/lib", "oss")] },
    ]),
    ws("home", [col("open"), col("closed", "x")], [{ name: "house", repos: [repo("chores", "home/chores", "home")] }]),
  ],
};

const issue = (over: Partial<IssueSummary>): IssueSummary =>
  ({ address: "work:api#1", short_ref: "api#1", workspace: "work", project: "backend", repo: "work/api", ...over }) as IssueSummary;

describe("views", () => {
  it("scope round trip", () => {
    const scopes: Scope[] = [
      { kind: "all" },
      { kind: "workspace", ws: "work" },
      { kind: "project", ws: "work", project: "backend" },
      { kind: "repo", key: "work/api" },
    ];
    for (const s of scopes) expect(scopeFromString(scopeToString(s))).toEqual(s);
    expect(scopeToString({ kind: "project", ws: "work", project: "backend" })).toBe("project:work/backend");
    expect(scopeFromString("bogus")).toBeNull();
    expect(scopeFromString("ws:")).toBeNull();
    expect(scopeFromString("project:work")).toBeNull();
  });

  it("view location round trip", () => {
    const views: View[] = [
      { kind: "todo" },
      { kind: "project", scope: { kind: "workspace", ws: "work" }, mode: "list", closed: "all" },
      { kind: "project", scope: { kind: "repo", key: "work/api" }, mode: "board", closed: "recent" },
      { kind: "issue", address: "me:api#1" },
    ];
    for (const v of views) {
      const loc = viewToLocation(v);
      expect(viewFromLocation(loc.to, loc.search)).toEqual(v);
    }
    expect(viewToLocation(views[2]).search).toEqual({ scope: "repo:work/api", mode: "board" });
    expect(viewToLocation(views[3])).toEqual({ to: "/issue", search: { address: "me:api#1" } });
    expect(viewKey(views[1])).toBe("project:ws:work:list:all");
    expect(viewKey(views[3])).toBe("issue:me:api#1");
    expect(viewFromLocation("/project", { scope: "bogus" })).toBeNull();
    expect(viewFromLocation("/issue", {})).toBeNull();
    expect(viewFromLocation("/", {})).toBeNull();
  });

  it("in scope", () => {
    const s = issue({});
    expect(inScope(s, { kind: "all" })).toBe(true);
    expect(inScope(s, { kind: "workspace", ws: "work" })).toBe(true);
    expect(inScope(s, { kind: "workspace", ws: "oss" })).toBe(false);
    expect(inScope(s, { kind: "project", ws: "work", project: "backend" })).toBe(true);
    expect(inScope(s, { kind: "project", ws: "oss", project: "backend" })).toBe(false);
    expect(inScope(s, { kind: "repo", key: "work/api" })).toBe(true);
    expect(inScope(s, { kind: "repo", key: "oss/lib" })).toBe(false);
    expect(scopeExists({ kind: "repo", key: "oss/lib" }, config)).toBe(true);
    expect(scopeExists({ kind: "workspace", ws: "gone" }, config)).toBe(false);
    expect(scopeExists({ kind: "project", ws: "work", project: "lib" }, config)).toBe(false);
  });

  it("board columns null across workspaces with different columns", () => {
    expect(boardColumns({ kind: "all" }, config)).toBeNull();
    const sameConfig = { ...config, workspaces: config.workspaces.slice(0, 2) };
    expect(boardColumns({ kind: "all" }, sameConfig)?.map((c) => c.name)).toEqual(["todo", "doing", "done"]);
    expect(boardColumns({ kind: "workspace", ws: "home" }, config)?.map((c) => c.name)).toEqual(["open", "closed"]);
    expect(boardColumns({ kind: "repo", key: "home/chores" }, config)?.map((c) => c.name)).toEqual(["open", "closed"]);
    expect(boardColumns({ kind: "workspace", ws: "gone" }, config)).toBeNull();
  });

  it("view titles", () => {
    const issues = new Map([["work:api#1", issue({})]]);
    const p = (scope: Scope, mode: "board" | "list"): View => ({ kind: "project", scope, mode, closed: "recent" });
    expect(viewTitle({ kind: "todo" }, config, issues)).toBe("TODO");
    expect(viewTitle(p({ kind: "workspace", ws: "work" }, "board"), config, issues)).toBe("work board");
    expect(viewTitle(p({ kind: "project", ws: "work", project: "backend" }, "list"), config, issues)).toBe("backend list");
    expect(viewTitle(p({ kind: "repo", key: "work/api" }, "list"), config, issues)).toBe("api list");
    expect(viewTitle(p({ kind: "all" }, "list"), config, issues)).toBe("all list");
    expect(viewTitle({ kind: "issue", address: "work:api#1" }, config, issues)).toBe("api#1");
    expect(viewTitle({ kind: "issue", address: "oss:lib#9" }, config, issues)).toBe("oss:lib#9");
  });

  it("remote colours", () => {
    expect(remoteColorVar("home", config)).toBe("var(--warn)");
    expect(remoteColorVar("work", config)).toBe("var(--accent)");
    expect(remoteColorVar("oss", config)).toBe("var(--ok)");
  });
});

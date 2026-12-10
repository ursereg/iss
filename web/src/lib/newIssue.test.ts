import { describe, expect, it } from "vitest";
import type { ConfigView, IssueSummary, RepoView, WorkspaceView } from "../api/types";
import { defaultRepo, repoGroups } from "./newIssue";
import type { View } from "./views";

const repo = (key: string, local = false): RepoView => ({
  name: key.split("/")[2],
  key,
  ref: key,
  remote: local ? "me" : "work",
  path: key,
  local,
  catchall: false,
  watch: false,
  labels: null,
});
const ws = (name: string, projects: WorkspaceView["projects"]): WorkspaceView => ({
  name,
  columns: [],
  default_column: "todo",
  closed_days: 14,
  priorities: {},
  projects,
});
const config: ConfigView = {
  error: null,
  ignore_synced: false,
  marks: {},
  remotes: [],
  workspaces: [
    ws("work", [
      { name: "backend", repos: [repo("work/backend/api"), repo("work/backend/auth")] },
      { name: "front", repos: [repo("work/front/web")] },
    ]),
    ws("home", [{ name: "misc", repos: [repo("home/misc/mgmt", true)] }]),
  ],
};
const issue = (repoKey: string): IssueSummary => {
  const [workspace, project] = repoKey.split("/");
  return { address: `x:${repoKey}#1`, workspace, project, repo: repoKey } as IssueSummary;
};
const project = (scope: Extract<View, { kind: "project" }>["scope"]): View => ({
  kind: "project",
  scope,
  mode: "board",
  closed: "recent",
});

describe("defaultRepo", () => {
  it("repo scope wins", () => {
    const view = project({ kind: "repo", key: "work/backend/auth" });
    expect(defaultRepo({ view, cursorIssue: undefined, last: "home/misc/mgmt" }, config)).toBe("work/backend/auth");
    // a cursor issue outside the scope (a stale cursor) does not beat it
    expect(defaultRepo({ view, cursorIssue: issue("work/front/web"), last: null }, config)).toBe("work/backend/auth");
  });

  it("issue view uses its repo", () => {
    const view: View = { kind: "issue", address: "x:work/front/web#1" };
    expect(defaultRepo({ view, cursorIssue: issue("work/front/web"), last: "home/misc/mgmt" }, config)).toBe(
      "work/front/web",
    );
  });

  it("a cursor issue inside a project view's scope gives its repo", () => {
    const view = project({ kind: "workspace", ws: "work" });
    expect(defaultRepo({ view, cursorIssue: issue("work/front/web"), last: "work/backend/api" }, config)).toBe(
      "work/front/web",
    );
  });

  it("workspace scope prefers last when inside", () => {
    const view = project({ kind: "workspace", ws: "work" });
    expect(defaultRepo({ view, cursorIssue: undefined, last: "work/front/web" }, config)).toBe("work/front/web");
    expect(defaultRepo({ view, cursorIssue: undefined, last: "home/misc/mgmt" }, config)).toBe("work/backend/api");
  });

  it("project scope prefers last when inside, else its first repo", () => {
    const view = project({ kind: "project", ws: "work", project: "front" });
    expect(defaultRepo({ view, cursorIssue: undefined, last: "work/backend/api" }, config)).toBe("work/front/web");
    const backend = project({ kind: "project", ws: "work", project: "backend" });
    expect(defaultRepo({ view: backend, cursorIssue: undefined, last: "work/backend/auth" }, config)).toBe(
      "work/backend/auth",
    );
  });

  it("todo uses the cursor issue", () => {
    const view: View = { kind: "todo" };
    expect(defaultRepo({ view, cursorIssue: issue("home/misc/mgmt"), last: "work/front/web" }, config)).toBe(
      "home/misc/mgmt",
    );
    expect(defaultRepo({ view, cursorIssue: undefined, last: "work/front/web" }, config)).toBe("work/front/web");
  });

  it("falls back to the first repo", () => {
    expect(defaultRepo({ view: { kind: "todo" }, cursorIssue: undefined, last: null }, config)).toBe("work/backend/api");
    expect(defaultRepo({ view: null, cursorIssue: undefined, last: null }, config)).toBe("work/backend/api");
    const all = project({ kind: "all" });
    expect(defaultRepo({ view: all, cursorIssue: undefined, last: null }, config)).toBe("work/backend/api");
    const empty: ConfigView = { ...config, workspaces: [] };
    expect(defaultRepo({ view: null, cursorIssue: undefined, last: null }, empty)).toBeNull();
  });

  it("a last repo that no longer exists is ignored", () => {
    const view: View = { kind: "todo" };
    expect(defaultRepo({ view, cursorIssue: undefined, last: "work/gone/old" }, config)).toBe("work/backend/api");
    const all = project({ kind: "all" });
    expect(defaultRepo({ view: all, cursorIssue: issue("work/gone/old"), last: "work/gone/old" }, config)).toBe(
      "work/backend/api",
    );
  });
});

describe("repoGroups", () => {
  it("groups repos by workspace and project in config order", () => {
    expect(repoGroups(config).map((g) => [g.label, g.repos.map((r) => r.key)])).toEqual([
      ["work / backend", ["work/backend/api", "work/backend/auth"]],
      ["work / front", ["work/front/web"]],
      ["home / misc", ["home/misc/mgmt"]],
    ]);
  });
});

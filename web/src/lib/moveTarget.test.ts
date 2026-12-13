import { describe, expect, test } from "vitest";
import type { ConfigView, IssueSummary, RepoView } from "../api/types";
import { canMove, moveChoices } from "./moveTarget";

const repo = (ws: string, project: string, name: string, local = true): RepoView => ({
  name, key: `${ws}/${project}/${name}`, ref: name, remote: local ? "me" : "gl", path: name, local,
  catchall: false, watch: false, labels: null,
});

const col = (name: string, mark: string) => ({ name, mark, label: null });

const config = {
  error: null, ignore_synced: false, marks: {}, remotes: [],
  workspaces: [
    {
      name: "work", default_column: "todo", closed_days: 7, priorities: {},
      columns: [col("todo", " "), col("doing", "/"), col("done", "x")],
      projects: [
        { name: "example", repos: [repo("work", "example", "api"), repo("work", "example", "web"), repo("work", "example", "gl", false)] },
      ],
    },
    {
      name: "home", default_column: "open", closed_days: 7, priorities: {},
      columns: [col("open", " "), col("done", "x")],
      projects: [{ name: "misc", repos: [repo("home", "misc", "mgmt")] }],
    },
  ],
} as unknown as ConfigView;

const summary = (over: Partial<IssueSummary> = {}) =>
  ({ address: "work/example/api#1", repo: "work/example/api", workspace: "work", column: "todo", local: true, ...over }) as IssueSummary;

describe("moveChoices", () => {
  test("choices exclude the current repo and GitLab repos, grouped by workspace/project", () => {
    expect(moveChoices(config, summary())).toEqual([
      { key: "work/example/web", label: "web", group: "work/example", hint: "" },
      { key: "home/misc/mgmt", label: "mgmt", group: "home/misc", hint: "column: todo → open" },
    ]);
  });

  test("column change noted when the target workspace lacks the column", () => {
    expect(moveChoices(config, summary({ column: "doing" })).map((c) => c.hint)).toEqual(["", "column: doing → open"]);
    expect(moveChoices(config, summary({ column: "done" })).map((c) => c.hint)).toEqual(["", ""]);
  });

  test("canMove false for GitLab issues and when no other local repo exists", () => {
    expect(canMove(config, summary())).toBe(true);
    expect(canMove(config, summary({ local: false, repo: "work/example/gl" }))).toBe(false);
    const lone = {
      ...config,
      workspaces: [{ ...config.workspaces[0], projects: [{ name: "example", repos: [repo("work", "example", "api")] }] }],
    } as ConfigView;
    expect(canMove(lone, summary())).toBe(false);
  });
});

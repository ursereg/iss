import { describe, expect, it } from "vitest";
import type { ConfigView, LabelsView } from "../api/types";
import { extraReport, gitlabRemotes } from "./labels";

const remote = (name: string, local: boolean) => ({
  name,
  local,
  new_labels: "refuse",
  readonly: false,
  timeout: 10,
  url: local ? null : "https://gitlab.example",
  username: null,
});

describe("gitlabRemotes", () => {
  it("lists only non-local remotes", () => {
    const c = { remotes: [remote("me", true), remote("work", false), remote("oss", false)] } as unknown as ConfigView;
    expect(gitlabRemotes(c)).toEqual(["work", "oss"]);
  });
  it("is empty before the config loads and for local-only folders", () => {
    expect(gitlabRemotes(undefined)).toEqual([]);
    expect(gitlabRemotes({ remotes: [remote("me", true)] } as unknown as ConfigView)).toEqual([]);
  });
});

describe("extraReport", () => {
  const view = (report: unknown[]): LabelsView => ({
    renamed: {},
    report: report as LabelsView["report"],
    repos: [{ repo: "work/api", missing: ["doing"], project_only: [], created: [] }],
  });
  it("drops what the repo rows already show", () => {
    expect(extraReport(view([{ where: "work/api", msg: "missing: doing", kind: "" }]))).toEqual([]);
  });
  it("keeps problems and entries about other places", () => {
    const out = extraReport(
      view([
        { where: "work/api", msg: "✗ api isn't in a group; can't create group labels", kind: "" },
        { where: "remote gl", msg: "✗ skipped, not reachable: timeout", kind: "" },
      ]),
    );
    expect(out.map((e) => e.where)).toEqual(["work/api", "remote gl"]);
  });
});

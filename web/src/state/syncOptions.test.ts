import { afterEach, describe, expect, test } from "vitest";
import { DEFAULT_SYNC_OPTIONS, setSyncOptions, syncOptionsText, syncRequest } from "./syncOptions";

afterEach(() => setSyncOptions(DEFAULT_SYNC_OPTIONS));

describe("sync options", () => {
  test("defaults: everything, no text", () => {
    expect(syncRequest(true)).toEqual({
      push: true, dry_run: false, all_closed: false, new_labels: null, workspaces: null, remotes: null,
    });
    expect(syncOptionsText()).toBe("");
  });

  test("options reach the request and are named", () => {
    setSyncOptions({ dryRun: true, scope: "ws:work", allClosed: true, labels: "refuse" });
    expect(syncRequest(false)).toEqual({
      push: false, dry_run: true, all_closed: true, new_labels: "refuse", workspaces: ["work"], remotes: null,
    });
    expect(syncOptionsText()).toBe("dry run, work only, with closed, labels: refuse");
    setSyncOptions({ ...DEFAULT_SYNC_OPTIONS, scope: "remote:me" });
    expect(syncRequest(true)).toMatchObject({ workspaces: null, remotes: ["me"] });
    expect(syncOptionsText()).toBe("me only");
  });
});

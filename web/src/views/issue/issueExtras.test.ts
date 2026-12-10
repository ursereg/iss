import { describe, expect, it } from "vitest";
import type { Comment, TodoLineView } from "../../api/types";
import { canDelete, commentIso, deletePrompt, sortComments, todoLinesOf } from "./issueExtras";

const c = (created: string, body: string): Comment => ({
  author: "me",
  created,
  body,
});
const line = (index: number, address: string | null): TodoLineView => ({
  index,
  kind: "task",
  text: "x",
  heading: null,
  address,
});

describe("issueExtras", () => {
  it("sorts comments oldest first, file order on ties", () => {
    const out = sortComments([c("2026-12-10 09:05", "b"), c("2026-12-01 10:00", "a"), c("2026-12-10 09:05", "c")]);
    expect(out.map((x) => x.body)).toEqual(["a", "b", "c"]);
  });

  it("reads the file's comment time as UTC", () => {
    expect(commentIso("2026-12-10 09:05")).toBe("2026-12-10T09:05Z");
    expect(commentIso("2026-12-10T09:05:07")).toBe("2026-12-10T09:05:07Z");
    expect(commentIso("2026-12-10T09:05:07+02:00")).toBe("2026-12-10T09:05:07+02:00");
    expect(new Date(commentIso("2026-12-10 09:05")).toISOString()).toBe("2026-12-10T09:05:00.000Z");
  });

  it("offers Delete only for local and not-yet-pushed issues", () => {
    expect(canDelete({ local: true, new_issue: false })).toBe(true);
    expect(canDelete({ local: false, new_issue: true })).toBe(true);
    expect(canDelete({ local: false, new_issue: false })).toBe(false);
  });

  it("counts the TODO lines of an address", () => {
    const lines = [line(0, "me:api#1"), line(1, null), line(2, "me:api#1"), line(3, "me:api#10")];
    expect(todoLinesOf(lines, "me:api#1")).toBe(2);
    expect(todoLinesOf(lines, "me:api#2")).toBe(0);
    expect(todoLinesOf(undefined, "me:api#1")).toBe(0);
  });

  it("says what Delete removes", () => {
    expect(deletePrompt("api#16", 1)).toBe("Delete api#16? Removes the file and its 1 TODO line(s). Ctrl+Z undoes.");
  });
});

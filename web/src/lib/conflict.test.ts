import { describe, expect, test } from "vitest";
import { canEdit, editText, editValue, isIssueField } from "./conflict";

describe("conflict choices", () => {
  test("hand-written keys are not issue fields", () => {
    expect(isIssueField("title")).toBe(true);
    expect(isIssueField("weight")).toBe(false);
  });

  test("closed and hand-written keys can't be edited", () => {
    expect(canEdit("description")).toBe(true);
    expect(canEdit("closed")).toBe(false);
    expect(canEdit("weight")).toBe(false);
  });
});

describe("edit text starts from mine", () => {
  test("per field", () => {
    expect(editText("title", "Rotate signing keys")).toBe("Rotate signing keys");
    expect(editText("tags", ["security", "todo"])).toBe("security todo");
    expect(editText("priority", 2)).toBe("2");
    expect(editText("estimate", 5400)).toBe("1h30m");
    expect(editText("estimate", 0)).toBe("");
    expect(editText("due", null)).toBe("");
    expect(editText("due", "2027-01-05")).toBe("2027-01-05");
  });
});

describe("edited text to value", () => {
  test("title is trimmed and can't be empty", () => {
    expect(editValue("title", "  Rotate keys ")).toEqual({ value: "Rotate keys" });
    expect(editValue("title", "  ")).toHaveProperty("error");
  });

  test("description is sent as typed", () => {
    expect(editValue("description", "a\n\nb\n")).toEqual({ value: "a\n\nb\n" });
  });

  test("tags split on spaces and commas, # dropped", () => {
    expect(editValue("tags", "#security, todo  perf")).toEqual({ value: ["security", "todo", "perf"] });
    expect(editValue("tags", "")).toEqual({ value: [] });
  });

  test("priority as a digit or bangs", () => {
    expect(editValue("priority", "2")).toEqual({ value: 2 });
    expect(editValue("priority", "!!!")).toEqual({ value: 3 });
    expect(editValue("priority", "4")).toHaveProperty("error");
    expect(editValue("priority", "high")).toHaveProperty("error");
  });

  test("empty due and estimate clear the field", () => {
    expect(editValue("due", " ")).toEqual({ value: null });
    expect(editValue("estimate", "2h")).toEqual({ value: "2h" });
  });
});

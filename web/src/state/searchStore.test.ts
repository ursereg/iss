import { describe, expect, it } from "vitest";
import { hitNote, searchText, setSearchText } from "./searchStore";

describe("searchStore", () => {
  it("keeps the text per tab", () => {
    setSearchText("t1", "offsite");
    setSearchText("t2", "login");
    expect(searchText("t1")).toBe("offsite");
    expect(searchText("t2")).toBe("login");
    expect(searchText("t3")).toBe("");
    setSearchText("t1", "");
    expect(searchText("t1")).toBe("");
    expect(searchText("t2")).toBe("login");
  });
});

describe("hitNote", () => {
  const hit = { address: "a", key: "k", fields: ["description"], snippet: "Long pasted instruction" };
  it("names the matched fields before the snippet", () => {
    expect(hitNote(hit)).toBe("description: Long pasted instruction");
    expect(hitNote({ ...hit, fields: ["title", "comments"], snippet: "…x…" })).toBe("title, comments: …x…");
  });
  it("adds nothing for a title-only hit or an empty snippet", () => {
    expect(hitNote({ ...hit, fields: ["title"], snippet: "Plan offsite" })).toBeUndefined();
    expect(hitNote({ ...hit, snippet: "" })).toBeUndefined();
  });
});

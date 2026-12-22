import { describe, expect, test } from "vitest";
import { looksLikeRef, refMatches } from "./find";

describe("find box", () => {
  test("refs, addresses, paths and URLs are resolved; words are searched", () => {
    for (const q of ["api#1", "me:api#12", "work/example/api/1", "work/example/api/1-x.md", "https://gl.example/g/p/-/issues/3"])
      expect(looksLikeRef(q), q).toBe(true);
    for (const q of ["", "timeout", "login timeout", "fix api#1 now", "12"]) expect(looksLikeRef(q), q).toBe(false);
  });

  test("ref matches: exact first, then prefixes, capped", () => {
    const refs = ["api#10", "api#1", "web#1", "api#11", "api#12"].map((short_ref) => ({ short_ref }));
    expect(refMatches("API#1", refs, 3).map((r) => r.short_ref)).toEqual(["api#1", "api#10", "api#11"]);
    expect(refMatches("api", refs, 3)).toEqual([]);
  });
});

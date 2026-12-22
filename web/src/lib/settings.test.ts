import { describe, expect, test } from "vitest";
import { DEFAULT_SETTINGS, effectiveTheme, parseSettings } from "./settings";

describe("settings", () => {
  test("parse defaults on garbage", () => {
    expect(parseSettings(null)).toEqual(DEFAULT_SETTINGS);
    expect(parseSettings("{")).toEqual(DEFAULT_SETTINGS);
    expect(parseSettings("[]")).toEqual(DEFAULT_SETTINGS);
    expect(parseSettings("42")).toEqual(DEFAULT_SETTINGS);
    expect(parseSettings('{"density": 23, "theme": "blue"}')).toEqual(DEFAULT_SETTINGS);
    expect(
      parseSettings('{"density": 23, "theme": "light", "workspace": "work", "lastHeading": 7}'),
    ).toEqual({ theme: "light", density: 22, fontSize: 12, workspace: "work", lastHeading: null });
    expect(parseSettings('{"density": 26, "theme": "blue", "lastHeading": "Now"}')).toEqual({
      theme: "system",
      density: 26,
      fontSize: 12,
      workspace: null,
      lastHeading: "Now",
    });
  });

  test("effective theme follows os only for system", () => {
    expect(effectiveTheme("system", true)).toBe("dark");
    expect(effectiveTheme("system", false)).toBe("light");
    expect(effectiveTheme("dark", false)).toBe("dark");
    expect(effectiveTheme("light", true)).toBe("light");
  });

  test("font size is 12, 13 or 14", () => {
    expect(parseSettings('{"fontSize": 14}').fontSize).toBe(14);
    expect(parseSettings('{"fontSize": 13}').fontSize).toBe(13);
    expect(parseSettings('{"fontSize": 15}').fontSize).toBe(12);
    expect(parseSettings('{"fontSize": "14"}').fontSize).toBe(12);
  });
});

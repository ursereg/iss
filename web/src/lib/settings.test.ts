import { describe, expect, test } from "vitest";
import { DEFAULT_SETTINGS, effectiveTheme, parseSettings, toggledTheme } from "./settings";

describe("settings", () => {
  test("parse defaults on garbage", () => {
    expect(parseSettings(null)).toEqual(DEFAULT_SETTINGS);
    expect(parseSettings("{")).toEqual(DEFAULT_SETTINGS);
    expect(parseSettings("[]")).toEqual(DEFAULT_SETTINGS);
    expect(parseSettings("42")).toEqual(DEFAULT_SETTINGS);
    expect(parseSettings('{"density": 23, "theme": "blue"}')).toEqual(DEFAULT_SETTINGS);
    expect(
      parseSettings('{"density": 23, "theme": "light", "workspace": "work", "lastHeading": 7}'),
    ).toEqual({ theme: "light", density: 22, workspace: "work", lastHeading: null });
    expect(parseSettings('{"density": 26, "theme": "blue", "lastHeading": "Now"}')).toEqual({
      theme: "system",
      density: 26,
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

  test("toggle stores the opposite of what is shown", () => {
    expect(toggledTheme("system", true)).toBe("light");
    expect(toggledTheme("system", false)).toBe("dark");
    expect(toggledTheme("light", true)).toBe("dark");
    expect(toggledTheme("dark", false)).toBe("light");
  });
});

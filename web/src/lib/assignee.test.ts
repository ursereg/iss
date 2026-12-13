import { readFileSync } from "node:fs";
import { describe, expect, it, test } from "vitest";
import type { ConfigView } from "../api/types";
import { assigneeNames, assigneeTip, isMine, meOf, usernamesOf } from "./assignee";
import { contrast } from "./tagColor";

function config(remotes: { name: string; local?: boolean; username?: string | null }[]): Pick<ConfigView, "remotes"> {
  return {
    remotes: remotes.map((r) => ({
      name: r.name,
      local: r.local ?? false,
      url: r.local ? null : `https://${r.name}.example`,
      readonly: false,
      username: r.username ?? null,
      new_labels: "ask",
      timeout: 30,
    })) as ConfigView["remotes"],
  };
}

const names = usernamesOf(
  config([
    { name: "work", username: "Mmac" },
    { name: "oss", username: "mateusz" },
    { name: "plain" },
    { name: "me", local: true, username: "max" },
  ]),
);

describe("me", () => {
  it("is the username of the issue's own remote", () => {
    expect(meOf({ remote: "work", local: false }, names)).toBe("mmac");
    expect(meOf({ remote: "oss", local: false }, names)).toBe("mateusz");
  });

  it("a remote without a username has no me", () => {
    expect(meOf({ remote: "plain", local: false }, names)).toBeNull();
    expect(meOf({ remote: "unknown", local: false }, names)).toBeNull();
    expect(usernamesOf(undefined).size).toBe(0);
  });

  it("a local issue has no me, even on a remote with a username", () => {
    expect(meOf({ remote: "me", local: true }, names)).toBeNull();
    expect(isMine({ remote: "me", local: true, assignees: ["max"] }, names)).toBe(false);
  });

  it("assigned to me per remote, case-insensitive", () => {
    expect(isMine({ remote: "work", local: false, assignees: ["jdoe", "mmac"] }, names)).toBe(true);
    // mateusz is me on oss, not on work
    expect(isMine({ remote: "work", local: false, assignees: ["mateusz"] }, names)).toBe(false);
    expect(isMine({ remote: "oss", local: false, assignees: ["mateusz"] }, names)).toBe(true);
    expect(isMine({ remote: "plain", local: false, assignees: ["mmac"] }, names)).toBe(false);
    expect(isMine({ remote: "work", local: false, assignees: [] }, names)).toBe(false);
  });

  it("names show me first, tooltip lists everyone", () => {
    const s = { remote: "work", local: false, assignees: ["jdoe", "Mmac"] };
    expect(assigneeNames(s, names)).toEqual(["me", "jdoe"]);
    expect(assigneeTip(s, names)).toBe("assigned: jdoe, Mmac (me)");
    expect(assigneeNames({ ...s, assignees: ["jdoe"] }, names)).toEqual(["jdoe"]);
    expect(assigneeTip({ ...s, assignees: [] }, names)).toBeUndefined();
  });
});

describe("--me token", () => {
  test("passes 4.5:1 on every row background in both themes", () => {
    const css = readFileSync(new URL("../styles/tokens.css", import.meta.url), "utf8");
    const darkStart = css.indexOf(':root[data-theme="dark"] {');
    const lightStart = css.indexOf(':root[data-theme="light"] {');
    expect(darkStart).toBeGreaterThan(-1);
    expect(lightStart).toBeGreaterThan(darkStart);
    const blocks = {
      dark: css.slice(darkStart, css.indexOf("}", darkStart)),
      light: css.slice(lightStart, css.indexOf("}", lightStart)),
    };
    for (const theme of ["dark", "light"] as const) {
      const get = (name: string) => blocks[theme].match(new RegExp(`--${name}:\\s*(#[0-9a-f]{6});`))?.[1];
      const me = get("me");
      expect(me, `${theme} --me`).toBeDefined();
      for (const bg of ["bg", "panel", "raised", "sel"]) {
        const b = get(bg);
        expect(b, `${theme} --${bg}`).toBeDefined();
        expect(contrast(me!, b!), `${theme} --me on --${bg}`).toBeGreaterThanOrEqual(4.5);
      }
    }
  });
});

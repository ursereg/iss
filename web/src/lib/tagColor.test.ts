import { readFileSync } from "node:fs";
import { describe, expect, test } from "vitest";
import {
  type RepoColors,
  TAG_BASE,
  TAG_HUES,
  buildTagColors,
  contrast,
  parseHex,
  pillColors,
  resolveTagColor,
  tagHue,
} from "./tagColor";

const repo = (key: string, colors: Record<string, string> | null, local = false): RepoColors => ({
  key,
  local,
  label_colors: colors === null ? null : Object.fromEntries(Object.entries(colors).map(([n, c]) => [n, { color: c }])),
});

const hue = (tag: string) => ({ kind: "hue", hue: tagHue(tag) });
const label = (color: string) => ({ kind: "label", color });

describe("tagHue", () => {
  test("the hue is stable and in range", () => {
    expect(tagHue("backend")).toBe(tagHue("backend"));
    expect(tagHue("backend")).toBe(7);
    let seed = 12345;
    const rnd = () => {
      seed = (Math.imul(seed, 1103515245) + 12345) >>> 0;
      return seed >>> 16;
    };
    const hues = new Set<number>();
    for (let i = 0; i < 200; i++) {
      const len = 1 + (rnd() % 12);
      let tag = "";
      for (let j = 0; j < len; j++) tag += String.fromCharCode(33 + (rnd() % 400));
      const h = tagHue(tag);
      expect(Number.isInteger(h)).toBe(true);
      expect(h).toBeGreaterThanOrEqual(0);
      expect(h).toBeLessThan(TAG_HUES);
      hues.add(h);
    }
    expect(hues.size).toBeGreaterThan(6);
  });
});

describe("parseHex and contrast", () => {
  test("parses #rgb and #rrggbb in any case, nothing else", () => {
    expect(parseHex("#fff")).toEqual([255, 255, 255]);
    expect(parseHex("#FfA500")).toEqual([255, 165, 0]);
    expect(parseHex(" #000000 ")).toEqual([0, 0, 0]);
    for (const bad of ["red", "", "#12", "#1234", "fff", "#ggg", "#ff00000"]) expect(parseHex(bad)).toBeNull();
  });
  test("WCAG ratios", () => {
    expect(contrast("#000000", "#ffffff")).toBeCloseTo(21, 5);
    expect(contrast("#ffffff", "#000000")).toBeCloseTo(21, 5);
    expect(contrast("#777777", "#777777")).toBeCloseTo(1, 5);
    expect(contrast("#767676", "#ffffff")).toBeCloseTo(4.54, 2);
  });
});

describe("resolveTagColor", () => {
  test("the issue's repo colour wins", () => {
    const ix = buildTagColors([repo("a", { bug: "#FF0000" }), repo("b", { bug: "#00ff00" }), repo("c", { bug: "#00ff00" })]);
    expect(resolveTagColor(ix, "bug", "a")).toEqual(label("#ff0000"));
    expect(resolveTagColor(ix, "bug", "b")).toEqual(label("#00ff00"));
  });
  test("a tag maps to a spaced label", () => {
    const ix = buildTagColors([repo("a", { "front end": "#123456" })]);
    expect(resolveTagColor(ix, "front_end", "a")).toEqual(label("#123456"));
    expect(resolveTagColor(ix, "front_end", null)).toEqual(label("#123456"));
    expect(resolveTagColor(ix, "Front_end", "a")).toEqual(hue("Front_end"));
  });
  test("short hex is normalised", () => {
    const ix = buildTagColors([repo("a", { x: "#AbC" })]);
    expect(resolveTagColor(ix, "x", "a")).toEqual(label("#aabbcc"));
  });
  test("local repos always use the hue", () => {
    const ix = buildTagColors([repo("loc", { bug: "#ff0000" }, true), repo("a", { bug: "#00ff00" })]);
    expect(resolveTagColor(ix, "bug", "loc")).toEqual(hue("bug"));
  });
  test("repo without that label gives the hue, not another repo's colour", () => {
    const ix = buildTagColors([repo("a", { bug: "#ff0000" }), repo("b", {}), repo("c", null)]);
    expect(resolveTagColor(ix, "bug", "b")).toEqual(hue("bug"));
    expect(resolveTagColor(ix, "bug", "c")).toEqual(hue("bug"));
    expect(resolveTagColor(ix, "bug", "unknown")).toEqual(hue("bug"));
  });
  test("no repo: the majority colour", () => {
    const ix = buildTagColors([repo("a", { bug: "#00ff00" }), repo("b", { bug: "#ff0000" }), repo("c", { bug: "#ff0000" })]);
    expect(resolveTagColor(ix, "bug", null)).toEqual(label("#ff0000"));
  });
  test("no repo: a tie goes to config order", () => {
    const ix = buildTagColors([repo("a", { bug: "#00ff00" }), repo("b", { bug: "#ff0000" })]);
    expect(resolveTagColor(ix, "bug", null)).toEqual(label("#00ff00"));
    const ix2 = buildTagColors([repo("b", { bug: "#ff0000" }), repo("a", { bug: "#00ff00" })]);
    expect(resolveTagColor(ix2, "bug", null)).toEqual(label("#ff0000"));
  });
  test("no repo, no label anywhere: the hue", () => {
    const ix = buildTagColors([repo("a", { other: "#ff0000" }), repo("b", null)]);
    expect(resolveTagColor(ix, "bug", null)).toEqual(hue("bug"));
    expect(resolveTagColor(buildTagColors([]), "bug", null)).toEqual(hue("bug"));
  });
  test("local repos don't vote", () => {
    const ix = buildTagColors([
      repo("l1", { bug: "#ff0000" }, true),
      repo("l2", { bug: "#ff0000" }, true),
      repo("a", { bug: "#00ff00" }),
    ]);
    expect(resolveTagColor(ix, "bug", null)).toEqual(label("#00ff00"));
    const onlyLocal = buildTagColors([repo("l1", { bug: "#ff0000" }, true)]);
    expect(resolveTagColor(onlyLocal, "bug", null)).toEqual(hue("bug"));
  });
  test("unparseable colour falls back to the hue", () => {
    for (const bad of ["red", "", "#12"]) {
      const ix = buildTagColors([repo("a", { bug: bad })]);
      expect(resolveTagColor(ix, "bug", "a")).toEqual(hue("bug"));
      expect(resolveTagColor(ix, "bug", null)).toEqual(hue("bug"));
    }
    const ix = buildTagColors([repo("a", { bug: "red" }), repo("b", { bug: "#00ff00" })]);
    expect(resolveTagColor(ix, "bug", null)).toEqual(label("#00ff00"));
  });
});

function hsl(h: number, s: number, l: number): string {
  const a = s * Math.min(l, 1 - l);
  const f = (n: number) => {
    const k = (n + h / 30) % 12;
    const v = l - a * Math.max(-1, Math.min(k - 3, 9 - k, 1));
    return Math.round(v * 255)
      .toString(16)
      .padStart(2, "0");
  };
  return `#${f(0)}${f(8)}${f(4)}`;
}

describe("pillColors", () => {
  test("odd label colours still give readable pills", () => {
    const colors = ["#fff", "#FFFFFF", "#ffff00", "#000000", "#6699cc", "#d9534f", "#5cb85c", "#8e44ad", "#ad8d43"];
    for (let i = 0; i < 64; i++) colors.push(hsl((i * 360) / 64, 0.7, 0.5));
    for (const c of colors) {
      for (const theme of ["dark", "light"] as const) {
        const { bg, fg } = pillColors(c, theme);
        expect(bg).toMatch(/^#[0-9a-f]{6}$/);
        expect(fg).toMatch(/^#[0-9a-f]{6}$/);
        expect(contrast(fg, bg), `${c} ${theme}`).toBeGreaterThanOrEqual(4.5);
      }
    }
  });
  test("an unparseable colour throws rather than guessing", () => {
    expect(() => pillColors("red", "dark")).toThrow();
  });
});

describe("palette tokens", () => {
  test("palette tokens match the computed pill colours and pass contrast", () => {
    expect(TAG_BASE).toHaveLength(TAG_HUES);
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
      for (let n = 0; n < TAG_HUES; n++) {
        const want = pillColors(TAG_BASE[n], theme);
        const get = (part: string) => blocks[theme].match(new RegExp(`--tag-${n}-${part}:\\s*(#[0-9a-f]{6});`))?.[1];
        expect(get("bg"), `${theme} ${n} bg`).toBe(want.bg);
        expect(get("fg"), `${theme} ${n} fg`).toBe(want.fg);
        expect(contrast(want.fg, want.bg)).toBeGreaterThanOrEqual(4.5);
      }
    }
  });
});

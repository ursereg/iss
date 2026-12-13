// Tag colours (usability spec, "Tag colours"; Call 4; plan decisions 10 and 12).
// A tag takes its GitLab label's colour when the issue's repo knows one, the colour most
// remote repos give it when there is no repo, else a stable hue from its name. Pills are
// the colour tinted into the panel, with text pushed until it reads at 4.5:1 (WCAG AA).

// Structural, so the generated `RepoView` (with `label_colors`) fits as it is.
export interface LabelColor {
  color: string;
  text_color?: string | null;
}
export interface RepoColors {
  key: string;
  local: boolean;
  label_colors?: Record<string, LabelColor> | null;
}

export type TagColor = { kind: "label"; color: string } | { kind: "hue"; hue: number };

export type Theme = "dark" | "light";

export const TAG_HUES = 12;

// Base colours around the wheel, at the lightness and saturation of the existing accent tokens.
export const TAG_BASE: readonly string[] = [
  "#ef8a8a", // red
  "#eea46a", // orange
  "#e3c15a", // yellow
  "#b5cf5f", // lime
  "#79c97c", // green
  "#5fc9a8", // teal
  "#62c3d8", // cyan
  "#76a9ef", // blue
  "#8f93f0", // indigo
  "#b38cf0", // violet
  "#dc87dc", // magenta
  "#ec88b2", // pink
];

/** FNV-1a 32-bit over the tag's UTF-16 code units, reduced to a palette index. */
export function tagHue(tag: string): number {
  let h = 0x811c9dc5;
  for (let i = 0; i < tag.length; i++) {
    h ^= tag.charCodeAt(i);
    h = Math.imul(h, 0x01000193) >>> 0;
  }
  return h % TAG_HUES;
}

type Rgb = [r: number, g: number, b: number];

/** `#rgb` or `#rrggbb`, any case (surrounding blanks ignored); anything else null. */
export function parseHex(c: string): Rgb | null {
  const m = /^#([0-9a-f]{3}|[0-9a-f]{6})$/i.exec(c.trim());
  if (!m) return null;
  let h = m[1];
  if (h.length === 3) h = h[0] + h[0] + h[1] + h[1] + h[2] + h[2];
  return [Number.parseInt(h.slice(0, 2), 16), Number.parseInt(h.slice(2, 4), 16), Number.parseInt(h.slice(4, 6), 16)];
}

function toHex([r, g, b]: Rgb): string {
  return `#${[r, g, b].map((v) => v.toString(16).padStart(2, "0")).join("")}`;
}

function mustParse(c: string): Rgb {
  const rgb = parseHex(c);
  if (!rgb) throw new Error(`not a hex colour: ${JSON.stringify(c)}`);
  return rgb;
}

/** `#rrggbb` lower case, or null when unparseable. */
function normalise(c: string): string | null {
  const rgb = parseHex(c);
  return rgb ? toHex(rgb) : null;
}

function luminance([r, g, b]: Rgb): number {
  const lin = (v: number) => {
    const s = v / 255;
    return s <= 0.04045 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
  };
  return 0.2126 * lin(r) + 0.7152 * lin(g) + 0.0722 * lin(b);
}

/** WCAG 2.1 contrast ratio of two hex colours (1–21). */
export function contrast(a: string, b: string): number {
  const la = luminance(mustParse(a));
  const lb = luminance(mustParse(b));
  return (Math.max(la, lb) + 0.05) / (Math.min(la, lb) + 0.05);
}

/** `w` of `a` over `1 - w` of `b`, channels rounded. */
function mix(a: Rgb, b: Rgb, w: number): Rgb {
  return [0, 1, 2].map((i) => Math.round(a[i] * w + b[i] * (1 - w))) as Rgb;
}

// The tokens' `--panel` per theme.
export const PANEL = { dark: "#1e232c", light: "#ffffff" } as const;
const TINT = { dark: 0.28, light: 0.16 } as const;
const PUSH = { dark: "#ffffff", light: "#000000" } as const;

/**
 * Pill colours for a hex colour: an opaque tint of it on the panel, and text that starts at
 * the colour and moves in 10 % steps toward white (dark) or black (light) until 4.5:1.
 * GitLab's `text_color` is not used: it is made for the full-strength colour (decision 10).
 */
export function pillColors(color: string, theme: Theme): { bg: string; fg: string } {
  const c = mustParse(color);
  const bgRgb = mix(c, mustParse(PANEL[theme]), TINT[theme]);
  const bg = toHex(bgRgb);
  const target = mustParse(PUSH[theme]);
  let fg = toHex(c);
  for (let step = 1; step <= 10 && contrast(fg, bg) < 4.5; step++) {
    fg = toHex(mix(target, c, step / 10));
  }
  return { bg, fg };
}

export interface TagColorIndex {
  /** Repo key → tag → normalised colour; null for a local repo. */
  repos: Map<string, Map<string, string> | null>;
  /** Tag → the colour most non-local repos give it (ties: earliest in config order). */
  noRepo: Map<string, string>;
}

/** iss's `tagify`: a label's spaces become underscores. */
function tagOf(label: string): string {
  return label.replaceAll(" ", "_");
}

/** Index the repos' label colours; `repos` in config order. */
export function buildTagColors(repos: RepoColors[]): TagColorIndex {
  const byRepo = new Map<string, Map<string, string> | null>();
  // tag → colour → [votes, first repo index]
  const votes = new Map<string, Map<string, [number, number]>>();
  repos.forEach((r, i) => {
    if (r.local) {
      byRepo.set(r.key, null);
      return;
    }
    const tags = new Map<string, string>();
    for (const [name, lc] of Object.entries(r.label_colors ?? {})) {
      const color = normalise(lc.color ?? "");
      const tag = tagOf(name);
      if (color === null || tags.has(tag)) continue;
      tags.set(tag, color);
    }
    byRepo.set(r.key, tags);
    for (const [tag, color] of tags) {
      let forTag = votes.get(tag);
      if (!forTag) votes.set(tag, (forTag = new Map()));
      const v = forTag.get(color);
      if (v) v[0]++;
      else forTag.set(color, [1, i]);
    }
  });
  const noRepo = new Map<string, string>();
  for (const [tag, forTag] of votes) {
    let best: [string, number, number] | null = null;
    for (const [color, [n, first]] of forTag) {
      if (!best || n > best[1] || (n === best[1] && first < best[2])) best = [color, n, first];
    }
    if (best) noRepo.set(tag, best[0]);
  }
  return { repos: byRepo, noRepo };
}

/**
 * A tag's colour. With a repo, only that repo decides (a local or unknown repo, or one without
 * the label, gives the hue); without one, the majority colour across remote repos (Call 4).
 */
export function resolveTagColor(ix: TagColorIndex, tag: string, repo: string | null): TagColor {
  const color = repo === null ? ix.noRepo.get(tag) : ix.repos.get(repo)?.get(tag);
  return color ? { kind: "label", color } : { kind: "hue", hue: tagHue(tag) };
}

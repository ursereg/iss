// Browser-side settings (design 2.3, Decisions 7 and 8), pure: parsing and theme logic.
// The store in src/state/ persists them under SETTINGS_KEY; index.html's pre-paint
// script reads the same key, so its parsing must stay in step with parseSettings.

export type ThemeSetting = "system" | "dark" | "light";
export type Density = 20 | 22 | 26;

export type FontSize = 12 | 13 | 14;

export interface Settings {
  theme: ThemeSetting;
  density: Density;
  fontSize: FontSize;
  workspace: string | null;
  lastHeading: string | null;
}

export const SETTINGS_KEY = "iss.settings.v1";

export const DEFAULT_SETTINGS: Settings = {
  theme: "system",
  density: 22,
  fontSize: 12,
  workspace: null,
  lastHeading: null,
};

const THEMES: readonly ThemeSetting[] = ["system", "dark", "light"];
const DENSITIES: readonly Density[] = [20, 22, 26];
const FONT_SIZES: readonly FontSize[] = [12, 13, 14];

const stringOrNull = (v: unknown): string | null => (typeof v === "string" ? v : null);

/** Parse stored settings; each field that is missing or invalid falls back to its default. */
export function parseSettings(raw: string | null): Settings {
  let data: unknown;
  try {
    data = raw === null ? null : JSON.parse(raw);
  } catch {
    data = null;
  }
  if (typeof data !== "object" || data === null || Array.isArray(data)) {
    return { ...DEFAULT_SETTINGS };
  }
  const o = data as Record<string, unknown>;
  return {
    theme: THEMES.includes(o.theme as ThemeSetting) ? (o.theme as ThemeSetting) : DEFAULT_SETTINGS.theme,
    density: DENSITIES.includes(o.density as Density) ? (o.density as Density) : DEFAULT_SETTINGS.density,
    fontSize: FONT_SIZES.includes(o.fontSize as FontSize) ? (o.fontSize as FontSize) : DEFAULT_SETTINGS.fontSize,
    workspace: stringOrNull(o.workspace),
    lastHeading: stringOrNull(o.lastHeading),
  };
}

/**
 * The theme shown. `osDark` should be true unless the OS asks for light
 * (dark is the designed default when the OS states no preference).
 */
export function effectiveTheme(s: ThemeSetting, osDark: boolean): "dark" | "light" {
  if (s === "system") return osDark ? "dark" : "light";
  return s;
}

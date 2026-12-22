// Browser settings in a Solid signal, remembered under SETTINGS_KEY (design 2.3, Decision 8).
// An effect keeps <html data-theme data-density data-fs> current and follows the OS while theme is "system".
import { createEffect, createRoot, createSignal } from "solid-js";
import { SETTINGS_KEY, effectiveTheme, parseSettings, type Settings } from "../lib/settings";

const hasWindow = typeof window !== "undefined";

function readStored(): string | null {
  try {
    return hasWindow ? window.localStorage.getItem(SETTINGS_KEY) : null;
  } catch {
    return null;
  }
}

const [current, setCurrent] = createSignal<Settings>(parseSettings(readStored()));
// True unless the OS asks for light: dark is the designed default.
const [osDarkSignal, setOsDark] = createSignal(true);

export const settings = current;

export function setSettings(patch: Partial<Settings>): void {
  const next = { ...current(), ...patch };
  setCurrent(next);
  try {
    if (hasWindow) window.localStorage.setItem(SETTINGS_KEY, JSON.stringify(next));
  } catch {
    // not remembered
  }
}

/** The theme shown now. */
export const shownTheme = () => effectiveTheme(current().theme, osDarkSignal());

if (hasWindow) {
  const mq = window.matchMedia("(prefers-color-scheme: light)");
  setOsDark(!mq.matches);
  mq.addEventListener("change", (e) => setOsDark(!e.matches));
  createRoot(() => {
    createEffect(() => {
      const root = document.documentElement;
      root.dataset.theme = shownTheme();
      root.dataset.density = String(current().density);
      root.dataset.fs = String(current().fontSize);
    });
  });
}

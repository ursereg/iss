// Whether the user is working in the tab groups or in the dock: the last pointer press or focus
// inside `.groups` or `.dock` decides; anywhere else (top bar, status line, a menu) leaves it as
// it was. Read by the `?` overlay.
import { createSignal } from "solid-js";

type Area = "groups" | "dock";

const [area, setArea] = createSignal<Area>("groups");

export const focusArea = (): Area => area();

function track(e: Event): void {
  const t = e.target;
  if (!(t instanceof Element)) return;
  if (t.closest(".dock")) setArea("dock");
  else if (t.closest(".groups")) setArea("groups");
}

/** Listens on `document`; returns the uninstall function. */
export function installFocusArea(): () => void {
  document.addEventListener("pointerdown", track, true);
  document.addEventListener("focusin", track, true);
  return () => {
    document.removeEventListener("pointerdown", track, true);
    document.removeEventListener("focusin", track, true);
  };
}

// The search text of each all-issues tab (stage 4 Decision 19): kept per tab id while the page
// lives, not in the URL or storage, so an inactive tab (unmounted) gets its text back.
import { createSignal } from "solid-js";
import type { SearchHit } from "../api/types";

const [texts, setTexts] = createSignal<Record<string, string>>({});

export const searchText = (tabId: string): string => texts()[tabId] ?? "";

export function setSearchText(tabId: string, text: string): void {
  setTexts((all) => {
    if ((all[tabId] ?? "") === text) return all;
    const next = { ...all };
    if (text === "") delete next[tabId];
    else next[tabId] = text;
    return next;
  });
}

/** The note shown after a hit's title: the matched fields and the snippet; none for a title-only hit. */
export function hitNote(hit: SearchHit): string | undefined {
  if (!hit.snippet || (hit.fields.length === 1 && hit.fields[0] === "title")) return undefined;
  return `${hit.fields.join(", ")}: ${hit.snippet}`;
}

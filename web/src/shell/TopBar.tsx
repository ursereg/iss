// Top bar (design 2.4). Here: name, the focused tab's filter, theme toggle; Task 10 completes it.
import { createMemo } from "solid-js";
import { parseFilter } from "../lib/filter";
import { focusedTab, setFilter } from "../lib/layout";
import { toggledTheme } from "../lib/settings";
import { layoutStore } from "../state/layoutStore";
import { osDark, setSettings, settings, shownTheme } from "../state/settingsStore";

export function TopBar() {
  const tab = createMemo(() => focusedTab(layoutStore.layout()));
  const bad = createMemo(() => parseFilter(tab()?.filter ?? "").bad);

  return (
    <div class="topbar">
      <span class="brand">iss</span>
      <input
        id="filter"
        class="ctl filter"
        classList={{ bad: bad().length > 0 }}
        type="search"
        placeholder="filter…  (/)"
        autocomplete="off"
        spellcheck={false}
        aria-label="Filter the focused view"
        title={bad().length > 0 ? bad().map((b) => `${b.token}: ${b.reason}`).join("\n") : "Filter the focused view"}
        disabled={!tab()}
        value={tab()?.filter ?? ""}
        onInput={(e) => {
          const id = tab()?.id;
          const text = e.currentTarget.value;
          if (id) layoutStore.update((l) => setFilter(l, id, text));
        }}
      />
      <span class="spacer" />
      <button
        class="ctl"
        title="Switch theme"
        onClick={() => setSettings({ theme: toggledTheme(settings().theme, osDark()) })}
      >
        {shownTheme() === "dark" ? "light" : "dark"}
      </button>
    </div>
  );
}

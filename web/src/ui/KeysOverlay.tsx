// The `?` keys overlay (spec "Keys overlay", Call 5): a non-modal panel above the status line
// listing the keys of the focused view (or of the dock), grouped, from the action table. It never
// takes the focus, so the keys keep working while it is open, and it follows focus as it moves.
// Under the keys, what the marks and signs on the rows mean.
import { createMemo, For, Show, type JSX } from "solid-js";
import { useConfig } from "../data/queries";
import { overlayGroups } from "../lib/actions";
import { focusedTab } from "../lib/layout";
import { markChoice, pressedWorkspace } from "../lib/views";
import { focusArea } from "../state/focusArea";
import { layoutStore } from "../state/layoutStore";
import { settings } from "../state/settingsStore";
import { closeKeys, keysOpen, overlayScope } from "../state/overlay";
import "./overlay.css";

const SIGNS: { sign: () => JSX.Element; label: string }[] = [
  { sign: () => <span class="dot-todo" />, label: "on the TODO" },
  { sign: () => <span class="me-mark">@me</span>, label: "assigned to you" },
  { sign: () => "☑", label: "checklist items done / all" },
  { sign: () => <span class="bubble">◆</span>, label: "new comment" },
  { sign: () => <span class="prio">·</span>, label: "not pushed yet" },
  { sign: () => <span class="bubble">!</span>, label: "conflict (after the fields)" },
  { sign: () => <span class="prio">!–!!!</span>, label: "priority" },
];

export function KeysOverlay() {
  const config = useConfig();
  // The marks of the workspace in use: its columns, as the rows draw them.
  const marks = createMemo(() => {
    const view = focusedTab(layoutStore.layout())?.view ?? null;
    const all = config.data?.workspaces ?? [];
    const name = pressedWorkspace(config.data, settings().workspace, view);
    const columns = (all.find((w) => w.name === name) ?? all[0])?.columns ?? [];
    return columns.map((c) => markChoice(columns, c));
  });
  const groups = createMemo(() => overlayGroups(overlayScope(focusArea(), focusedTab(layoutStore.layout()))));
  return (
    <Show when={keysOpen()}>
      <div class="keys-overlay" role="dialog" aria-modal="false" aria-label="Keys">
        <div class="keys-head">
          <span class="keys-title">Keys</span>
          <button class="keys-x" title="Close (?)" aria-label="Close" onClick={closeKeys}>
            ×
          </button>
        </div>
        <div class="keys-groups">
          <For each={groups()}>
            {(g) => (
              <section class="keys-group" aria-label={g.title}>
                <h3>{g.title}</h3>
                <For each={g.items}>
                  {(it) => (
                    <div class="keys-line">
                      <kbd>{it.keys}</kbd> {it.label}
                    </div>
                  )}
                </For>
              </section>
            )}
          </For>
        </div>
        <section class="keys-group keys-legend" aria-label="Marks and signs">
          <h3>Marks and signs</h3>
          <div class="legend-items">
            <For each={marks()}>
              {(m) => (
                <span class="legend-item">
                  <span class="mark" classList={{ dashed: !!m.dashed }}>
                    {m.mark.trim()}
                  </span>{" "}
                  {m.label}
                </span>
              )}
            </For>
            <For each={SIGNS}>
              {(s) => (
                <span class="legend-item">
                  {s.sign()} {s.label}
                </span>
              )}
            </For>
          </div>
        </section>
      </div>
    </Show>
  );
}

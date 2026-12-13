// The `?` keys overlay (spec "Keys overlay", Call 5): a non-modal panel above the status line
// listing the keys of the focused view (or of the dock), grouped, from the action table. It never
// takes the focus, so the keys keep working while it is open, and it follows focus as it moves.
import { createMemo, For, Show } from "solid-js";
import { overlayGroups } from "../lib/actions";
import { focusedTab } from "../lib/layout";
import { focusArea } from "../state/focusArea";
import { layoutStore } from "../state/layoutStore";
import { closeKeys, keysOpen, overlayScope } from "../state/overlay";
import "./overlay.css";

export function KeysOverlay() {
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
      </div>
    </Show>
  );
}

// The status line: the main keys of the focused view (a hint that does not fit is left out whole)
// and `? all keys`, connection state while reconnecting, and the time of the last sync on the right.
import { createContext, For, Show, useContext, type Accessor } from "solid-js";
import { useServerState } from "../data/queries";
import type { StreamStatus } from "../data/events";
import { focusedTab } from "../lib/layout";
import { hints, type HintView } from "../lib/keys";
import { layoutStore } from "../state/layoutStore";
import { toggleKeys } from "../state/overlay";

export const StreamStatusContext = createContext<Accessor<StreamStatus>>((): StreamStatus => "live");

function hintView(): HintView {
  const t = focusedTab(layoutStore.layout());
  if (!t) return "none";
  if (t.view.kind === "project") return t.view.mode;
  return t.view.kind;
}

function syncTime(iso: string): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso;
  const now = new Date();
  const time = d.toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });
  return d.toDateString() === now.toDateString() ? time : `${d.toLocaleDateString()} ${time}`;
}

export function StatusLine() {
  const state = useServerState();
  const stream = useContext(StreamStatusContext);
  const last = () => state.data?.sync.last?.finished ?? null;

  return (
    <div class="status">
      <span class="hints">
        <For each={hints(hintView())}>
          {([key, label]) => (
            <span class="hint">
              <kbd>{key}</kbd> {label}
            </span>
          )}
        </For>
      </span>
      <button class="hint all-keys" title="All keys of this view" onClick={toggleKeys}>
        <kbd>?</kbd> all keys
      </button>
      <span class="spacer" />
      <Show when={stream() === "reconnecting"}>
        <span class="conn">reconnecting…</span>
      </Show>
      <Show when={state.data?.sync.running}>
        <span class="dim">syncing…</span>
      </Show>
      <Show when={last()}>{(t) => <span class="dim last-sync">last sync {syncTime(t())}</span>}</Show>
    </div>
  );
}

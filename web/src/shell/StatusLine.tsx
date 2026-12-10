// The status line (11 px): latest notice, key hints of the focused view, connection state while
// reconnecting, and the time of the last sync on the right.
import { createContext, createMemo, For, Show, useContext, type Accessor } from "solid-js";
import { notices } from "../data/notices";
import { useServerState } from "../data/queries";
import type { StreamStatus } from "../data/events";
import { focusedTab } from "../lib/layout";
import { hints, type HintView } from "../lib/keys";
import { layoutStore } from "../state/layoutStore";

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
  const notice = createMemo(() => notices().at(-1) ?? null);
  const last = () => state.data?.sync.last?.finished ?? null;

  return (
    <div class="status">
      <Show when={notice()}>
        {(n) => (
          <span class="notice" classList={{ error: n().kind === "error" }}>
            {n().text}
          </span>
        )}
      </Show>
      <span class="hints">
        <For each={hints(hintView())}>
          {([key, label]) => (
            <span class="hint">
              <kbd>{key}</kbd> {label}
            </span>
          )}
        </For>
      </span>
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

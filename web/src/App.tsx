// The page: config error banner, top bar, tab groups, dock, status line. While data loads the
// shell is drawn empty (no spinner).
import { createEffect, on, Show } from "solid-js";
import { useConfig, useServerState } from "./data/queries";
import { Dock } from "./shell/Dock";
import { StatusLine } from "./shell/StatusLine";
import { TabGroups } from "./shell/TabGroups";
import { TopBar } from "./shell/TopBar";
import { layoutStore } from "./state/layoutStore";

export default function App() {
  const config = useConfig();
  const state = useServerState();

  createEffect(
    on(
      () => config.data,
      (c) => {
        if (c) layoutStore.pruneScopes(c);
      },
    ),
  );

  return (
    <div class="app">
      <Show when={state.data?.config_error}>{(err) => <div class="config-error">{err()}</div>}</Show>
      <TopBar />
      <TabGroups />
      <Dock />
      <StatusLine />
    </div>
  );
}

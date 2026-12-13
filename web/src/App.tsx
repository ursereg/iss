// The page: config error banner, top bar, tab groups, dock, status line, and the dialogs reached
// from any view. While data loads the shell is drawn empty (no spinner).
import { useQueryClient } from "@tanstack/solid-query";
import { createEffect, on, onCleanup, Show } from "solid-js";
import { useConfig, useServerState } from "./data/queries";
import { undoLast } from "./data/undo";
import { openView } from "./lib/layout";
import { Dock } from "./shell/Dock";
import { StatusLine } from "./shell/StatusLine";
import { TabGroups } from "./shell/TabGroups";
import { TopBar } from "./shell/TopBar";
import { registerGlobal } from "./state/commands";
import { openNewIssue } from "./state/dialogs";
import { installFocusArea } from "./state/focusArea";
import { layoutStore } from "./state/layoutStore";
import { KeysOverlay } from "./ui/KeysOverlay";
import { NewIssueDialog } from "./ui/NewIssueDialog";
import { RowMenu } from "./ui/RowMenu";

export default function App() {
  const config = useConfig();
  const state = useServerState();
  const qc = useQueryClient();

  createEffect(
    on(
      () => config.data,
      (c) => {
        if (c) layoutStore.applyConfig(c);
      },
    ),
  );

  const off = [
    registerGlobal("new", openNewIssue),
    registerGlobal("undo", () => void undoLast(qc)),
    installFocusArea(),
  ];
  onCleanup(() => off.forEach((f) => f()));

  return (
    <div class="app">
      <Show when={state.data?.config_error}>
        {(err) => (
          <div class="config-error">
            {err()}{" "}
            <button class="ctl" onClick={() => layoutStore.update((l) => openView(l, { kind: "config" }))}>
              config files
            </button>
          </div>
        )}
      </Show>
      <TopBar />
      <TabGroups />
      <Dock />
      <StatusLine />
      <KeysOverlay />
      <NewIssueDialog />
      <RowMenu />
    </div>
  );
}

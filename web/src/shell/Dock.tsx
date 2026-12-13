// The bottom dock (design 2.4): one tab strip, resizable from its top border, hideable (Ctrl+J).
// Hidden, it keeps its strip so a tab click brings it back.
import { createMemo, For, Match, Show, Switch } from "solid-js";
import { ConflictsPanel } from "../dock/ConflictsPanel";
import { LabelsPanel } from "../dock/LabelsPanel";
import { LogPanel } from "../dock/LogPanel";
import { Preview } from "../dock/Preview";
import { SyncPanel } from "../dock/SyncPanel";
import { useIssues, useServerState } from "../data/queries";
import { tip } from "../lib/actions";
import { setDock, type DockTab } from "../lib/layout";
import { layoutStore } from "../state/layoutStore";
import { Splitter } from "./Splitter";

// `cmd`: the action whose key shows in the tab's tooltip ("Log (L)").
const TABS: { id: DockTab; name: string; cmd: string }[] = [
  { id: "preview", name: "Preview", cmd: "dockPreview" },
  { id: "log", name: "Log", cmd: "dockLog" },
  { id: "sync", name: "Sync", cmd: "dockSync" },
  { id: "conflicts", name: "Conflicts", cmd: "dockConflicts" },
  { id: "labels", name: "Labels", cmd: "dockLabels" },
];

export function Dock() {
  const issues = useIssues();
  const state = useServerState();
  const syncing = () => state.data?.sync.running === true;
  const dock = () => layoutStore.layout().dock;
  const conflicts = createMemo(() => (issues.data?.issues ?? []).filter((s) => s.conflict).length);
  let startHeight = 0;

  const pick = (tab: DockTab) =>
    layoutStore.update((l) => setDock(l, l.dock.open && l.dock.tab === tab ? {} : { tab, open: true }));

  return (
    <div class="dock" classList={{ open: dock().open }}>
      <Show when={dock().open}>
        <Splitter
          dir="h"
          label="Resize dock"
          onStart={() => (startHeight = dock().height)}
          onMove={(dy) => layoutStore.update((l) => setDock(l, { height: startHeight - dy }))}
        />
      </Show>
      <div class="dock-strip" role="tablist">
        <For each={TABS}>
          {(t) => (
            <button
              class="dock-tab"
              classList={{ active: dock().open && dock().tab === t.id }}
              role="tab"
              aria-selected={dock().open && dock().tab === t.id}
              title={tip(t.name, t.cmd)}
              onClick={() => pick(t.id)}
            >
              {t.name}
              <Show when={t.id === "sync" && syncing()}>
                {" "}
                <span class="dim" title="Sync running">
                  ●
                </span>
              </Show>
              <Show when={t.id === "conflicts" && conflicts() > 0}>
                {" "}
                <span class="bubble">{conflicts()}</span>
              </Show>
            </button>
          )}
        </For>
        <span class="spacer" />
        <button
          class="dock-tab"
          title={tip(dock().open ? "Hide the dock" : "Show the dock", "toggleDock")}
          aria-label={dock().open ? "Hide the dock" : "Show the dock"}
          onClick={() => layoutStore.update((l) => setDock(l, { open: !l.dock.open }))}
        >
          {dock().open ? "▾" : "▴"}
        </button>
      </div>
      <Show when={dock().open}>
        <div class="dock-body" style={{ height: `${dock().height}px` }}>
          <Switch>
            <Match when={dock().tab === "preview"}>
              <Preview />
            </Match>
            <Match when={dock().tab === "log"}>
              <LogPanel />
            </Match>
            <Match when={dock().tab === "sync"}>
              <SyncPanel />
            </Match>
            <Match when={dock().tab === "conflicts"}>
              <ConflictsPanel />
            </Match>
            <Match when={dock().tab === "labels"}>
              <LabelsPanel />
            </Match>
          </Switch>
        </div>
      </Show>
    </div>
  );
}

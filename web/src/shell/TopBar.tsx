// Top bar (design 2.4), left to right: name, workspace switch, find box, New / Undo / ?, the notice
// slot, remote states, edits to push, list edits waiting, Pull / Sync (with the options of Dock: Sync)
// and the settings menu.
import { DropdownMenu } from "@kobalte/core/dropdown-menu";
import { useQueryClient } from "@tanstack/solid-query";
import { createMemo, createSignal, For, Show } from "solid-js";
import { applyListEdits, startSync } from "../data/mutations";
import { useConfig, useIssueMap, useIssues, useServerState } from "../data/queries";
import { previewUndo, undoLast } from "../data/undo";
import { tip } from "../lib/actions";
import { focusedTab, replaceView } from "../lib/layout";
import type { Density, FontSize, ThemeSetting } from "../lib/settings";
import { pressedWorkspace, rescope } from "../lib/views";
import { openNewIssue } from "../state/dialogs";
import { showDock } from "../state/dockFocus";
import { layoutStore } from "../state/layoutStore";
import { keysOpen, toggleKeys } from "../state/overlay";
import { setSearchText } from "../state/searchStore";
import { setSettings, settings } from "../state/settingsStore";
import { syncOptionsText, syncRequest } from "../state/syncOptions";
import { Notices } from "./Notices";
import { RemoteStates } from "./RemoteStates";
import { SearchBox } from "./SearchBox";
import "./topbar.css";

const THEMES: ThemeSetting[] = ["system", "dark", "light"];
const DENSITIES: Density[] = [20, 22, 26];
const FONT_SIZES: FontSize[] = [12, 13, 14];

function SettingsMenu() {
  return (
    <DropdownMenu placement="bottom-end" gutter={2}>
      <DropdownMenu.Trigger class="ctl" title="Settings" aria-label="Settings">
        ⋯
      </DropdownMenu.Trigger>
      <DropdownMenu.Portal>
        <DropdownMenu.Content class="kmenu">
          <DropdownMenu.Group>
            <DropdownMenu.GroupLabel class="kmenu-label">theme</DropdownMenu.GroupLabel>
            <DropdownMenu.RadioGroup
              value={settings().theme}
              onChange={(v) => setSettings({ theme: v as ThemeSetting })}
            >
              <For each={THEMES}>
                {(t) => (
                  <DropdownMenu.RadioItem class="kmenu-item" value={t} closeOnSelect={false}>
                    <DropdownMenu.ItemIndicator class="kmenu-check" forceMount>
                      {settings().theme === t ? "•" : ""}
                    </DropdownMenu.ItemIndicator>
                    {t}
                  </DropdownMenu.RadioItem>
                )}
              </For>
            </DropdownMenu.RadioGroup>
          </DropdownMenu.Group>
          <DropdownMenu.Separator class="kmenu-sep" />
          <DropdownMenu.Group>
            <DropdownMenu.GroupLabel class="kmenu-label">row height</DropdownMenu.GroupLabel>
            <DropdownMenu.RadioGroup
              value={String(settings().density)}
              onChange={(v) => setSettings({ density: Number(v) as Density })}
            >
              <For each={DENSITIES}>
                {(d) => (
                  <DropdownMenu.RadioItem class="kmenu-item" value={String(d)} closeOnSelect={false}>
                    <DropdownMenu.ItemIndicator class="kmenu-check" forceMount>
                      {settings().density === d ? "•" : ""}
                    </DropdownMenu.ItemIndicator>
                    {d} px
                  </DropdownMenu.RadioItem>
                )}
              </For>
            </DropdownMenu.RadioGroup>
          </DropdownMenu.Group>
          <DropdownMenu.Separator class="kmenu-sep" />
          <DropdownMenu.Group>
            <DropdownMenu.GroupLabel class="kmenu-label">text size</DropdownMenu.GroupLabel>
            <DropdownMenu.RadioGroup
              value={String(settings().fontSize)}
              onChange={(v) => setSettings({ fontSize: Number(v) as FontSize })}
            >
              <For each={FONT_SIZES}>
                {(f) => (
                  <DropdownMenu.RadioItem class="kmenu-item" value={String(f)} closeOnSelect={false}>
                    <DropdownMenu.ItemIndicator class="kmenu-check" forceMount>
                      {settings().fontSize === f ? "•" : ""}
                    </DropdownMenu.ItemIndicator>
                    {f} px text
                  </DropdownMenu.RadioItem>
                )}
              </For>
            </DropdownMenu.RadioGroup>
          </DropdownMenu.Group>
        </DropdownMenu.Content>
      </DropdownMenu.Portal>
    </DropdownMenu>
  );
}

/** Undo (usability spec Call 6): the tooltip says what Ctrl+Z would undo, filled on hover (one
 *  log fetch). `aria-disabled`, not `disabled`, so hovering keeps refreshing it. */
function UndoButton() {
  const qc = useQueryClient();
  const issueMap = useIssueMap();
  const refOf = (a: string) => issueMap().get(a)?.short_ref ?? a.replace(/^[^:]*:/, "");
  const [preview, setPreview] = createSignal<{ can: boolean; text: string } | null>(null);
  let asked = 0;
  const hover = async () => {
    const n = ++asked;
    const p = await previewUndo(refOf);
    if (n === asked) setPreview(p);
  };
  return (
    <button
      class="ctl"
      aria-label="Undo"
      aria-disabled={preview()?.can === false}
      title={preview() ? tip(preview()?.text ?? "", "undo") : tip("Undo your last operation", "undo")}
      onPointerEnter={() => void hover()}
      onClick={() => {
        void undoLast(qc).then(() => setPreview(null));
      }}
    >
      Undo
    </button>
  );
}

export function TopBar() {
  const qc = useQueryClient();
  const config = useConfig();
  const state = useServerState();
  const issues = useIssues();

  const tab = createMemo(() => focusedTab(layoutStore.layout()));

  const workspaces = () => config.data?.workspaces ?? [];
  const pressedWs = () => pressedWorkspace(config.data, settings().workspace, tab()?.view ?? null);
  /** The focused project view shows the workspace, and new views start with it. */
  const pickWorkspace = (ws: string) => {
    setSettings({ workspace: ws });
    const t = tab();
    const view = t && rescope(t.view, ws);
    if (!t || !view) return;
    layoutStore.update((l) => replaceView(l, t.id, view));
    // A view of that workspace already open elsewhere is focused instead: this tab keeps its search.
    if (layoutStore.layout().tabs[t.id]?.view === view) setSearchText(t.id, "");
  };

  const toPush = createMemo(() => (issues.data?.issues ?? []).filter((s) => !s.local && s.unpushed.length > 0));
  const pending = () => state.data?.pending ?? 0;
  const sync = () => state.data?.sync;
  const running = () => sync()?.running ?? false;
  const withOptions = (text: string) => (syncOptionsText() ? `${text}\nOptions: ${syncOptionsText()}` : text);
  // The full progress lives in Dock: Sync; this is a link to it (stage 4 Decision 15).
  const progress = () => {
    const p = sync()?.progress;
    return p ? `syncing ${p.done}/${p.total}` : "syncing";
  };

  return (
    <div class="topbar">
      <span class="brand">iss</span>
      <Show when={workspaces().length > 0}>
        <span class="seg" role="group" aria-label="Workspace">
          <For each={workspaces()}>
            {(w) => (
              <button
                class="ctl"
                aria-pressed={pressedWs() === w.name}
                title={
                  tab()?.view.kind === "project"
                    ? `Show workspace ${w.name} in the focused view; new views start with it too`
                    : `Workspace ${w.name}: new views start with it`
                }
                onClick={() => pickWorkspace(w.name)}
              >
                {w.name}
              </button>
            )}
          </For>
        </span>
      </Show>
      <SearchBox />
      <button class="ctl" title={tip("New issue", "new")} onClick={openNewIssue}>
        New
      </button>
      <UndoButton />
      <button class="ctl" aria-label="Keys" aria-pressed={keysOpen()} title={tip("Keys", "keysHelp")} onClick={toggleKeys}>
        ?
      </button>
      <Notices />
      <RemoteStates remotes={state.data?.remotes ?? []} />
      <Show when={toPush().length > 0}>
        <span class="to-push" title={toPush().map((s) => `${s.short_ref}: ${s.unpushed.join(", ")}`).join("\n")}>
          {toPush().length} to push
        </span>
      </Show>
      <Show when={pending() > 0}>
        <span class="list-edits">
          {pending()} list {pending() === 1 ? "edit" : "edits"} waiting ·{" "}
          <button
            class="ctl"
            title="Apply the edits made by hand in TODO.md and BOARD.md"
            onClick={() => void applyListEdits(qc)}
          >
            Apply
          </button>
        </span>
      </Show>
      <Show when={running()}>
        <button
          class="ctl dim sync-progress"
          title={sync()?.progress ? `${sync()?.progress?.phase}: show in Dock: Sync` : "Show in Dock: Sync"}
          onClick={() => showDock("sync")}
        >
          {progress()}
        </button>
      </Show>
      {/* Options set in the dock change what these two do, so they are named here. */}
      <Show when={syncOptionsText()}>
        <button
          class="ctl sync-options"
          title={`Pull and Sync run with: ${syncOptionsText()}. Change it in Dock: Sync`}
          onClick={() => showDock("sync")}
        >
          {syncOptionsText()}
        </button>
      </Show>
      <button
        class="ctl"
        disabled={running()}
        title={withOptions("Fetch from the remotes, push nothing")}
        onClick={() => void startSync(qc, syncRequest(false))}
      >
        Pull
      </button>
      <button
        class="ctl primary"
        disabled={running()}
        title={withOptions("Fetch from the remotes and push local edits")}
        onClick={() => void startSync(qc, syncRequest(true))}
      >
        Sync
      </button>
      <SettingsMenu />
    </div>
  );
}

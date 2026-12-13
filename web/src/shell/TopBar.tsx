// Top bar (design 2.4), left to right: name, workspace switch, go-to, filter of the focused tab,
// New / Search / Undo / ?, remote states, edits to push, list edits waiting, Pull / Sync, theme toggle and settings menu.
import { DropdownMenu } from "@kobalte/core/dropdown-menu";
import { useQueryClient } from "@tanstack/solid-query";
import { createMemo, createSignal, For, Show } from "solid-js";
import { applyListEdits, startSync } from "../data/mutations";
import { useConfig, useIssueMap, useIssues, useServerState } from "../data/queries";
import { previewUndo, undoLast } from "../data/undo";
import { tip } from "../lib/actions";
import { parseFilter } from "../lib/filter";
import { focusedTab, setFilter } from "../lib/layout";
import { toggledTheme, type Density, type ThemeSetting } from "../lib/settings";
import { selectedWorkspace } from "../lib/views";
import { runCommand } from "../state/commands";
import { openNewIssue } from "../state/dialogs";
import { showDock } from "../state/dockFocus";
import { layoutStore } from "../state/layoutStore";
import { keysOpen, toggleKeys } from "../state/overlay";
import { osDark, setSettings, settings, shownTheme } from "../state/settingsStore";
import { GoTo } from "./GoTo";
import { RemoteStates } from "./RemoteStates";
import "./topbar.css";

const THEMES: ThemeSetting[] = ["system", "dark", "light"];
const DENSITIES: Density[] = [20, 22, 26];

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
  const bad = createMemo(() => parseFilter(tab()?.filter ?? "").bad);

  const workspaces = () => config.data?.workspaces ?? [];
  const selectedWs = () => selectedWorkspace(config.data, settings().workspace);

  const toPush = createMemo(() => (issues.data?.issues ?? []).filter((s) => !s.local && s.unpushed.length > 0));
  const pending = () => state.data?.pending ?? 0;
  const sync = () => state.data?.sync;
  const running = () => sync()?.running ?? false;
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
                aria-pressed={selectedWs() === w.name}
                title={`Workspace ${w.name}: default scope of new project views`}
                onClick={() => setSettings({ workspace: w.name })}
              >
                {w.name}
              </button>
            )}
          </For>
        </span>
      </Show>
      <GoTo />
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
      <button class="ctl" title={tip("New issue", "new")} onClick={openNewIssue}>
        New
      </button>
      <button class="ctl" title={tip("Search all issues", "search")} onClick={() => runCommand("search")}>
        Search
      </button>
      <UndoButton />
      <button class="ctl" aria-label="Keys" aria-pressed={keysOpen()} title={tip("Keys", "keysHelp")} onClick={toggleKeys}>
        ?
      </button>
      <span class="spacer" />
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
      <button
        class="ctl"
        disabled={running()}
        title="Fetch from the remotes, push nothing"
        onClick={() => void startSync(qc, { push: false, dry_run: false, all_closed: false })}
      >
        Pull
      </button>
      <button
        class="ctl"
        disabled={running()}
        title="Fetch from the remotes and push local edits"
        onClick={() => void startSync(qc, { push: true, dry_run: false, all_closed: false })}
      >
        Sync
      </button>
      <button
        class="ctl"
        title="Switch theme"
        onClick={() => setSettings({ theme: toggledTheme(settings().theme, osDark()) })}
      >
        {shownTheme() === "dark" ? "light" : "dark"}
      </button>
      <SettingsMenu />
    </div>
  );
}

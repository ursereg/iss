// The description (design 2.5; stage 4 Decisions 5 and 24): markdown source, preview, or both side
// by side (the default, remembered in the browser). Written after a pause in typing, on blur and
// when the editor unmounts (useEditor); the typed text stays as typed while the server stores it
// trimmed (Review Focus 2). `#desc-<tabId>` is what `Enter` focuses. Issue text reaches innerHTML
// only through renderDescription (DescriptionHtml); its checklist boxes tick the stored description,
// so they are disabled while the field holds text the file doesn't.
import { For, Show, createEffect, createSignal, on } from "solid-js";
import { DescriptionHtml } from "../../ui/DescriptionHtml";
import { BothVersions } from "./BothVersions";
import { DESC_MODES, DESC_MODE_KEY, parseDescMode, type DescMode } from "./description";
import type { Editor } from "./useEditor";
import "./description.css";

const LABELS: Record<DescMode, string> = { source: "Source", preview: "Preview", side: "Side" };

function storedMode(): DescMode {
  try {
    return parseDescMode(window.localStorage.getItem(DESC_MODE_KEY));
  } catch {
    return "side"; // localStorage can throw when blocked
  }
}

const [mode, setModeSignal] = createSignal<DescMode>(typeof window === "undefined" ? "side" : storedMode());

function setMode(m: DescMode): void {
  setModeSignal(m);
  try {
    window.localStorage.setItem(DESC_MODE_KEY, m);
  } catch {
    // not remembered; the mode still applies
  }
}

export function DescriptionPane(props: { ed: Editor }) {
  const ed = props.ed;
  const id = `desc-${ed.tabId}`;
  const text = () => String(ed.value("description") ?? "");
  const clash = () => ed.clash("description");
  // The server stores the text trimmed, and a saved draft can stay as typed: compare trimmed, and
  // render the stored description when they agree, so the boxes' lines are the file's.
  const unsaved = () => {
    const issue = ed.issue();
    return !issue || !!clash() || ed.busy() || text().trim() !== issue.description.trim();
  };
  const shown = () => (unsaved() ? text() : (ed.issue()?.description ?? ""));

  // "saved" once a write of this editor has finished, "saving…" while one runs.
  const [didSave, setDidSave] = createSignal(false);
  createEffect(on(ed.busy, (b, prev) => prev && !b && setDidSave(true), { defer: true }));

  return (
    <section class="ed-desc" aria-label="description" data-mode={mode()}>
      <div class="row desc-bar">
        <div class="desc-modes" role="group" aria-label="description mode">
          <For each={DESC_MODES}>
            {(m) => (
              <button
                class="ctl"
                classList={{ on: mode() === m }}
                aria-pressed={mode() === m}
                onMouseDown={(e) => e.preventDefault()}
                onClick={() => setMode(m)}
              >
                {LABELS[m]}
              </button>
            )}
          </For>
        </div>
        <span class="desc-hint dim">{ed.busy() ? "saving…" : didSave() ? "saved" : ""}</span>
      </div>
      <Show when={clash()}>
        {(c) => <BothVersions field="description" clash={c()} onChoose={(pick) => ed.choose("description", pick)} />}
      </Show>
      <div class="desc-panes">
        <Show when={mode() !== "preview"}>
          <textarea
            class="mono desc-source"
            classList={{ "ed-draft": !!clash() }}
            id={id}
            value={text()}
            spellcheck={false}
            aria-label="description source"
            onInput={(e) => ed.edit("description", e.currentTarget.value)}
            onBlur={() => ed.leave("description")}
          />
        </Show>
        <Show when={mode() !== "source"}>
          <div class="desc-preview" id={mode() === "preview" ? id : undefined} tabIndex={mode() === "preview" ? -1 : undefined}>
            <Show when={text().trim() !== ""} fallback={<div class="row dim">No description.</div>}>
              <DescriptionHtml src={shown()} issue={ed.issue()} disabled={unsaved() ? "save or discard first" : undefined} />
            </Show>
          </div>
        </Show>
      </div>
    </section>
  );
}

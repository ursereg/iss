// A field that changed on disk while it was being typed (design 2.5): both versions, as text, and
// the choice. The description shows the file's text → mine as a line diff.
import { For, Show } from "solid-js";
import type { Clash, EditField, Value } from "../../lib/editorDraft";
import { lineDiff } from "../../lib/diff";

function shown(v: Value): string {
  if (Array.isArray(v)) return v.map((t) => `#${t}`).join(" ");
  if (v === null || v === "") return "—";
  return String(v);
}

export function BothVersions(props: { field: EditField; clash: Clash; onChoose(pick: "mine" | "theirs"): void }) {
  return (
    <div class="both-versions" role="group" aria-label={`${props.field}: both versions`}>
      <div class="row bv-head">
        <span class="prio">Changed on disk while you typed</span>
        <span class="dim">{props.field}</span>
        <button class="ctl" onMouseDown={(e) => e.preventDefault()} onClick={() => props.onChoose("mine")}>
          Keep mine
        </button>
        <button class="ctl" onMouseDown={(e) => e.preventDefault()} onClick={() => props.onChoose("theirs")}>
          Take the file's
        </button>
      </div>
      <Show
        when={props.field === "description"}
        fallback={
          <>
            <div class="row bv-line">
              <span class="dim bv-who">mine</span>
              <span class="bv-text">{shown(props.clash.mine)}</span>
            </div>
            <div class="row bv-line">
              <span class="dim bv-who">file</span>
              <span class="bv-text">{shown(props.clash.theirs)}</span>
            </div>
          </>
        }
      >
        <div class="bv-diff mono">
          <For each={lineDiff(String(props.clash.theirs ?? ""), String(props.clash.mine ?? ""))}>
            {(l) => (
              <div class={`bv-${l.op}`}>
                {l.op === "add" ? "+ " : l.op === "del" ? "- " : "  "}
                {l.text}
              </div>
            )}
          </For>
        </div>
      </Show>
    </div>
  );
}

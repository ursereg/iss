// Checklist progress on a row and the unfolded panel of its items (checklists spec). The progress is
// a `done/total` button after the title; the panel reads the full issue, so a tick carries the
// revision it was read from (Decision 4) and goes through `tickItem` (Decision 5).
import { useQueryClient } from "@tanstack/solid-query";
import { createMemo, createSignal, For, Match, Switch } from "solid-js";
import { tickItem } from "../data/checklist";
import { useIssue } from "../data/queries";
import { tip } from "../lib/actions";
import { parseChecklist } from "../lib/checklist";
import { renderInline } from "../lib/markdown";
import "./checklist.css";

const stop = (e: Event) => e.stopPropagation();

export function ChecklistProgress(props: { counts: [number, number]; open: boolean; onToggle(): void }) {
  return (
    <button
      type="button"
      class="checklist-progress"
      classList={{ done: props.counts[0] === props.counts[1], open: props.open }}
      aria-expanded={props.open}
      title={tip("Checklist", "checklist")}
      onPointerDown={stop}
      onMouseDown={stop}
      onDblClick={stop}
      onClick={(e) => {
        e.stopPropagation();
        props.onToggle();
      }}
    >
      {`${props.counts[0]}/${props.counts[1]}`}
    </button>
  );
}

export function ChecklistPanel(props: { address: string; onClose(): void }) {
  const qc = useQueryClient();
  const query = useIssue(() => props.address);
  const items = createMemo(() => (query.data ? parseChecklist(query.data.description) : []));
  const [busy, setBusy] = createSignal(false);
  const [stale, setStale] = createSignal(false);

  async function tick(line: number, box: HTMLInputElement, checked: boolean) {
    // The box shows the issue as read until the write answers; the cache then re-renders it.
    box.checked = checked;
    const issue = query.data;
    if (!issue || busy()) return;
    setBusy(true);
    setStale(false);
    try {
      setStale((await tickItem(qc, issue, line)) === "stale");
    } finally {
      setBusy(false);
    }
  }

  return (
    <div
      class="checklist-panel"
      role="group"
      aria-label="Checklist"
      onPointerDown={stop}
      onMouseDown={stop}
      onClick={stop}
      onDblClick={stop}
      onKeyDown={(e) => {
        if (e.key === "Escape") {
          e.stopPropagation();
          e.preventDefault();
          props.onClose();
        }
      }}
    >
      <Switch>
        <Match when={!query.data}>
          <div class="checklist-line">{query.isError ? "could not load the issue" : "loading…"}</div>
        </Match>
        <Match when={items().length === 0}>
          <div class="checklist-line">no checklist any more</div>
        </Match>
        <Match when={true}>
          <For each={items()}>
            {(it) => (
              <label class="checklist-item" style={{ "padding-left": `${it.depth * 1.25}em` }}>
                <input
                  type="checkbox"
                  checked={it.checked}
                  disabled={busy()}
                  onChange={(e) => void tick(it.line, e.currentTarget, it.checked)}
                />
                <span class="checklist-text" innerHTML={renderInline(it.text)} />
              </label>
            )}
          </For>
        </Match>
      </Switch>
      {stale() && <div class="checklist-note">changed elsewhere — reloaded, nothing ticked</div>}
    </div>
  );
}

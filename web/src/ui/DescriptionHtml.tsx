// A rendered issue description with real boxes for its checklist items (checklists spec): which
// items get one is `parseChecklist`'s rule (so a box's line is the line `tickItem` flips), and a
// click goes through `tickItem` (revision-checked; Log, Ctrl+Z, refused and reloaded when stale).
// The HTML comes only from `renderDescription` (raw HTML off, boxes made by the app).
import { useQueryClient } from "@tanstack/solid-query";
import { Show, createMemo, createSignal } from "solid-js";
import type { IssueFull } from "../api/types";
import { tickItem } from "../data/checklist";
import { parseChecklist } from "../lib/checklist";
import { renderDescription } from "../lib/markdown";

export function DescriptionHtml(props: {
  /** The text to render: the description, or its start `offset` lines in. */
  src: string;
  offset?: number;
  /** The issue the boxes tick; its description is what the item lines refer to. */
  issue: IssueFull | undefined;
  /** When set, every box is disabled with this title. */
  disabled?: string;
  class?: string;
  classList?: Record<string, boolean>;
}) {
  const qc = useQueryClient();
  const [busy, setBusy] = createSignal(false);
  const [stale, setStale] = createSignal(false);
  // markdown-it and the excerpt break lines at a lone "\r", `parseChecklist` doesn't: no boxes then.
  const items = createMemo(() => {
    const d = props.issue?.description;
    return d && !/\r(?!\n)/.test(d) ? parseChecklist(d) : [];
  });
  const html = createMemo(() =>
    renderDescription(props.src, items(), { offset: props.offset, disabled: busy() ? "saving…" : props.disabled }),
  );

  async function onClick(e: MouseEvent) {
    const box = e.target;
    if (!(box instanceof HTMLInputElement) || !box.classList.contains("md-task")) return;
    // The box keeps showing the issue as read; the cache re-renders it once the write answers.
    e.preventDefault();
    const issue = props.issue;
    if (!issue || busy() || props.disabled !== undefined) return;
    setBusy(true);
    setStale(false);
    try {
      setStale((await tickItem(qc, issue, Number(box.dataset.line))) === "stale");
    } finally {
      setBusy(false);
    }
  }

  return (
    <>
      <div class={`pv-md ${props.class ?? ""}`} classList={props.classList} innerHTML={html()} onClick={(e) => void onClick(e)} />
      <Show when={stale()}>
        <div class="row dim md-task-note">changed elsewhere — reloaded, nothing ticked</div>
      </Show>
    </>
  );
}

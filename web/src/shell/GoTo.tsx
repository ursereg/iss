// Go-to box (design 2.4, key `g`): an address, a short ref or a pasted GitLab URL. One match opens
// the issue tab; several open a list to pick from; none says so in the status line.
import { Popover } from "@kobalte/core/popover";
import { createSignal, For } from "solid-js";
import * as api from "../api/client";
import { notify } from "../data/notices";
import { openView } from "../lib/layout";
import { layoutStore } from "../state/layoutStore";

function openIssue(address: string): void {
  layoutStore.update((l) => openView(l, { kind: "issue", address }));
}

export function GoTo() {
  const [text, setText] = createSignal("");
  const [candidates, setCandidates] = createSignal<string[]>([]);
  const [busy, setBusy] = createSignal(false);
  let input!: HTMLInputElement;

  const done = (address: string) => {
    setCandidates([]);
    setText("");
    input.blur();
    openIssue(address);
  };

  const go = async () => {
    const q = text().trim();
    if (!q || busy()) return;
    setBusy(true);
    try {
      const r = await api.resolve(q);
      if (r.address) done(r.address);
      else if (r.candidates.length === 1) done(r.candidates[0]);
      else if (r.candidates.length > 1) setCandidates(r.candidates);
      else notify(`no issue ${q}`);
    } catch (e) {
      if (e instanceof api.ApiError && e.status === 404) notify(`no issue ${q}`);
      else notify(e instanceof Error ? e.message : String(e), "error");
    } finally {
      setBusy(false);
    }
  };

  return (
    <Popover
      open={candidates().length > 0}
      onOpenChange={(open) => {
        if (!open) setCandidates([]);
      }}
      placement="bottom-start"
      gutter={2}
    >
      <Popover.Anchor as="span" class="goto-anchor">
        <input
          ref={input}
          id="goto"
          class="ctl goto"
          type="search"
          placeholder="go to…  (g)"
          autocomplete="off"
          spellcheck={false}
          aria-label="Go to an issue: address, short ref or GitLab URL"
          title="Go to an issue: address, short ref or GitLab URL"
          value={text()}
          onInput={(e) => setText(e.currentTarget.value)}
          onKeyDown={(e) => {
            if (e.key === "Enter" && !e.isComposing) {
              e.preventDefault();
              void go();
            }
          }}
        />
      </Popover.Anchor>
      <Popover.Portal>
        <Popover.Content class="kmenu" aria-label="Matching issues">
          <For each={candidates()}>
            {(a) => (
              <button class="kmenu-item" onClick={() => done(a)}>
                {a}
              </button>
            )}
          </For>
        </Popover.Content>
      </Popover.Portal>
    </Popover>
  );
}

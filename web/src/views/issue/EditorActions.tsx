// The editor's actions at the end of the fields row (design 2.5; stage 4 Decision 7): Delete, only
// for local issues and new ones not yet in GitLab, behind an inline confirmation (no modal) that
// says what goes with the file. Undoable with Ctrl+Z or from the Log.
import { useQueryClient } from "@tanstack/solid-query";
import { Show, createSignal } from "solid-js";
import { deleteIssue } from "../../data/mutations";
import { notify } from "../../data/notices";
import { useTodo } from "../../data/queries";
import { closeTabById } from "../../shell/TabStrip";
import { canDelete, deletePrompt, todoLinesOf } from "./issueExtras";
import type { Editor } from "./useEditor";

export function EditorActions(props: { ed: Editor }) {
  const qc = useQueryClient();
  const todo = useTodo();
  const ed = props.ed;
  const [confirming, setConfirming] = createSignal(false);
  const [busy, setBusy] = createSignal(false);

  const remove = async () => {
    const issue = ed.issue();
    if (!issue || busy()) return;
    setBusy(true);
    const r = await deleteIssue(qc, ed.address());
    setBusy(false);
    if (!r.ok) return; // the notice is shown
    setConfirming(false);
    closeTabById(ed.tabId);
    notify(`deleted ${issue.short_ref}`);
  };

  return (
    <Show when={ed.issue() && canDelete(ed.issue()!)}>
      <span class="ed-actions">
        <button class="ctl" disabled={confirming()} onClick={() => setConfirming(true)}>
          Delete…
        </button>
        <Show when={confirming()}>
          <div
            class="row ed-confirm pending"
            role="alertdialog"
            aria-label="confirm delete"
            onKeyDown={(e) => {
              if (e.key === "Escape") {
                e.stopPropagation();
                setConfirming(false);
              }
            }}
          >
            <span>{deletePrompt(ed.issue()!.short_ref, todoLinesOf(todo.data?.lines, ed.address()))}</span>
            <button class="ctl" disabled={busy()} onClick={() => void remove()}>
              Delete
            </button>
            <button class="ctl" ref={(el) => queueMicrotask(() => el.focus())} onClick={() => setConfirming(false)}>
              Cancel
            </button>
          </div>
        </Show>
      </span>
    </Show>
  );
}

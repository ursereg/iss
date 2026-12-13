// The editor's actions at the end of the fields row (design 2.5; stage 4 Decision 7): To TODO…
// (the button, `t` and `T` share its heading picker, as in the Preview and the views); Delete, only
// for local issues and new ones not yet in GitLab, behind an inline confirmation (no modal) that
// says what goes with the file. Undoable with Ctrl+Z or from the Log.
import { useQueryClient } from "@tanstack/solid-query";
import { Show, createSignal, onCleanup, onMount } from "solid-js";
import type { IssueSummary } from "../../api/types";
import { sendToTodo, todoHeadingFor } from "../../data/actions";
import { deleteIssue } from "../../data/mutations";
import { notify } from "../../data/notices";
import { useIssueMap, useTodo } from "../../data/queries";
import { tip } from "../../lib/actions";
import { headings } from "../../lib/todo";
import { registerCommands } from "../../state/commands";
import { HeadingPicker } from "../../ui/quick/HeadingPicker";
import { closeTabById } from "../../shell/TabStrip";
import { canDelete, deletePrompt, todoLinesOf } from "./issueExtras";
import type { Editor } from "./useEditor";

export function EditorActions(props: { ed: Editor }) {
  const qc = useQueryClient();
  const todo = useTodo();
  const map = useIssueMap();
  const ed = props.ed;
  const [confirming, setConfirming] = createSignal(false);
  const [busy, setBusy] = createSignal(false);
  const [sending, setSending] = createSignal(false);

  // --- send to TODO: `t` under the last heading (asks when there is none); `T` and the button ask ---
  const summary = (): IssueSummary | undefined => map().get(ed.address()) ?? ed.issue() ?? undefined;
  const send = async (heading: string | null) => {
    const t = todo.data;
    const s = summary();
    if (!s) return;
    if (!t) return notify("the TODO hasn't loaded yet", "error");
    if ((await sendToTodo(qc, s, heading, t)) === "ask") setSending(true);
  };
  const askHeading = () => {
    const t = todo.data;
    const s = summary();
    if (!s) return;
    if (!t) return notify("the TODO hasn't loaded yet", "error");
    if (s.on_todo) return void sendToTodo(qc, s, null, t); // says where it already is
    if (headings(t.lines).length === 0) return void send(null);
    setSending(true);
  };

  onMount(() => {
    onCleanup(
      registerCommands(ed.tabId, {
        todo: () => void send(todo.data ? todoHeadingFor(todo.data) : null),
        todoPick: askHeading,
      }),
    );
  });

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
    <span class="ed-actions">
      <span class="ed-anchor">
        <button class="ctl ed-to-todo" title={tip("To TODO", "toTodo")} onClick={askHeading}>
          To TODO…
        </button>
        <HeadingPicker
          headings={todo.data ? headings(todo.data.lines) : []}
          current={todo.data ? (todoHeadingFor(todo.data) ?? undefined) : undefined}
          open={sending()}
          onPick={(h) => {
            setSending(false);
            void send(h);
          }}
          onClose={() => setSending(false)}
        />
      </span>
      <Show when={ed.issue() && canDelete(ed.issue()!)}>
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
      </Show>
    </span>
  );
}

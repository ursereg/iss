// The editor's actions at the end of the fields row (design 2.5; stage 4 Decision 7): To TODO…
// (the button, `t` and `T` share its heading picker, as in the Preview and the views); Delete, only
// for local issues and new ones not yet in GitLab, behind an inline confirmation (no modal) that
// says what goes with the file; Move…, only for local issues with another local repo to go to, which
// opens the row menu's MoveRepoPicker (disabled while fields hold unsaved edits: the move carries the
// issue's revision). The tab follows the new address through `renamed`. Undoable with Ctrl+Z or from the Log.
import { useQueryClient } from "@tanstack/solid-query";
import { Show, createSignal, onCleanup, onMount } from "solid-js";
import type { IssueSummary } from "../../api/types";
import { moveTo, sendToTodo, todoHeadingFor } from "../../data/actions";
import { deleteIssue } from "../../data/mutations";
import { notify } from "../../data/notices";
import { useConfig, useIssueMap, useTodo } from "../../data/queries";
import { tip } from "../../lib/actions";
import { canMove } from "../../lib/moveTarget";
import { headings } from "../../lib/todo";
import { registerCommands } from "../../state/commands";
import { getEditor } from "../../state/editorStore";
import { HeadingPicker } from "../../ui/quick/HeadingPicker";
import { MoveRepoPicker } from "../../ui/quick/MoveRepoPicker";
import { closeTabById } from "../../shell/TabStrip";
import { canDelete, deletePrompt, todoLinesOf } from "./issueExtras";
import type { Editor } from "./useEditor";

export function EditorActions(props: { ed: Editor }) {
  const qc = useQueryClient();
  const todo = useTodo();
  const map = useIssueMap();
  const config = useConfig();
  const ed = props.ed;
  const [confirming, setConfirming] = createSignal(false);
  const [busy, setBusy] = createSignal(false);
  const [sending, setSending] = createSignal(false);

  // --- send to TODO: `t` under the last heading (asks when there is none); `T` and the button ask ---
  const summary = (): IssueSummary | undefined =>
    map().get(ed.address()) ?? ed.issue() ?? undefined;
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

  // --- move to another local repo (Decision 11) ---
  const [moving, setMoving] = createSignal(false);
  const movable = () => {
    const c = config.data;
    const s = summary();
    return !!c && !!s && canMove(c, s);
  };
  const unsaved = () =>
    Object.keys(getEditor(ed.tabId)?.drafts ?? {}).length > 0 || ed.busy();
  const askMove = () => {
    if (!movable()) return;
    if (unsaved()) return notify("save or discard the edits first", "error");
    setMoving(true);
  };
  const move = (key: string) => {
    setMoving(false);
    const s = summary();
    if (s) void moveTo(qc, s, key);
  };

  onMount(() => {
    onCleanup(
      registerCommands(ed.tabId, {
        todo: () => void send(todo.data ? todoHeadingFor(todo.data) : null),
        todoPick: askHeading,
        moveRepo: askMove,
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
        <button
          class="ctl ed-to-todo"
          title={tip("To TODO", "toTodo")}
          onClick={askHeading}
        >
          To TODO…
        </button>
        <HeadingPicker
          headings={todo.data ? headings(todo.data.lines) : []}
          initial={
            todo.data ? (todoHeadingFor(todo.data) ?? undefined) : undefined
          }
          open={sending()}
          onPick={(h) => {
            setSending(false);
            void send(h);
          }}
          onClose={() => setSending(false)}
        />
      </span>
      <Show when={movable()}>
        <span class="ed-anchor">
          <button
            class="ctl ed-move"
            disabled={unsaved()}
            title={
              unsaved()
                ? "save or discard first"
                : tip("Move to repo…", "moveRepo")
            }
            onClick={askMove}
          >
            Move…
          </button>
          <MoveRepoPicker
            config={config.data!}
            from={summary()!}
            open={moving()}
            onPick={move}
            onClose={() => setMoving(false)}
          />
        </span>
      </Show>
      <Show when={ed.issue() && canDelete(ed.issue()!)}>
        <button
          class="ctl"
          title="Delete file…"
          disabled={confirming()}
          onClick={() => setConfirming(true)}
        >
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
            <span>
              {deletePrompt(
                ed.issue()!.short_ref,
                todoLinesOf(todo.data?.lines, ed.address()),
              )}
            </span>
            <button class="ctl" disabled={busy()} onClick={() => void remove()}>
              Delete
            </button>
            <button
              class="ctl"
              ref={(el) => queueMicrotask(() => el.focus())}
              onClick={() => setConfirming(false)}
            >
              Cancel
            </button>
          </div>
        </Show>
      </Show>
    </span>
  );
}

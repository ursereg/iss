// Bulk edit bar (design 2.7, stage 4 Decisions 7, 10, 11) on a List-mode or TODO selection: one
// row of actions, each one `/api/issues/bulk` request (one log entry, one undo). The result stays
// under the bar — changed, unchanged and skipped counts, the skipped with reasons, Undo — until
// the next bulk action or `×`. While the selection is non-empty the bar's keys win over the view's.
import { useQueryClient } from "@tanstack/solid-query";
import { For, Show, createEffect, createMemo, createSignal, on, onCleanup, untrack } from "solid-js";
import type { PartResultView, TodoView } from "../api/types";
import { ensureHeading } from "../data/actions";
import { bulkEdit, undoEntry } from "../data/mutations";
import { notify } from "../data/notices";
import { useConfig, useIssueMap, useTodo } from "../data/queries";
import {
  bulkCommand,
  bulkCommands,
  bulkOutcome,
  bulkRequest,
  closeOrReopen,
  columnChoicesFor,
  outcomeSummary,
  rekeyLines,
  tagsInSelection,
  type BulkAction,
  type BulkOpen,
  type BulkStep,
} from "../lib/bulk";
import { tip, type Command } from "../lib/actions";
import type { Handler } from "../state/commands";
import { headings } from "../lib/todo";
import { registerCommands } from "../state/commands";
import { anchor, cursor, selected, setAnchor, setCursor, setSelected } from "../state/selectionStore";
import { HeadingPicker } from "./quick/HeadingPicker";
import { Picker } from "./quick/Picker";
import "./bulk.css";

export type { BulkOpen };

export interface BulkBarHandle {
  open(what: BulkOpen): void;
  run(a: BulkAction): void;
}

type Pick = "column" | "removeTag" | "priority" | "heading";

interface Result {
  changed: number;
  unchanged: number;
  skipped: { label: string; reason: string }[];
  ignored: string[];
  entryId: string | null;
}

const PRIORITIES = [
  { key: "0", label: "none" },
  { key: "1", label: "!" },
  { key: "2", label: "!!" },
  { key: "3", label: "!!!" },
];

export function BulkBar(props: {
  tabId: string;
  context: "list" | "todo";
  ids: ReadonlySet<string>;
  onClear(): void;
  ref?(h: BulkBarHandle): void;
}) {
  const qc = useQueryClient();
  const config = useConfig();
  const todo = useTodo();
  const issueMap = useIssueMap();

  const [pick, setPick] = createSignal<Pick | null>(null);
  const [confirm, setConfirm] = createSignal(false);
  const [result, setResult] = createSignal<Result | null>(null);
  const [busy, setBusy] = createSignal(false);
  const [showSkipped, setShowSkipped] = createSignal(false);
  let tagInput: HTMLInputElement | undefined;
  let dueInput: HTMLInputElement | undefined;
  let estInput: HTMLInputElement | undefined;

  const count = () => props.ids.size;
  const isList = () => props.context === "list";
  const columns = createMemo(() => {
    const c = config.data;
    return c ? columnChoicesFor(props.ids, issueMap(), c) : [];
  });
  const tags = createMemo(() => tagsInSelection(props.ids, issueMap(), todo.data));
  const todoHeadings = createMemo(() => (todo.data ? headings(todo.data.lines) : []));

  /** What a result row names: the issue's short ref, or the task line's text. */
  const labelOf = (t: TodoView | undefined) => (p: PartResultView) => {
    if (p.line != null) {
      const l = t?.lines[p.line];
      if (l) return l.text.trim();
    }
    return issueMap().get(p.address)?.short_ref ?? p.address;
  };

  const run = async (a: BulkAction) => {
    if (busy()) return;
    setPick(null);
    setConfirm(false);
    if (count() === 0) return;
    let t = todo.data;
    const todoAction = a.kind === "toTodo" || a.kind === "removeFromTodo";
    if (todoAction && !t) return notify("the TODO hasn't loaded yet", "error");
    const { req, ignored } = bulkRequest(props.ids, a, t);
    if (req.addresses.length === 0 && req.todo_lines.length === 0) {
      setResult(null);
      return notify("Nothing in the selection takes this; headings and other lines are left alone.");
    }
    setBusy(true);
    // "New heading…": the heading is added first (its own log entry), the bulk write goes under it.
    if (a.kind === "toTodo" && t) {
      const made = await ensureHeading(qc, t, a.heading);
      if (!made) return setBusy(false);
      t = made;
      req.todo_revision = made.revision;
    }
    const r = await bulkEdit(qc, req);
    setBusy(false);
    if (!r.ok) return setResult(null); // 409: refetched and said why; nothing was written
    // Task lines are selected by their text, which the write changed: re-key them once the TODO
    // shows the new revision (lines the action removes leave the selection without a note).
    if (t && req.todo_lines.length > 0 && r.value.entry_id)
      setRekey({ from: t, quiet: a.kind === "removeFromTodo" || a.kind === "delete" });
    const out = bulkOutcome(r.value, labelOf(t));
    setShowSkipped(false);
    setResult({ ...out, ignored, entryId: r.value.entry_id ?? null });
  };

  const [rekey, setRekey] = createSignal<{ from: TodoView; quiet: boolean } | null>(null);
  createEffect(() => {
    const k = rekey();
    const now = todo.data;
    if (!k || !now || now.revision === k.from.revision) return;
    setRekey(null);
    const tab = props.tabId;
    const map = untrack(() => rekeyLines(selected(tab), k.from, now));
    if (map.size === 0) return;
    const follow = (id: string | null) => (id !== null && map.has(id) ? map.get(id)! : id);
    const next = new Set<string>();
    let lost = 0;
    for (const id of untrack(() => selected(tab))) {
      const n = follow(id);
      if (n === null) lost++;
      else next.add(n);
    }
    setSelected(tab, next);
    // A cursor or anchor whose line is gone stays as it is: the view keeps its place for it.
    untrack(() => {
      setCursor(tab, follow(cursor(tab)) ?? cursor(tab));
      setAnchor(tab, follow(anchor(tab)) ?? anchor(tab));
    });
    if (lost > 0 && !k.quiet)
      notify(`${lost} selected ${lost === 1 ? "line is" : "lines are"} no longer in TODO.md as they were; left out of the selection`);
  });

  const undo = async () => {
    const id = result()?.entryId;
    if (!id) return;
    const r = await undoEntry(qc, id);
    if (r.ok) setResult(null);
  };

  const focusInput = (el: HTMLInputElement | undefined) => {
    if (!el) return;
    el.focus();
    el.select();
  };

  const open = (what: BulkOpen) => {
    setConfirm(false);
    if (what === "addTag") return focusInput(tagInput);
    if (what === "due") return focusInput(dueInput);
    if (what === "estimate") return focusInput(estInput);
    if (what === "heading") {
      if (!isList()) return;
      if (todoHeadings().length === 0) return notify("TODO.md has no heading yet", "error");
    }
    setPick(what);
  };

  props.ref?.({ open, run: (a) => void run(a) });

  const clear = () => {
    setPick(null);
    setConfirm(false);
    setResult(null);
    props.onClear();
  };

  const askDelete = () => {
    setPick(null);
    setConfirm(true);
  };

  const apply = (step: BulkStep | null) => {
    if (!step) return;
    if ("run" in step) void run(step.run);
    else if ("open" in step) open(step.open);
    else if ("confirmDelete" in step) askDelete();
    else clear();
  };

  // Keys act on the selection while there is one; registered after the view's handlers, so they win.
  createEffect(
    on(
      () => count() > 0,
      (has) => {
        if (!has) return;
        // On the TODO `move` too: issue lines move, plain tasks are listed as skipped (design 2.7).
        const list = isList();
        const handlers: Partial<Record<Command, Handler>> = {};
        for (const cmd of bulkCommands(list))
          handlers[cmd] = (arg) =>
            apply(
              bulkCommand(cmd, arg, {
                list,
                closeKind: cmd === "close" ? closeOrReopen(props.ids, issueMap(), todo.data) : "close",
              }),
            );
        onCleanup(registerCommands(props.tabId, handlers));
      },
    ),
  );

  // A new selection starts without the last confirm open.
  createEffect(on(count, (n) => n === 0 && setConfirm(false), { defer: true }));

  const onField = (e: KeyboardEvent, act: (v: string) => BulkAction | null) => {
    if (e.key !== "Enter" || e.isComposing) return;
    e.preventDefault();
    const el = e.currentTarget as HTMLInputElement;
    const a = act(el.value);
    el.value = "";
    el.blur();
    if (a) void run(a);
  };

  const summary = () => {
    const r = result();
    return r ? outcomeSummary(r) : "";
  };

  return (
    <Show when={count() > 0 || result()}>
      <div class="bulk" data-bulk={props.context}>
        <Show when={count() > 0}>
          <div class="bulk-bar" role="toolbar" aria-label="Bulk edit">
            <span class="bulk-count">{count()} selected</span>
            <span class="bulk-anchor">
              <button
                class="ctl"
                title={isList() ? tip("Move to column", "move") : `${tip("Move the issues to a column", "move")}; plain tasks are skipped`}
                onClick={() => open("column")}
              >
                Column ▾
              </button>
              <Picker
                items={columns().map((c) => ({ key: c.name, label: c.name, hint: c.mark }))}
                open={pick() === "column"}
                digits
                empty="no issue in the selection"
                onPick={(c) => void run({ kind: "column", column: c })}
                onClose={() => setPick(null)}
              />
            </span>
            <input
              ref={tagInput}
              class="ctl bulk-input"
              placeholder="+tag"
              title={`${tip("Add a tag", "tags")}, Enter applies`}
              onKeyDown={(e) => onField(e, (v) => (v.trim().replace(/^#/, "") ? { kind: "addTag", tag: v } : null))}
            />
            <span class="bulk-anchor">
              <button class="ctl" title={tip("Remove a tag", "removeTag")} onClick={() => setPick("removeTag")}>
                −tag ▾
              </button>
              <Picker
                items={tags().map((t) => ({ key: t, label: `#${t}`, tag: t }))}
                open={pick() === "removeTag"}
                typeahead
                placeholder="tag"
                empty="no tag in the selection"
                onPick={(t) => void run({ kind: "removeTag", tag: t })}
                onClose={() => setPick(null)}
              />
            </span>
            <span class="bulk-anchor">
              <button class="ctl" title={tip("Priority", "priority")} onClick={() => setPick("priority")}>
                Priority ▾
              </button>
              <Picker
                items={PRIORITIES}
                open={pick() === "priority"}
                onPick={(k) => void run({ kind: "priority", value: Number(k) as 0 | 1 | 2 | 3 })}
                onClose={() => setPick(null)}
              />
            </span>
            <input
              ref={dueInput}
              class="ctl bulk-input"
              placeholder="due"
              title={`${tip("Due date YYYY-MM-DD", "due")}, Enter applies, empty clears`}
              onKeyDown={(e) => onField(e, (v) => ({ kind: "due", value: v }))}
            />
            <input
              ref={estInput}
              class="ctl bulk-input"
              placeholder="estimate"
              title={`${tip("Estimate like 3h", "estimate")}, Enter applies, empty clears`}
              onKeyDown={(e) => onField(e, (v) => ({ kind: "estimate", value: v }))}
            />
            <button class="ctl" title={tip("Close issues, cross out tasks", "close")} onClick={() => void run({ kind: "close" })}>
              Close
            </button>
            <button class="ctl" title={tip("Reopen issues, restore tasks", "close")} onClick={() => void run({ kind: "reopen" })}>
              Reopen
            </button>
            <Show when={isList()}>
              <span class="bulk-anchor">
                <button class="ctl" title={tip("Send to the TODO under a heading", "todo")} onClick={() => open("heading")}>
                  To TODO ▾
                </button>
                <HeadingPicker
                  headings={todoHeadings()}
                  open={pick() === "heading"}
                  onPick={(h) => void run({ kind: "toTodo", heading: h })}
                  onClose={() => setPick(null)}
                />
              </span>
            </Show>
            <button
              class="ctl"
              title={tip("Remove from TODO (issues stay)", isList() ? "removeFromTodo" : "remove")}
              onClick={() => void run({ kind: "removeFromTodo" })}
            >
              Remove from TODO
            </button>
            <button class="ctl" title={tip("Delete files…", isList() ? "remove" : "delete")} onClick={askDelete}>
              Delete…
            </button>
            <span class="bulk-fill" />
            <button class="ctl bulk-x" title={tip("Clear the selection", "escape")} aria-label="Clear the selection" onClick={clear}>
              ×
            </button>
          </div>
        </Show>
        <Show when={confirm() && count() > 0}>
          <div class="bulk-line bulk-confirm" role="alert">
            <span>
              Delete {count()} {count() === 1 ? "issue" : "issues"}? Only local and not-yet-pushed ones; others are skipped.
            </span>
            <button class="ctl" onClick={() => void run({ kind: "delete" })}>
              Delete
            </button>
            <button class="ctl" onClick={() => setConfirm(false)}>
              Cancel
            </button>
          </div>
        </Show>
        <Show when={result()}>
          {(r) => (
            <div class="bulk-result">
              <div class="bulk-line">
                <span class="bulk-summary" title={r().ignored.length ? `ignored: ${r().ignored.join("; ")}` : undefined}>
                  {summary()}
                </span>
                <Show when={r().skipped.length > 0}>
                  <button class="ctl" aria-expanded={showSkipped()} onClick={() => setShowSkipped((v) => !v)}>
                    Skipped {showSkipped() ? "▴" : "▾"}
                  </button>
                </Show>
                <Show when={r().entryId}>
                  <button class="ctl" title="Undo this bulk change" onClick={() => void undo()}>
                    Undo
                  </button>
                </Show>
                <span class="bulk-fill" />
                <Show when={count() === 0}>
                  <button class="ctl bulk-x" title="Dismiss" aria-label="Dismiss" onClick={() => setResult(null)}>
                    ×
                  </button>
                </Show>
              </div>
              <Show when={showSkipped()}>
                <ul class="bulk-skipped">
                  <For each={r().skipped}>
                    {(s) => (
                      <li>
                        <span class="bulk-skip-label">{s.label}</span>
                        <span class="dim">: {s.reason}</span>
                      </li>
                    )}
                  </For>
                </ul>
              </Show>
            </div>
          )}
        </Show>
      </div>
    </Show>
  );
}

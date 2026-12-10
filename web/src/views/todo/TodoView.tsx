// TODO view (design 2.5 TODO): TODO.md as it is — headings, issue lines, plain task lines in file
// order — narrowed by the tab's filter. Everything edits in place by click or key on the cursor row;
// every write is one stage 2 `/api/todo/*` (or issue edit) request carrying the revision the user
// saw, and the cursor follows its line through the response (lineRef / findLine).
import { useQueryClient } from "@tanstack/solid-query";
import { For, Show, createEffect, createMemo, createSignal, onCleanup, onMount } from "solid-js";
import type { IssueSummary, RepoView, TodoLineView, TodoView as TodoData } from "../../api/types";
import {
  applyIssueCloseToggle,
  applyIssueField,
  applyTaskCloseToggle,
  applyTaskField,
  sendToTodo,
  type QuickField,
} from "../../data/actions";
import {
  todoAddHeading,
  todoAddTask,
  todoMove,
  todoRemove,
  todoRemoveHeading,
  todoRenameHeading,
  todoTaskToIssue,
} from "../../data/mutations";
import { notify } from "../../data/notices";
import { qk, useConfig, useIssueMap, usePending, useTodo } from "../../data/queries";
import { matches, parseFilter, subjectOfTodoLine } from "../../lib/filter";
import type { Command } from "../../lib/keys";
import { openView, type Tab } from "../../lib/layout";
import { range, toggle } from "../../lib/selection";
import { findLine, headings, isItem, lineRef, moveTarget, sections, visibleRows, type LineRef } from "../../lib/todo";
import type { DragData } from "../../shell/dnd";
import { registerCommands } from "../../state/commands";
import { layoutStore } from "../../state/layoutStore";
import { anchor, cursor, cursorRef, selected, setAnchor, setCursor, setSelected } from "../../state/selectionStore";
import { HeadingPicker } from "../../ui/quick/HeadingPicker";
import { InlineEdit } from "../../ui/quick/InlineEdit";
import { RepoPicker } from "../../ui/quick/RepoPicker";
import { TodoRow, type DropWhere } from "./TodoRow";
import "./todo.css";

type Adding = { kind: "task" | "heading"; after: number | null; heading: string | null; before: string | null };

function refOfId(id: string): LineRef | null {
  if (!id.startsWith("line:")) return { address: id };
  try {
    return JSON.parse(id.slice(5)) as LineRef;
  } catch {
    return null;
  }
}

export function TodoView(props: { tab: Tab; focused: boolean }) {
  const qc = useQueryClient();
  const todoQ = useTodo();
  const config = useConfig();
  const pendingQ = usePending();
  const issueMap = useIssueMap();

  const tabId = () => props.tab.id;
  const lines = (): TodoLineView[] => todoQ.data?.lines ?? [];
  const summaryOf = (l: TodoLineView): IssueSummary | undefined =>
    l.kind === "issue" && l.address ? issueMap().get(l.address) : undefined;

  const filter = createMemo(() => parseFilter(props.tab.filter));
  const secs = createMemo(() => sections(lines()));
  const rows = createMemo(() => {
    const f = filter();
    const keep = f.terms.length ? (l: TodoLineView) => matches(f, subjectOfTodoLine(l, summaryOf(l))) : undefined;
    return visibleRows(lines(), keep);
  });
  const itemCount = createMemo(() => rows().filter((i) => isItem(lines()[i])).length);
  const pendingSet = createMemo(() => new Set(pendingQ.data?.addresses ?? []));
  const sectionOf = (i: number) => secs().find((s) => s.headingIndex === i || s.items.includes(i)) ?? null;

  // ---- cursor and selection ----------------------------------------------------------------

  const idOf = (i: number) => cursorRef(lineRef(lines()[i]));
  const cursorIndex = createMemo(() => {
    const c = cursor(tabId());
    const ref = c === null ? null : refOfId(c);
    const i = ref === null ? null : findLine(lines(), ref);
    return i !== null && rows().includes(i) ? i : null;
  });

  // Keep the stored cursor on its line (a task's ref holds its index, which moves); when the line
  // is gone (removed, filtered out, rewritten), stay at the same position. A write that knows where
  // its line ends up (`follow`) places the cursor once the view shows that revision.
  const [follow, setFollow] = createSignal<{ revision: string; index: number } | null>(null);
  let lastPos = 0;
  createEffect(() => {
    const r = rows();
    const f = follow();
    const t = todoQ.data;
    if (f && t) {
      if (t.revision !== f.revision) return;
      setFollow(null);
      const l = t.lines[f.index];
      if (l) {
        setCursor(tabId(), cursorRef(lineRef(l)));
        return;
      }
    }
    const c = cursor(tabId());
    const i = cursorIndex();
    if (i !== null) {
      lastPos = r.indexOf(i);
      const id = idOf(i);
      if (id !== c) setCursor(tabId(), id);
    } else if (c !== null && r.length > 0 && t) {
      setCursor(tabId(), idOf(r[Math.min(lastPos, r.length - 1)]));
    }
  });

  const setCursorAt = (i: number) => setCursor(tabId(), idOf(i));
  /** After a write: the cursor goes to the line with this index in the new TODO (the cached one by default). */
  const followIndex = (index: number, todo?: TodoData) => {
    const t = todo ?? qc.getQueryData<TodoData>(qk.todo);
    if (!t) return;
    const f = { revision: t.revision, index };
    setFollow(f);
    // Another change may overtake it before the view shows that revision; then just drop it.
    setTimeout(() => follow() === f && setFollow(null), 2000);
  };

  const onRowClick = (i: number, e: MouseEvent) => {
    const id = idOf(i);
    if (e.ctrlKey || e.metaKey) {
      setSelected(tabId(), toggle(selected(tabId()), id));
      setAnchor(tabId(), id);
    } else if (e.shiftKey) {
      setSelected(tabId(), range(selected(tabId()), rows().map(idOf), anchor(tabId()) ?? cursor(tabId()), id));
    }
    setCursorAt(i);
  };

  const step = (d: 1 | -1) => {
    const r = rows();
    if (!r.length) return;
    const i = cursorIndex();
    const pos = i === null ? (d === 1 ? 0 : r.length - 1) : Math.min(Math.max(r.indexOf(i) + d, 0), r.length - 1);
    setCursorAt(r[pos]);
    document.querySelector(`[data-tab-view="${tabId()}"] [data-line="${r[pos]}"]`)?.scrollIntoView({ block: "nearest" });
  };

  // ---- edits -------------------------------------------------------------------------------

  const [edit, setEdit] = createSignal<QuickField | null>(null);
  const [picker, setPicker] = createSignal<"heading" | "repo" | null>(null);
  const [adding, setAdding] = createSignal<Adding | null>(null);

  const localRepos = createMemo(() => {
    const out = new Map<string, RepoView>();
    for (const w of config.data?.workspaces ?? [])
      for (const p of w.projects) for (const r of p.repos) if (r.local && !out.has(r.key)) out.set(r.key, r);
    return [...out.values()];
  });

  const applyField = (i: number, field: QuickField, value: string | number) => {
    const t = todoQ.data;
    const l = t?.lines[i];
    if (!t || !l || !config.data) return;
    if (l.kind === "task") {
      void applyTaskField(qc, l, t.revision, field, value).then((ok) => ok && followIndex(i));
    } else if (l.kind === "issue") {
      const s = summaryOf(l);
      if (!s) return notify(`${l.key ?? l.address} is not in the issue list; edit it in its file`, "error");
      void applyIssueField(qc, s, field, value, config.data);
    }
  };

  const crossOut = (i: number) => {
    const t = todoQ.data;
    const l = t?.lines[i];
    if (!t || !l) return;
    if (l.kind === "task") void applyTaskCloseToggle(qc, l, t.revision).then((ok) => ok && followIndex(i));
    else if (l.kind === "issue") {
      const s = summaryOf(l);
      if (!s) return notify(`${l.key ?? l.address} is not in the issue list`, "error");
      void applyIssueCloseToggle(qc, s);
    }
  };

  const rename = (i: number, name: string) => {
    const t = todoQ.data;
    const old = t?.lines[i]?.heading;
    const n = name.trim();
    if (!t || old == null || n === "" || n === old) return;
    void todoRenameHeading(qc, { name: old, new: n, revision: t.revision }).then((r) => r.ok && followIndex(i, r.value.todo));
  };

  const remove = (i: number) => {
    const t = todoQ.data;
    const l = t?.lines[i];
    if (!t || !l) return;
    if (l.kind === "heading" && l.heading !== null) void todoRemoveHeading(qc, { name: l.heading, revision: t.revision });
    else if (isItem(l)) void todoRemove(qc, { line: i, revision: t.revision });
  };

  const move = (i: number, target: { before: number } | { heading: string }) => {
    const t = todoQ.data;
    if (!t || !isItem(t.lines[i])) return;
    setCursorAt(i); // the cursor follows the moved line through the response
    void todoMove(qc, { line: i, ...target, revision: t.revision });
  };

  const reorder = (dir: "up" | "down") => {
    const i = cursorIndex();
    if (i === null || edit() || adding()) return;
    const target = moveTarget(lines(), i, dir);
    if (target) move(i, target);
  };

  const onDrop = (target: number, d: DragData, where: DropWhere) => {
    const t = todoQ.data;
    const l = t?.lines[target];
    if (!t || !l) return;
    if (d.type === "todo-line") {
      if (where === "into") {
        if (l.heading !== null) move(d.index, { heading: l.heading });
        return;
      }
      const before = where === "top" ? target : target + 1;
      if (before === d.index || before === d.index + 1) return;
      move(d.index, { before });
    } else if (d.type === "issue" && where === "into" && l.heading !== null) {
      const s = issueMap().get(d.address);
      if (!s) return notify(`${d.address} is not in the issue list`, "error");
      void sendToTodo(qc, s, l.heading, t);
    }
  };

  /** Where `a`/`A` put their inline row: the end of the cursor's section (the end of the file without a cursor). */
  const startAdding = (kind: "task" | "heading") => {
    const r = rows();
    const i = cursorIndex();
    const all = secs();
    const si = i === null ? -1 : all.findIndex((s) => s.headingIndex === i || s.items.includes(i));
    if (kind === "task") {
      const sec = si >= 0 ? all[si] : all.at(-1);
      // A task without a heading goes to the end of the file (stage 2 rule), so its row does too.
      const heading = sec?.heading ?? null;
      const shown = heading === null ? r : r.filter((x) => x === sec?.headingIndex || sec?.items.includes(x));
      setAdding({ kind, heading, before: null, after: shown.at(-1) ?? null });
    } else {
      const sec = si >= 0 ? all[si] : null;
      const shown = sec ? r.filter((x) => x === sec.headingIndex || sec.items.includes(x)) : r;
      const next = sec ? (all.slice(si + 1).find((s) => s.heading !== null)?.heading ?? null) : null;
      setAdding({ kind, heading: null, before: next, after: shown.at(-1) ?? r.at(-1) ?? null });
    }
  };

  const commitAdd = (text: string) => {
    const a = adding();
    const t = todoQ.data;
    setAdding(null);
    const v = text.trim();
    if (!a || !t || v === "") return;
    if (a.kind === "task") {
      void todoAddTask(qc, { text: v, heading: a.heading, revision: t.revision }).then((r) => {
        if (!r.ok) return;
        const s = sections(r.value.todo.lines);
        const sec = a.heading === null ? s.at(-1) : s.find((x) => x.heading === a.heading);
        const last = sec?.items.at(-1);
        if (last !== undefined) followIndex(last, r.value.todo);
      });
    } else {
      void todoAddHeading(qc, { name: v, before: a.before, revision: t.revision }).then((r) => {
        if (!r.ok) return;
        const h = r.value.todo.lines.find((l) => l.kind === "heading" && l.heading === v);
        if (h) followIndex(h.index, r.value.todo);
      });
    }
  };

  // ---- keys --------------------------------------------------------------------------------

  const onCursor = (fn: (i: number, l: TodoLineView) => void) => () => {
    const i = cursorIndex();
    if (i !== null) fn(i, lines()[i]);
  };
  const onItem = (fn: (i: number, l: TodoLineView) => void) => onCursor((i, l) => isItem(l) && fn(i, l));
  const openField = (f: QuickField) => onItem(() => setEdit(f));

  const handlers: Partial<Record<Command, () => void>> = {
    down: () => step(1),
    up: () => step(-1),
    select: onCursor((i) => {
      const next = toggle(selected(tabId()), idOf(i));
      setSelected(tabId(), next);
      setAnchor(tabId(), idOf(i));
      notify(`${next.size} selected`);
    }),
    open: onCursor((_, l) => {
      if (l.kind === "issue" && l.address) {
        const address = l.address;
        layoutStore.update((x) => openView(x, { kind: "issue", address }));
      }
    }),
    todo: () => notify("already on the TODO"),
    todoPick: () => notify("already on the TODO"),
    move: openField("mark"),
    editTitle: onCursor((_, l) => (l.kind === "heading" || isItem(l)) && setEdit("title")),
    close: onItem((i) => crossOut(i)),
    prio0: onItem((i) => applyField(i, "priority", 0)),
    prio1: onItem((i) => applyField(i, "priority", 1)),
    prio2: onItem((i) => applyField(i, "priority", 2)),
    prio3: onItem((i) => applyField(i, "priority", 3)),
    due: openField("due"),
    estimate: openField("estimate"),
    tags: openField("tags"),
    toHeading: onItem(() => {
      if (headings(lines()).length === 0) return notify("TODO.md has no heading yet; add one with A");
      setPicker("heading");
    }),
    addTask: () => startAdding("task"),
    addHeading: () => startAdding("heading"),
    remove: onCursor((i) => remove(i)),
    toIssue: onCursor((_, l) => {
      if (l.kind !== "task") return notify("only a plain task line becomes an issue");
      if (localRepos().length === 0) return notify("no local repo to put the issue in", "error");
      setPicker("repo");
    }),
    lineUp: () => reorder("up"),
    lineDown: () => reorder("down"),
  };
  onMount(() => onCleanup(registerCommands(tabId(), handlers)));

  // ---- render ------------------------------------------------------------------------------

  const addRow = () => {
    const a = adding();
    return (
      <Show when={a}>
        <div class="row todo-add" classList={{ "todo-heading": a?.kind === "heading" }}>
          <InlineEdit
            value=""
            editing
            grow
            placeholder={a?.kind === "heading" ? "new heading" : a?.heading ? `new task under ${a.heading}` : "new task"}
            onCommit={commitAdd}
            onCancel={() => setAdding(null)}
          />
        </div>
      </Show>
    );
  };

  const pickerFor = (i: number, l: TodoLineView) => (
    <>
      <Show when={picker() === "heading"}>
        <HeadingPicker
          headings={headings(lines())}
          current={l.heading ?? undefined}
          open
          onPick={(h) => {
            setPicker(null);
            move(i, { heading: h });
          }}
          onClose={() => setPicker(null)}
        />
      </Show>
      <Show when={picker() === "repo"}>
        <RepoPicker
          repos={localRepos()}
          open
          onPick={(repo) => {
            setPicker(null);
            const t = todoQ.data;
            if (t) void todoTaskToIssue(qc, { line: i, repo, revision: t.revision });
          }}
          onClose={() => setPicker(null)}
        />
      </Show>
    </>
  );

  return (
    <div class="view todo-view" data-tab-view={tabId()}>
      <div class="view-head">
        <span class="view-title">TODO</span>
        <Show when={selected(tabId()).size > 0}>
          <span class="dim">{selected(tabId()).size} selected</span>
        </Show>
        <span class="dim count">
          {itemCount()} {itemCount() === 1 ? "item" : "items"}
        </span>
      </div>
      <div class="view-body">
        <Show when={todoQ.data && config.data} fallback={<div class="view-empty dim">{todoQ.isError ? String(todoQ.error) : "Loading…"}</div>}>
          <Show when={adding() && adding()?.after === null}>{addRow()}</Show>
          <For
            each={rows()}
            fallback={
              <Show when={!adding()}>
                <div class="view-empty dim">
                  {filter().terms.length ? "Nothing on the TODO matches the filter." : "Add a heading with A, or send issues here with t."}
                </div>
              </Show>
            }
          >
            {(i) => {
              const l = () => lines()[i];
              const isCursor = () => cursorIndex() === i;
              return (
                <Show when={l()}>
                  <TodoRow
                    line={l()}
                    summary={summaryOf(l())}
                    config={config.data!}
                    count={sectionOf(i)?.items.length}
                    cursor={isCursor()}
                    selected={selected(tabId()).has(idOf(i))}
                    pending={!!l().address && pendingSet().has(l().address as string)}
                    edit={isCursor() ? edit() : null}
                    onEditEnd={() => setEdit(null)}
                    onApply={(f, v) => applyField(i, f, v)}
                    onRename={(n) => rename(i, n)}
                    onClick={(e) => onRowClick(i, e)}
                    onDrop={(d, w) => onDrop(i, d, w)}
                  >
                    <Show when={isCursor() && picker()}>{pickerFor(i, l())}</Show>
                  </TodoRow>
                  <Show when={adding() && adding()?.after === i}>{addRow()}</Show>
                </Show>
              );
            }}
          </For>
        </Show>
      </div>
    </div>
  );
}

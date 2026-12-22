// TODO view (design 2.5 TODO): TODO.md as it is — headings, issue lines, plain task lines in file
// order — narrowed by the tab's filter. Everything edits in place by click or key on the cursor row;
// every write is one stage 2 `/api/todo/*` (or issue edit) request carrying the revision the user
// saw, and the cursor follows its line through the response (lineRef / findLine).
import { useQueryClient } from "@tanstack/solid-query";
import { For, Show, createEffect, createMemo, createSignal, onCleanup, onMount } from "solid-js";
import type { IssueSummary, RepoView, TodoLineView, TodoView as TodoData } from "../../api/types";
import {
  applyIssueCloseToggle,
  applyTaskCloseToggle,
  ensureHeading,
  issueEditRequest,
  moveTo,
  sendToTodo,
  taskEditRequest,
  type QuickField,
} from "../../data/actions";
import {
  editIssue,
  notifyUndoable,
  todoAdd,
  todoAddHeading,
  todoEditTask,
  todoAddTask,
  todoMove,
  todoRemove,
  todoRemoveHeading,
  todoRenameHeading,
  todoTaskToIssue,
} from "../../data/mutations";
import { notify } from "../../data/notices";
import { qk, useConfig, useIssueMap, usePending, useTodo } from "../../data/queries";
import { tip } from "../../lib/actions";
import { columnChoicesFor, tagsInSelection } from "../../lib/bulk";
import { usernamesOf } from "../../lib/assignee";
import { matches, parseFilter, subjectOfTodoLine } from "../../lib/filter";
import { canMove } from "../../lib/moveTarget";
import type { Command } from "../../lib/keys";
import { openAside, openView, type Tab } from "../../lib/layout";
import type { MenuChoice, MenuContext, MenuTarget, RowFacts } from "../../lib/rowMenu";
import { range, toggle } from "../../lib/selection";
import {
  findLine,
  headings,
  isItem,
  lineRef,
  dropAnchor,
  dropPlan,
  dropTarget,
  linesToMove,
  moveTarget,
  relocate,
  rowKeys,
  sectionHeadingOf,
  sectionSlots,
  sections,
  selectedLines,
  visibleRows,
  type DropAnchor,
  type DropWhere,
  type LineRef,
  type SlotUse,
} from "../../lib/todo";
import { taskMarks, workspaceMarks, type MarkChoice } from "../../lib/views";
import { dropTargetForElements } from "@atlaskit/pragmatic-drag-and-drop/adapter/element-adapter";
import { readDrag, type DragData } from "../../shell/dnd";
import { registerCommands, runCommandIn, type Handler } from "../../state/commands";
import { layoutStore } from "../../state/layoutStore";
import { openRowMenu, registerRowMenu } from "../../state/rowMenu";
import { anchor, cursor, cursorRef, selected, setAnchor, setCursor, setSelected } from "../../state/selectionStore";
import { BulkBar } from "../../ui/BulkBar";
import { ChecklistPanel } from "../../ui/Checklist";
import { HeadingPicker } from "../../ui/quick/HeadingPicker";
import { InlineEdit } from "../../ui/quick/InlineEdit";
import { MoveRepoPicker } from "../../ui/quick/MoveRepoPicker";
import { RepoPicker } from "../../ui/quick/RepoPicker";
import { FilterBox, FilterProblems } from "../FilterBox";
import { TodoRow } from "./TodoRow";
import "./todo.css";

/** Where the inline add row sits: after the row with this key (null: at the top). */
type Adding = { kind: "task" | "heading"; after: string | null; heading: string | null; before: string | null };

/** What an edit acts on, as it was when the edit started. The write goes to that line (and, on an
 * issue line, that issue at that revision) or nowhere: never to whatever line is at its old index. */
type EditTarget = {
  key: string;
  line: TodoLineView;
  /** Issue lines: the issue as seen then (its address and revision). */
  summary?: IssueSummary;
};

type Editing = {
  key: string;
  field: QuickField;
  target: EditTarget;
  /** Text the field opened with (re-applying a kept draft). */
  draft?: string;
  /** The text typed so far (text fields), so it outlives the field. */
  text: string | null;
};

/** An edit that could not be written because its line changed; kept until the user acts on it. */
type Kept = { field: QuickField; text: string; label: string; why: string };

/** Slot use for a row not in the map (headings: they ignore it). */
const NO_SLOTS: SlotUse = { prio: false, due: false, est: false };
const TEXT_FIELDS: ReadonlySet<QuickField> = new Set<QuickField>(["title", "tags", "due", "estimate"]);

/** The unfolded checklist panel, in a full-width block whose items start under the row's title. */
function TodoChecklist(props: { address: string; onClose(): void }) {
  let el!: HTMLDivElement;
  onMount(() => {
    const row = el.previousElementSibling;
    const title = row?.querySelector(".todo-title");
    if (!row || !title) return;
    const x = Math.round(title.getBoundingClientRect().left - row.getBoundingClientRect().left);
    el.style.setProperty("--todo-title-x", `${x}px`);
  });
  return (
    <div ref={el} class="todo-checklist" data-address={props.address}>
      <ChecklistPanel address={props.address} onClose={props.onClose} />
    </div>
  );
}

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
  const slots = createMemo(() => sectionSlots(lines(), secs()));
  const rows = createMemo(() => {
    const f = filter();
    const names = usernamesOf(config.data);
    const keep = f.terms.length
      ? (l: TodoLineView) => matches(f, subjectOfTodoLine(l, summaryOf(l), names))
      : undefined;
    return visibleRows(lines(), keep);
  });
  // Rows are keyed by line (not index), so a row and its open editor stay put when TODO.md changes
  // above them.
  const keys = createMemo(() => rowKeys(lines()));
  const keyIndex = createMemo(() => new Map(keys().map((k, i) => [k, i])));
  const visibleKeys = createMemo(() => rows().map((i) => keys()[i]));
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

  const [editing, setEditing] = createSignal<Editing | null>(null);
  const [kept, setKept] = createSignal<Kept | null>(null);
  const [picker, setPicker] = createSignal<{ kind: "heading" | "repo" | "moveRepo"; target: EditTarget } | null>(null);
  // The issue whose checklist is unfolded (one per view, Decision 4).
  const [unfolded, setUnfolded] = createSignal<string | null>(null);
  const toggleChecklist = (address: string) => setUnfolded((u) => (u === address ? null : address));
  // A row that disappears (removed, filtered out, moved to another repo) folds.
  createEffect(() => {
    const u = unfolded();
    if (u !== null && !rows().some((i) => lines()[i]?.address === u)) setUnfolded(null);
  });
  const [adding, setAdding] = createSignal<Adding | null>(null);

  const localRepos = createMemo(() => {
    const out = new Map<string, RepoView>();
    for (const w of config.data?.workspaces ?? [])
      for (const p of w.projects) for (const r of p.repos) if (r.local && !out.has(r.key)) out.set(r.key, r);
    return [...out.values()];
  });

  const capture = (i: number): EditTarget | null => {
    const l = lines()[i];
    return l ? { key: keys()[i], line: l, summary: summaryOf(l) } : null;
  };
  /** Where the target is in the TODO now, or null when it changed or went away. */
  const locate = (tg: EditTarget): number | null =>
    tg.line.kind === "issue" && tg.line.address
      ? findLine(lines(), { address: tg.line.address })
      : relocate(lines(), tg.line);

  const startEdit = (i: number, field: QuickField, draft?: string) => {
    const tg = capture(i);
    if (!tg) return;
    const e = editing();
    if (e && e.key === tg.key && e.field === field) return; // already open (a key opened it)
    ended = null;
    setEditing({ key: tg.key, field, target: tg, draft, text: draft ?? null });
  };
  const startEditKey = (key: string, field: QuickField) => {
    const i = keyIndex().get(key);
    if (i !== undefined) startEdit(i, field);
  };
  const onDraft = (text: string) => setEditing((e) => (e ? { ...e, text } : e));
  // A field ends (onEditEnd) just before or after it commits (onApply); the commit still needs the
  // target the edit started with.
  let ended: Editing | null = null;
  const endEdit = () => {
    ended = editing();
    setEditing(null);
    setTimeout(() => (ended = null), 0);
  };

  const keep = (tg: EditTarget, field: QuickField, value: string | number, why: string) =>
    setKept({ field, text: String(value), label: tg.line.title ?? tg.line.heading ?? tg.line.text, why });

  // The target vanished while its field was open (TODO.md changed underneath): keep what was typed.
  createEffect(() => {
    const e = editing();
    if (!e || visibleKeys().includes(e.key)) return;
    setEditing(null);
    if (e.text !== null) keep(e.target, e.field, e.text, "the line changed");
    else notify("The line changed while its menu was open; nothing was written.", "error");
  });

  const write = async (tg: EditTarget, field: QuickField, value: string | number) => {
    const l = tg.line;
    if (l.kind === "issue") {
      const s = tg.summary;
      if (!s) return notify(`${l.key ?? l.address} is not in the issue list; edit it in its file`, "error");
      if (!config.data) return;
      if (!issueMap().has(s.address)) return keep(tg, field, value, "the issue went away");
      // The issue's revision as seen when the edit started: a change since is a 409, not an overwrite.
      const req = issueEditRequest(s, field, value, { config: config.data });
      if ("error" in req) return notify(req.error, "error");
      const r = await editIssue(qc, req);
      if (!r.ok && r.error.status === 409) keep(tg, field, value, "the issue changed");
      return;
    }
    const t = todoQ.data;
    if (!t) return;
    const j = locate(tg);
    if (j === null) return keep(tg, field, value, "the line changed");
    if (l.kind === "heading") {
      const old = l.heading;
      const n = String(value).trim();
      if (old == null || n === "" || n === old) return;
      const r = await todoRenameHeading(qc, { name: old, new: n, revision: t.revision });
      if (r.ok) {
        const h = r.value.todo.lines.find((x) => x.kind === "heading" && x.heading === n);
        if (h) followIndex(h.index, r.value.todo);
      } else if (r.error.status === 409) keep(tg, field, value, "TODO.md changed");
      return;
    }
    if (l.kind !== "task") return;
    // The line is verified to be the one the edit started on (same text, same or only place).
    const req = taskEditRequest(t.lines[j], t.revision, field, value);
    if ("error" in req) return notify(req.error, "error");
    const r = await todoEditTask(qc, req);
    if (r.ok) followIndex(j, r.value.todo);
    else if (r.error.status === 409) keep(tg, field, value, "TODO.md changed");
  };

  /** A row's field committed: write it against the target its edit started with. */
  const commit = (key: string, field: QuickField, value: string | number) => {
    const e = editing()?.key === key ? editing() : ended?.key === key ? ended : null;
    ended = null;
    if (e && e === editing()) setEditing(null); // a commit ends the edit
    const i = keyIndex().get(key);
    const tg = e?.target ?? (i === undefined ? null : capture(i));
    if (tg) void write(tg, field, value);
  };

  const applyNow = (i: number, field: QuickField, value: string | number) => {
    const tg = capture(i);
    if (tg) void write(tg, field, value);
  };

  const reapply = () => {
    const k = kept();
    const i = cursorIndex();
    if (!k) return;
    const l = i === null ? undefined : lines()[i];
    if (i === null || !l || !(isItem(l) || (l.kind === "heading" && k.field === "title")))
      return notify("Put the cursor on the line to apply it to, then Re-apply.");
    setKept(null);
    if (k.field === "column") return startEdit(i, "mark"); // picked from the mark's menu
    startEdit(i, k.field, TEXT_FIELDS.has(k.field) ? k.text : undefined);
  };
  const copyKept = () => {
    const k = kept();
    if (!k) return;
    navigator.clipboard
      .writeText(k.text)
      .then(() => notify("Copied."))
      .catch(() => notify("Couldn't copy; select the text in the notice instead.", "error"));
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

  const remove = (i: number) => {
    const t = todoQ.data;
    const l = t?.lines[i];
    if (!t || !l) return;
    const name = l.kind === "heading" ? `heading ${l.heading}` : (summaryOf(l)?.short_ref ?? `“${l.title ?? l.text}”`);
    const said = (r: Awaited<ReturnType<typeof todoRemove>>) => {
      if (r.ok) notifyUndoable(qc, `removed ${name} from the TODO`, r.value.entry_id);
    };
    if (l.kind === "heading" && l.heading !== null)
      void todoRemoveHeading(qc, { name: l.heading, revision: t.revision }).then(said);
    else if (isItem(l)) void todoRemove(qc, { line: i, revision: t.revision }).then(said);
  };

  const move = (i: number, target: { before: number } | { heading: string }, t = todoQ.data) => {
    if (!t || !isItem(t.lines[i])) return;
    setCursorAt(i); // the cursor follows the moved line through the response
    void todoMove(qc, { line: i, ...target, revision: t.revision });
  };

  const reorder = (dir: "up" | "down") => {
    const i = cursorIndex();
    if (i === null || editing() || adding()) return;
    const target = moveTarget(lines(), i, dir);
    if (target) move(i, target);
  };

  /** Move `moving` (in that order) to `anchor`, each found again in the TODO the previous move
   * returned (`todo`: the TODO to start from); stops at the first failure. The cursor follows the
   * first line. */
  const dropLines = async (moving: LineRef[], anchor: DropAnchor, todo?: TodoData) => {
    let t = todo ?? todoQ.data;
    if (!t) return false;
    const first = findLine(t.lines, moving[0]);
    if (first !== null && !todo) setCursorAt(first);
    for (const step of dropPlan(moving, anchor)) {
      const i = findLine(t.lines, step.line);
      if (i === null) return false;
      const target = dropTarget(t.lines, i, step.anchor);
      if (!target) continue;
      const r = await todoMove(qc, { line: i, ...target, revision: t.revision });
      if (!r.ok) return false;
      t = r.value.todo;
    }
    const at = findLine(t.lines, moving[0]);
    if (at !== null) followIndex(at, t);
    return true;
  };

  /** A drop on row `target` (`where`: the half of an item row, or a heading), or with `"end"` in
   * the empty space below the section of `target`. A dragged line that is selected brings the whole
   * selection; a board issue already on the TODO moves, else is added there. */
  const onDrop = (target: number, d: DragData, where: DropWhere | "end") => {
    const t = todoQ.data;
    const l = t?.lines[target];
    if (!t || !l) return;
    const anchor = dropAnchor(t.lines, target, where);
    if (!anchor) return;
    if (d.type === "todo-line") {
      const dragged = t.lines[d.index];
      if (!dragged || !isItem(dragged)) return;
      const sel = selected(tabId());
      const many = sel.has(idOf(d.index));
      const moving = many ? selectedLines(t.lines, sel).map((i) => lineRef(t.lines[i])) : [lineRef(dragged)];
      void dropLines(moving, anchor).then((ok) => {
        // Task lines are selected by their index, which the moves changed.
        if (ok && many) setSelected(tabId(), new Set());
      });
    } else if (d.type === "issue") {
      const s = issueMap().get(d.address);
      if (!s) return notify(`${d.address} is not in the issue list`, "error");
      if (where === "into" && l.heading !== null) {
        void sendToTodo(qc, s, l.heading, t);
        return;
      }
      if (findLine(t.lines, { address: s.address }) !== null) {
        void dropLines([{ address: s.address }], anchor);
        return;
      }
      const heading = sectionHeadingOf(t.lines, target);
      void todoAdd(qc, { address: s.address, heading, revision: t.revision }).then((r) => {
        if (r.ok) void dropLines([{ address: s.address }], anchor, r.value.todo);
      });
    }
  };

  /** The empty space of the body (below a section's last row, under the last section): a drop
   * there goes to the end of the section of the nearest row above the pointer. */
  const [endMark, setEndMark] = createSignal<number | null>(null);
  /** The row above the point (y) when it is over no row; null over a row or above every row. */
  const rowAbove = (body: HTMLElement, y: number): number | null => {
    let above: number | null = null;
    for (const el of body.querySelectorAll<HTMLElement>(".todo-row[data-line]")) {
      const r = el.getBoundingClientRect();
      if (y >= r.top && y < r.bottom) return null;
      if (r.bottom <= y) above = Number(el.dataset.line);
    }
    return above;
  };
  /** The last shown row of the section line `i` is in (where the end marker shows). */
  const lastShownOf = (i: number): number | null => {
    const sec = sectionOf(i);
    if (!sec) return null;
    const shown = rows().filter((x) => x === sec.headingIndex || sec.items.includes(x));
    return shown.at(-1) ?? null;
  };
  let body!: HTMLDivElement;
  onMount(() => onCleanup(bodyDrop(body)));
  const markEnd = (el: Element, at: { dropTargets: { element: Element }[]; input: { clientY: number } }) => {
    const above = at.dropTargets[0]?.element === el ? rowAbove(body, at.input.clientY) : null;
    setEndMark(above === null ? null : lastShownOf(above));
  };
  const bodyDrop = (el: HTMLElement) =>
    dropTargetForElements({
      element: el,
      canDrop: ({ source }) => {
        const d = readDrag(source);
        return d?.type === "todo-line" || d?.type === "issue";
      },
      onDragEnter: ({ self, location }) => markEnd(self.element, location.current),
      onDrag: ({ self, location }) => markEnd(self.element, location.current),
      onDragLeave: () => setEndMark(null),
      onDrop: ({ source, self, location }) => {
        setEndMark(null);
        if (location.current.dropTargets[0]?.element !== self.element) return;
        const above = rowAbove(body, location.current.input.clientY);
        const d = readDrag(source);
        if (above !== null && d) onDrop(above, d, "end");
      },
    });

  const keyOf = (i: number | undefined) => (i === undefined ? null : keys()[i]);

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
      setAdding({ kind, heading, before: null, after: keyOf(shown.at(-1)) });
    } else {
      const sec = si >= 0 ? all[si] : null;
      const shown = sec ? r.filter((x) => x === sec.headingIndex || sec.items.includes(x)) : r;
      const next = sec ? (all.slice(si + 1).find((s) => s.heading !== null)?.heading ?? null) : null;
      setAdding({ kind, heading: null, before: next, after: keyOf(shown.at(-1) ?? r.at(-1)) });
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
  const openField = (f: QuickField) => onItem((i) => startEdit(i, f));
  const openPicker = (kind: "heading" | "repo" | "moveRepo") => {
    const i = cursorIndex();
    const tg = i === null ? null : capture(i);
    if (tg) setPicker({ kind, target: tg });
  };

  /** A selection's lines (or, without one, the cursor line) to `heading`: one move per line, in
   * file order, each found again in the TODO the previous move returned; stops at the first
   * failure. */
  const moveToHeading = async (heading: string) => {
    // A new heading (HeadingPicker's "New heading…") is added at the end first: lines keep their index.
    let t = todoQ.data && (await ensureHeading(qc, todoQ.data, heading));
    if (!t) return;
    const sel = selected(tabId());
    if (sel.size === 0) {
      const i = cursorIndex();
      if (i !== null && isItem(lines()[i])) move(i, { heading }, t);
      return;
    }
    const refs = linesToMove(t.lines, sel, heading);
    let n = 0;
    for (const ref of refs) {
      const i = findLine(t.lines, ref);
      if (i === null) break;
      const r = await todoMove(qc, { line: i, heading, revision: t.revision });
      if (!r.ok) break;
      t = r.value.todo;
      n++;
    }
    // Task lines are selected by their index, which the moves changed.
    if (n === refs.length) setSelected(tabId(), new Set());
    notify(`Moved ${n} of ${refs.length} to ${heading}`, n === refs.length ? undefined : "error");
  };

  /** Shift+F10 / ContextMenu: the cursor row's menu, at its "⋯" button (the row's bottom-left when hidden). */
  const menuAtCursor = () => {
    const i = cursorIndex();
    if (i === null) return;
    const row = document.querySelector(`[data-tab-view="${tabId()}"] [data-line="${i}"]`);
    if (!row) return;
    const more = row.querySelector(":scope > .row-more")?.getBoundingClientRect();
    const r = more && more.width > 0 ? more : row.getBoundingClientRect();
    openRowMenu({ tabId: tabId(), rowId: idOf(i), x: r.left, y: r.bottom });
  };

  /** Double click (Call 1): an edit its second click started is dropped unwritten; the issue opens. */
  const openByMouse = (i: number) => {
    const l = lines()[i];
    if (l?.kind !== "issue" || !l.address) return;
    setEditing(null);
    ended = null;
    setCursorAt(i);
    runCommandIn(tabId(), "open");
  };

  const handlers: Partial<Record<Command, Handler>> = {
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
    openAside: onCursor((_, l) => {
      if (l.kind === "issue" && l.address) {
        const address = l.address;
        layoutStore.update((x) => openAside(x, { kind: "issue", address }));
      }
    }),
    todo: () => notify("already on the TODO"),
    todoPick: () => notify("already on the TODO"),
    move: (arg) => (arg === undefined ? openField("mark")() : onItem((i) => applyNow(i, lines()[i]?.kind === "issue" ? "column" : "mark", arg))()),
    editTitle: onCursor((i, l) => (l.kind === "heading" || isItem(l)) && startEdit(i, "title")),
    close: onItem((i) => crossOut(i)),
    prio0: onItem((i) => applyNow(i, "priority", 0)),
    prio1: onItem((i) => applyNow(i, "priority", 1)),
    prio2: onItem((i) => applyNow(i, "priority", 2)),
    prio3: onItem((i) => applyNow(i, "priority", 3)),
    due: openField("due"),
    estimate: openField("estimate"),
    tags: openField("tags"),
    toHeading: (arg) => {
      if (arg !== undefined) return void moveToHeading(arg);
      onItem(() => {
        if (headings(lines()).length === 0) return notify("TODO.md has no heading yet; add one with A");
        openPicker("heading");
      })();
    },
    addTask: () => startAdding("task"),
    addHeading: () => startAdding("heading"),
    remove: onCursor((i) => remove(i)),
    toIssue: onCursor((_, l) => {
      if (l.kind !== "task") return notify("only a plain task line becomes an issue");
      if (localRepos().length === 0) return notify("no local repo to put the issue in", "error");
      openPicker("repo");
    }),
    checklist: onCursor((_, l) => {
      const s = summaryOf(l);
      if (l.kind !== "issue" || !s?.checklist) return notify("no checklist on this row");
      toggleChecklist(s.address);
    }),
    moveRepo: onCursor((_, l) => {
      const s = summaryOf(l);
      if (l.kind !== "issue" || !s || !config.data || !canMove(config.data, s))
        return notify("only a local issue moves, and only to another local repo");
      openPicker("moveRepo");
    }),
    // X: select every shown issue and task line, or clear when they all are (2.7 "select all filtered").
    selectAll: () => {
      const ids = rows()
        .filter((i) => isItem(lines()[i]))
        .map(idOf);
      const sel = selected(tabId());
      const allIn = ids.length > 0 && ids.every((id) => sel.has(id));
      setSelected(tabId(), allIn ? new Set() : new Set(ids));
    },
    escape: () => {
      if (unfolded() !== null) setUnfolded(null);
      else if (selected(tabId()).size > 0) setSelected(tabId(), new Set());
      else {
        const el = document.activeElement;
        if (el instanceof HTMLElement && el !== document.body) el.blur();
      }
    },
    lineUp: () => reorder("up"),
    lineDown: () => reorder("down"),
    rowMenu: menuAtCursor,
  };
  onMount(() => onCleanup(registerCommands(tabId(), handlers)));

  // ---- row menu ----------------------------------------------------------------------------

  const lineOfId = (rowId: string): TodoLineView | null => {
    const ref = refOfId(rowId);
    const i = ref === null ? null : findLine(lines(), ref);
    return i === null || !rows().includes(i) ? null : lines()[i];
  };
  const marksOf = (l: TodoLineView): MenuChoice[] => {
    const s = summaryOf(l);
    const c = config.data;
    if (!c) return [];
    const ms: MarkChoice[] =
      l.kind === "issue" && s
        ? workspaceMarks(c, s.workspace)
        : taskMarks(c);
    return ms.map((m) => ({ label: m.label, arg: m.column ?? m.mark, hint: `[${m.mark}]` }));
  };
  onMount(() =>
    onCleanup(
      registerRowMenu(tabId(), {
        facts: (rowId): RowFacts | null => {
          const l = lineOfId(rowId);
          if (!l || !(l.kind === "heading" || isItem(l))) return null;
          const s = summaryOf(l);
          return {
            view: "todo",
            kind: l.kind as RowFacts["kind"],
            address: l.kind === "issue" ? (l.address ?? null) : null,
            closed: l.kind === "task" ? !!l.struck : !!s?.closed,
            deletable: !!s && (s.local || s.new_issue),
            checklist: !!s?.checklist,
            movable: s && config.data ? canMove(config.data, s) : false,
          };
        },
        context: (rowId, t: MenuTarget): MenuContext => {
          const sel = selected(tabId());
          const l = lineOfId(rowId);
          return {
            choices:
              t.mode === "selection"
                ? config.data
                  ? columnChoicesFor(sel, issueMap(), config.data).map((c) => ({ label: c.name, arg: c.name, hint: `[${c.mark}]` }))
                  : []
                : l
                  ? marksOf(l)
                  : [],
            headings: headings(lines()),
            tags: t.mode === "selection" ? tagsInSelection(sel, issueMap(), todoQ.data) : [],
            hasLocalRepo: localRepos().length > 0,
          };
        },
      }),
    ),
  );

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

  /** The line a picker opened on, where it is now; null (with a notice) when it changed meanwhile. */
  const pickerLine = (tg: EditTarget): number | null => {
    const j = locate(tg);
    if (j === null) notify("The line changed while the picker was open; nothing was written.", "error");
    return j;
  };

  const pickerFor = (l: TodoLineView) => (
    <>
      <Show when={picker()?.kind === "heading"}>
        <HeadingPicker
          headings={headings(lines())}
          current={l.heading ?? undefined}
          open
          onPick={(h) => {
            const p = picker();
            setPicker(null);
            const j = p && pickerLine(p.target);
            const t = todoQ.data;
            // A new heading is added at the end first (its own log entry): line j keeps its index.
            if (j != null && t) void ensureHeading(qc, t, h).then((n) => n && move(j, { heading: h }, n));
          }}
          onClose={() => setPicker(null)}
        />
      </Show>
      <Show when={picker()?.kind === "repo"}>
        <RepoPicker
          repos={localRepos()}
          open
          onPick={(repo) => {
            const p = picker();
            setPicker(null);
            const j = p && pickerLine(p.target);
            const t = todoQ.data;
            if (j != null && t) void todoTaskToIssue(qc, { line: j, repo, revision: t.revision });
          }}
          onClose={() => setPicker(null)}
        />
      </Show>
      <Show when={picker()?.kind === "moveRepo" && picker()?.target.summary}>
        {(from) => (
          <MoveRepoPicker
            config={config.data!}
            from={from()}
            open
            onPick={(key) => {
              const s = from();
              setPicker(null);
              if (!issueMap().has(s.address))
                return notify("The issue changed while the picker was open; nothing was written.", "error");
              void moveTo(qc, s, key);
            }}
            onClose={() => setPicker(null)}
          />
        )}
      </Show>
    </>
  );

  return (
    <div class="view todo-view" data-tab-view={tabId()}>
      <div class="view-head">
        <span class="view-title">TODO</span>
        <button class="ctl" title={tip("Add a task", "addTask")} onClick={() => startAdding("task")}>
          + task
        </button>
        <button class="ctl" title={tip("Add a heading", "addHeading")} onClick={() => startAdding("heading")}>
          + heading
        </button>
        <button class="ctl" title={tip("Select all", "selectAll")} onClick={() => handlers.selectAll?.()}>
          Select all
        </button>
        <FilterBox tab={props.tab} />
        <span class="dim count">
          {itemCount()} {itemCount() === 1 ? "item" : "items"}
        </span>
      </div>
      <FilterProblems tab={props.tab} />
      <BulkBar tabId={tabId()} context="todo" ids={selected(tabId())} onClear={() => setSelected(tabId(), new Set())} />
      <Show when={kept()}>
        {(k) => (
          <div class="row todo-kept" role="alert">
            <span class="todo-kept-text" title={k().text}>
              Not written ({k().why} while you edited “{k().label}”). Your {k().field}: <b>{k().text}</b>
            </span>
            <button class="ctl" title="Open the field on the cursor line with this text" onClick={reapply}>
              Re-apply
            </button>
            <button class="ctl" onClick={copyKept}>
              Copy
            </button>
            <button class="ctl" onClick={() => setKept(null)}>
              Dismiss
            </button>
          </div>
        )}
      </Show>
      <div class="view-body" ref={body}>
        <Show when={todoQ.data && config.data} fallback={<div class="view-empty dim">{todoQ.isError ? String(todoQ.error) : "Loading…"}</div>}>
          <Show when={adding() && adding()?.after === null}>{addRow()}</Show>
          <For
            each={visibleKeys()}
            fallback={
              <Show when={!adding()}>
                <div class="view-empty dim">
                  {filter().terms.length ? "Nothing on the TODO matches the filter." : "Add a heading with A, or send issues here with t."}
                </div>
              </Show>
            }
          >
            {(key) => {
              const i = () => keyIndex().get(key) ?? -1;
              // The last line seen: a row whose line just went is disposed after its props are read.
              const l = createMemo<TodoLineView>((prev) => lines()[i()] ?? prev, lines()[i()]);
              const isCursor = () => cursorIndex() === i();
              const ed = () => {
                const e = editing();
                return e && e.key === key ? e : null;
              };
              return (
                <Show when={l()}>
                  <TodoRow
                    line={l()}
                    summary={summaryOf(l())}
                    config={config.data!}
                    count={sectionOf(i())?.items.length}
                    slots={slots().get(i()) ?? NO_SLOTS}
                    cursor={isCursor()}
                    selected={selected(tabId()).has(idOf(i()))}
                    pending={!!l().address && pendingSet().has(l().address as string)}
                    edit={ed()?.field ?? null}
                    draft={ed()?.draft}
                    onEditStart={(f) => startEditKey(key, f)}
                    onDraft={onDraft}
                    onEditEnd={endEdit}
                    onApply={(f, v) => commit(key, f, v)}
                    onRename={(n) => commit(key, "title", n)}
                    onClick={(e) => onRowClick(i(), e)}
                    onDrop={(d, w) => onDrop(i(), d, w)}
                    mark={endMark() === i() ? "bottom" : null}
                    onMenu={(x, y) => openRowMenu({ tabId: tabId(), rowId: idOf(i()), x, y })}
                    onOpen={() => openByMouse(i())}
                    unfolded={!!l().address && unfolded() === l().address}
                    onChecklist={() => {
                      const a = l().address;
                      if (!a) return;
                      setCursorAt(i());
                      toggleChecklist(a);
                    }}
                  >
                    <Show when={isCursor() && picker()}>{pickerFor(l())}</Show>
                  </TodoRow>
                  <Show when={l().kind === "issue" && l().address && unfolded() === l().address}>
                    <TodoChecklist address={l().address!} onClose={() => setUnfolded(null)} />
                  </Show>
                  <Show when={adding() && adding()?.after === key}>{addRow()}</Show>
                </Show>
              );
            }}
          </For>
        </Show>
      </div>
    </div>
  );
}

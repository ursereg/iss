// List mode of the project view (design 2.5): a virtualised table of the issues in scope with
// sortable columns, checkboxes and the bulk edit bar on the selection (design 2.7).
// Rows are this table's own grid of the Task 11 quick cells, so every column lines up with its
// header; edits go through the same actions as the board's IssueRow.
import { useQueryClient } from "@tanstack/solid-query";
import {
  createSolidTable,
  getCoreRowModel,
  getSortedRowModel,
  type ColumnDef,
  type SortingState,
} from "@tanstack/solid-table";
import { createVirtualizer } from "@tanstack/solid-virtual";
import { For, Show, createEffect, createMemo, createSignal, on, onCleanup, onMount } from "solid-js";
import type { ColumnView, ConfigView, IssueSummary } from "../../api/types";
import { applyIssueCloseToggle, applyIssueField, moveTo, sendToTodo, todoHeadingFor, type QuickField } from "../../data/actions";
import { panelHeight } from "../../data/checklist";
import { editIssue } from "../../data/mutations";
import { notify } from "../../data/notices";
import { useConfig, useTodo } from "../../data/queries";
import { columnChoicesFor, tagsInSelection } from "../../lib/bulk";
import { assigneeNames, assigneeTip, usernamesOf } from "../../lib/assignee";
import { checklistFraction } from "../../lib/checklist";
import { openAside, openView, setSort, type Tab } from "../../lib/layout";
import type { MenuContext, MenuTarget, RowFacts } from "../../lib/rowMenu";
import { all, range, toggle } from "../../lib/selection";
import { canMove } from "../../lib/moveTarget";
import { headings } from "../../lib/todo";
import { dashedColumn, markChoice, remoteColorVar } from "../../lib/views";
import { registerCommands, runCommandIn } from "../../state/commands";
import { layoutStore } from "../../state/layoutStore";
import {
  setShowAssigneeColumn,
  setShowChecklistColumn,
  showAssigneeColumn,
  showChecklistColumn,
} from "../../state/listColumns";
import { openRowMenu, registerRowMenu } from "../../state/rowMenu";
import { anchor, cursor, selected, setAnchor, setCursor, setSelected } from "../../state/selectionStore";
import { settings } from "../../state/settingsStore";
import { BulkBar } from "../../ui/BulkBar";
import { ChecklistPanel, ChecklistProgress } from "../../ui/Checklist";
import { MeMark } from "../../ui/MeMark";
import { ColumnPicker } from "../../ui/quick/ColumnPicker";
import { DueCell } from "../../ui/quick/DueCell";
import { EstCell } from "../../ui/quick/EstCell";
import { HeadingPicker } from "../../ui/quick/HeadingPicker";
import { InlineEdit } from "../../ui/quick/InlineEdit";
import { MarkCell } from "../../ui/quick/MarkCell";
import { MoveRepoPicker } from "../../ui/quick/MoveRepoPicker";
import { PriorityCell } from "../../ui/quick/PriorityCell";
import { TagsCell } from "../../ui/quick/TagsCell";
import { RefLink } from "../../ui/RefLink";
import { RowMore } from "../../ui/RowMore";
import { dblClickOpens, keepsContextMenu } from "../../ui/rowMouse";
import "./list.css";

type Editing = { address: string; field: QuickField | "column" | "heading" | "moveRepo" };

const OVERSCAN = 10;

/** Board column index of the issue in its own workspace (unknown columns last). */
function columnIndex(s: IssueSummary, config: ConfigView | undefined): number {
  const ws = config?.workspaces.find((w) => w.name === s.workspace);
  const i = ws ? ws.columns.findIndex((c) => c.name === s.column) : -1;
  return i < 0 ? Number.MAX_SAFE_INTEGER : i;
}

/** The default order: board column, then priority (high first), then repo and number. */
function defaultOrder(issues: IssueSummary[], config: ConfigView | undefined): IssueSummary[] {
  const idx = new Map(issues.map((s) => [s.address, columnIndex(s, config)]));
  return issues.slice().sort(
    (a, b) =>
      idx.get(a.address)! - idx.get(b.address)! ||
      b.priority - a.priority ||
      a.key.localeCompare(b.key) ||
      (a.iid ?? 0) - (b.iid ?? 0) ||
      a.address.localeCompare(b.address),
  );
}

const orNone = <T,>(v: T | null): T | undefined => (v === null ? undefined : v);

interface Col {
  id: string;
  label: string;
  title: string;
}

// Header labels; widths are the grid template in list.css (same order, after the checkbox).
const CHECKLIST_COL: Col = { id: "checklist", label: "☑", title: "Checklist done/total" };
const ASSIGNEE_COL: Col = { id: "assignee", label: "assignee", title: "Assignees (me: you)" };
const COLS: Col[] = [
  { id: "ref", label: "ref", title: "Repo and number" },
  { id: "title", label: "title", title: "Title" },
  CHECKLIST_COL,
  ASSIGNEE_COL,
  { id: "tags", label: "tags", title: "Tags" },
  { id: "column", label: "column", title: "Board column (board order)" },
  { id: "priority", label: "pri", title: "Priority" },
  { id: "due", label: "due", title: "Due date" },
  { id: "estimate", label: "est", title: "Estimate" },
  { id: "updated", label: "updated", title: "Last updated" },
  { id: "todo", label: "on TODO", title: "Heading on the TODO" },
];

export function ListMode(props: {
  tab: Tab;
  focused: boolean;
  issues: IssueSummary[];
  /** A line shown after the title (search snippets). */
  note?: (address: string) => string | undefined;
}) {
  const qc = useQueryClient();
  const config = useConfig();
  const todo = useTodo();
  const tabId = () => props.tab.id;
  const cfg = () => config.data;

  const columnDefs: ColumnDef<IssueSummary, unknown>[] = [
    { id: "ref", accessorFn: (s) => `${s.key}#${String(s.iid ?? 0).padStart(9, "0")}`, sortingFn: "alphanumeric" },
    { id: "title", accessorFn: (s) => s.title.toLowerCase(), sortingFn: "text" },
    { id: "checklist", accessorFn: (s) => checklistFraction(s.checklist), sortingFn: "basic", sortUndefined: "last" },
    {
      id: "assignee",
      accessorFn: (s) => orNone(s.assignees.length ? assigneeNames(s, usernamesOf(cfg())).join(", ") : null),
      sortingFn: "text",
      sortUndefined: "last",
    },
    { id: "tags", accessorFn: (s) => orNone(s.tags.length ? s.tags.join(" ") : null), sortUndefined: "last" },
    { id: "column", accessorFn: (s) => columnIndex(s, cfg()), sortingFn: "basic" },
    { id: "priority", accessorFn: (s) => s.priority, sortingFn: "basic" },
    { id: "due", accessorFn: (s) => orNone(s.due), sortingFn: "basic", sortUndefined: "last" },
    { id: "estimate", accessorFn: (s) => (s.estimate > 0 ? s.estimate : undefined), sortingFn: "basic", sortUndefined: "last" },
    { id: "updated", accessorFn: (s) => orNone(s.updated), sortingFn: "basic", sortUndefined: "last" },
    { id: "todo", accessorFn: (s) => orNone(s.todo_heading ?? (s.on_todo ? "" : null)), sortingFn: "basic", sortUndefined: "last" },
  ];

  // An optional column is in the header (and sorts) only while shown (Decision 12).
  const cols = createMemo(() =>
    COLS.filter(
      (c) => (c !== CHECKLIST_COL || showChecklistColumn()) && (c !== ASSIGNEE_COL || showAssigneeColumn()),
    ),
  );

  const sorting = createMemo<SortingState>(() => {
    const s = props.tab.sort;
    return s && cols().some((c) => c.id === s.id) ? [{ id: s.id, desc: s.desc }] : [];
  });

  const data = createMemo(() => defaultOrder(props.issues, cfg()));
  const issueMap = createMemo(() => new Map(props.issues.map((s) => [s.address, s])));

  const table = createSolidTable<IssueSummary>({
    get data() {
      return data();
    },
    columns: columnDefs,
    state: {
      get sorting() {
        return sorting();
      },
    },
    getRowId: (s) => s.address,
    getCoreRowModel: getCoreRowModel(),
    getSortedRowModel: getSortedRowModel(),
    enableMultiSort: false,
  });

  const rows = createMemo(() => {
    sorting();
    return table.getRowModel().rows.map((r) => r.original);
  });
  const order = createMemo(() => rows().map((s) => s.address));
  const indexOf = createMemo(() => new Map(order().map((a, i) => [a, i])));

  // Header click: ascending → descending → none (back to the default order).
  const cycleSort = (id: string) => {
    const cur = props.tab.sort;
    const next = cur?.id !== id ? { id, desc: false } : cur.desc ? null : { id, desc: true };
    layoutStore.update((l) => setSort(l, tabId(), next));
  };

  // Selection never holds an issue the list doesn't show (filter, scope, closed toggle).
  createEffect(
    on(indexOf, (idx) => {
      const sel = selected(tabId());
      if ([...sel].some((a) => !idx.has(a))) setSelected(tabId(), new Set([...sel].filter((a) => idx.has(a))));
    }),
  );
  const selCount = () => selected(tabId()).size;
  const allSelected = () => order().length > 0 && selCount() === order().length;

  let scrollRef: HTMLDivElement | undefined;
  // Handed to the virtualizer only once mounted: while the ref runs the element still belongs to
  // the template's document (no window), and the virtualizer would keep that.
  const [scrollEl, setScrollEl] = createSignal<HTMLDivElement | null>(null);
  onMount(() => setScrollEl(scrollRef ?? null));
  const rowPx = () => settings().density;

  // The unfolded checklist (Decision 4: one address per view tab). Its panel sits in the virtual
  // item below the row, so the item is that much taller and the following rows move down
  // (Decision 6). The estimate is items × row; the panel's measured height replaces it once
  // rendered (the "changed elsewhere" note adds a line).
  const [unfolded, setUnfolded] = createSignal<string | null>(null);
  const [panelPx, setPanelPx] = createSignal<number | null>(null);
  const unfoldedCount = () => {
    const a = unfolded();
    return (a !== null && issueMap().get(a)?.checklist?.[1]) || 0;
  };
  const extraPx = () => (unfolded() === null ? 0 : (panelPx() ?? panelHeight(unfoldedCount(), rowPx())));
  const virtualizer = createVirtualizer<HTMLDivElement, HTMLDivElement>({
    get count() {
      return rows().length;
    },
    get getScrollElement() {
      const el = scrollEl();
      return () => el;
    },
    get estimateSize() {
      const px = rowPx();
      const u = unfolded();
      const extra = extraPx();
      const list = order();
      return (i: number) => px + (u !== null && list[i] === u ? extra : 0);
    },
    // The sticky header sits above the rows inside the scroll box.
    get scrollMargin() {
      return rowPx();
    },
    get scrollPaddingStart() {
      return rowPx();
    },
    overscan: OVERSCAN,
    getItemKey: (i) => order()[i] ?? i,
  });
  createEffect(on([rowPx, unfolded, extraPx], () => virtualizer.measure(), { defer: true }));
  // A row that leaves the list (filter, move, delete) folds.
  createEffect(
    on(indexOf, (idx) => {
      const u = unfolded();
      if (u !== null && !idx.has(u)) setUnfolded(null);
    }),
  );
  createEffect(on(unfolded, () => setPanelPx(null), { defer: true }));
  const toggleUnfold = (s: IssueSummary) => {
    if (unfolded() === s.address) return setUnfolded(null);
    if (!s.checklist) return notify("no checklist on this row");
    setUnfolded(s.address);
  };
  // The panel's real height (loading line, note), watched while it is shown.
  const measurePanel = (el: HTMLElement) => {
    const ro = new ResizeObserver(() => setPanelPx(el.offsetHeight || null));
    ro.observe(el);
    onCleanup(() => ro.disconnect());
  };

  const current = (): IssueSummary | null => {
    const c = cursor(tabId());
    const i = c === null ? undefined : indexOf().get(c);
    return i === undefined ? null : rows()[i];
  };

  const moveCursor = (i: number) => {
    const s = rows()[i];
    if (!s) return;
    setCursor(tabId(), s.address);
    setAnchor(tabId(), s.address);
    virtualizer.scrollToIndex(i, { align: "auto" });
  };

  const step = (d: number) => {
    const n = rows().length;
    if (n === 0) return;
    const c = cursor(tabId());
    const i = c === null ? undefined : indexOf().get(c);
    moveCursor(i === undefined ? 0 : Math.max(0, Math.min(n - 1, i + d)));
  };

  const [editing, setEditing] = createSignal<Editing | null>(null);
  const editOf = (s: IssueSummary) => {
    const e = editing();
    return e && e.address === s.address ? e.field : null;
  };
  const endEdit = () => setEditing(null);

  const withCurrent = (fn: (s: IssueSummary) => void) => () => {
    const s = current();
    if (s) fn(s);
  };
  const field = (f: Editing["field"]) => withCurrent((s) => setEditing({ address: s.address, field: f }));
  const prio = (p: number) => withCurrent((s) => cfg() && void applyIssueField(qc, s, "priority", p, cfg()!));

  const send = async (s: IssueSummary, heading: string | null) => {
    const t = todo.data;
    if (!t) return notify("the TODO hasn't loaded yet", "error");
    if ((await sendToTodo(qc, s, heading, t)) === "ask") setEditing({ address: s.address, field: "heading" });
  };
  const askHeading = (s: IssueSummary) => {
    const t = todo.data;
    if (!t) return notify("the TODO hasn't loaded yet", "error");
    if (s.on_todo) return void sendToTodo(qc, s, null, t); // says where it already is
    if (headings(t.lines).length === 0) return void send(s, null);
    setEditing({ address: s.address, field: "heading" });
  };

  const moveToColumn = (s: IssueSummary, column: string) => {
    endEdit();
    if (column !== s.column)
      void editIssue(qc, { address: s.address, revision: s.revision, changes: { column }, add_tags: [], remove_tags: [] });
  };

  const toggleOne = (s: IssueSummary) => {
    setSelected(tabId(), toggle(selected(tabId()), s.address));
    setAnchor(tabId(), s.address);
  };

  const openIssue = (s: IssueSummary) => layoutStore.update((l) => openView(l, { kind: "issue", address: s.address }));
  const openIssueAside = (s: IssueSummary) => layoutStore.update((l) => openAside(l, { kind: "issue", address: s.address }));

  // The row menu (usability spec "Row menu"): what a row is, and what its submenus offer.
  const facts = (rowId: string): RowFacts | null => {
    const s = issueMap().get(rowId);
    if (!s || !indexOf().has(rowId)) return null;
    const c = cfg();
    return {
      view: "list",
      kind: "issue",
      address: s.address,
      closed: s.closed,
      deletable: s.local || s.new_issue,
      checklist: !!s.checklist,
      movable: c ? canMove(c, s) : false,
    };
  };
  const menuContext = (rowId: string, t: MenuTarget): MenuContext => {
    const c = cfg();
    const sel = selected(tabId());
    const ws = c?.workspaces.find((w) => w.name === issueMap().get(rowId)?.workspace);
    const cols = t.mode === "selection" ? (c ? columnChoicesFor(sel, issueMap(), c) : []) : (ws?.columns ?? []);
    return {
      choices: cols.map((col) => ({ label: col.name, arg: col.name })),
      headings: todo.data ? headings(todo.data.lines) : [],
      tags: t.mode === "selection" ? tagsInSelection(sel, issueMap(), todo.data) : [],
      hasLocalRepo: false,
    };
  };
  const openMenuAt = (s: IssueSummary, x: number, y: number) => openRowMenu({ tabId: tabId(), rowId: s.address, x, y });

  // The menu key: the cursor row is scrolled into view first (rows are virtualised, so it may
  // not be rendered yet), then the menu opens below its title.
  const menuOnCursor = (s: IssueSummary) => {
    const i = indexOf().get(s.address);
    if (i === undefined) return;
    virtualizer.scrollToIndex(i, { align: "auto" });
    let tries = 0;
    const place = () => {
      const row = scrollRef?.querySelector<HTMLElement>(`.list-row[data-address="${CSS.escape(s.address)}"]`);
      if (!row && ++tries < 10) return void requestAnimationFrame(place);
      const r = (row?.querySelector(".list-title") ?? row)?.getBoundingClientRect();
      if (r) openMenuAt(s, r.left, r.bottom);
    };
    requestAnimationFrame(place);
  };

  // Move to repo…: the picker opens in the cursor row, scrolled into view first.
  const askMoveRepo = (s: IssueSummary) => {
    const c = cfg();
    if (!c || !canMove(c, s)) return notify("only a local issue moves, and only to another local repo");
    const i = indexOf().get(s.address);
    if (i !== undefined) virtualizer.scrollToIndex(i, { align: "auto" });
    setEditing({ address: s.address, field: "moveRepo" });
  };
  const moveRepo = (s: IssueSummary, key: string) => {
    endEdit();
    void moveTo(qc, s, key);
  };

  // Delete… on a row outside a selection: that row becomes the selection, so the bulk bar asks
  // its confirmation (the bar's handlers take `delete` once there is a selection).
  let deleting = false;
  const deleteOne = (s: IssueSummary) => {
    if (deleting || !(s.local || s.new_issue)) return;
    deleting = true;
    try {
      setSelected(tabId(), new Set([s.address]));
      setAnchor(tabId(), s.address);
      runCommandIn(tabId(), "delete");
    } finally {
      deleting = false;
    }
  };

  onMount(() => {
    onCleanup(registerRowMenu(tabId(), { facts, context: menuContext }));
    onCleanup(
      registerCommands(tabId(), {
        down: () => step(1),
        up: () => step(-1),
        select: withCurrent(toggleOne),
        open: withCurrent(openIssue),
        openAside: withCurrent(openIssueAside),
        move: (arg) => (arg !== undefined ? withCurrent((s) => moveToColumn(s, arg))() : field("column")()),
        todo: (arg) =>
          withCurrent((s) => {
            const t = todo.data;
            void send(s, arg !== undefined ? arg : t ? todoHeadingFor(t) : null);
          })(),
        todoPick: (arg) => withCurrent((s) => (arg !== undefined ? void send(s, arg) : askHeading(s)))(),
        rowMenu: withCurrent(menuOnCursor),
        checklist: withCurrent(toggleUnfold),
        moveRepo: withCurrent(askMoveRepo),
        delete: withCurrent(deleteOne),
        editTitle: field("title"),
        close: withCurrent((s) => void applyIssueCloseToggle(qc, s)),
        prio0: prio(0),
        prio1: prio(1),
        prio2: prio(2),
        prio3: prio(3),
        due: field("due"),
        estimate: field("estimate"),
        tags: field("tags"),
        // X: select all shown, or clear when all are (2.7 "select all filtered").
        selectAll: () => setSelected(tabId(), allSelected() ? new Set() : all(order())),
        escape: () => {
          if (unfolded() !== null) setUnfolded(null);
          else if (selCount() > 0) setSelected(tabId(), new Set());
          else {
            const el = document.activeElement;
            if (el instanceof HTMLElement && el !== document.body) el.blur();
          }
        },
      }),
    );
  });

  const onRowClick = (s: IssueSummary, e: MouseEvent) => {
    const id = tabId();
    if (e.shiftKey) {
      setSelected(id, range(selected(id), order(), anchor(id), s.address));
      setCursor(id, s.address);
    } else if (e.ctrlKey || e.metaKey) {
      toggleOne(s);
      setCursor(id, s.address);
    } else {
      setCursor(id, s.address);
      setAnchor(id, s.address);
    }
  };

  const onCheck = (s: IssueSummary, e: MouseEvent) => {
    e.stopPropagation();
    const id = tabId();
    if (e.shiftKey) setSelected(id, range(selected(id), order(), anchor(id), s.address));
    else setSelected(id, toggle(selected(id), s.address));
    setAnchor(id, s.address);
    setCursor(id, s.address);
  };

  const sortMark = (id: string) => {
    const s = props.tab.sort;
    return s?.id === id ? (s.desc ? " ▾" : " ▴") : "";
  };

  return (
    <div class="list-mode" data-list-tab={tabId()}>
      <BulkBar tabId={tabId()} context="list" ids={selected(tabId())} onClear={() => setSelected(tabId(), new Set())} />
      <div class="list-scroll" ref={scrollRef}>
        <div
          class="list-head list-grid"
          classList={{ "with-checklist": showChecklistColumn(), "with-assignee": showAssigneeColumn() }}
          role="row"
        >
          <span class="list-check">
            <input
              type="checkbox"
              title="Select all shown"
              checked={allSelected()}
              ref={(el) => createEffect(() => (el.indeterminate = selCount() > 0 && !allSelected()))}
              onClick={() => setSelected(tabId(), allSelected() ? new Set() : all(order()))}
            />
          </span>
          <For each={cols()}>
            {(c) => (
              <span
                class="list-th"
                role="columnheader"
                title={c.title}
                aria-sort={props.tab.sort?.id === c.id ? (props.tab.sort.desc ? "descending" : "ascending") : "none"}
                data-col={c.id}
                onClick={() => cycleSort(c.id)}
              >
                {c.label}
                {sortMark(c.id)}
              </span>
            )}
          </For>
          <span class="list-col-toggles">
            <button
              type="button"
              class="list-as-toggle"
              classList={{ on: showAssigneeColumn() }}
              aria-pressed={showAssigneeColumn()}
              title={showAssigneeColumn() ? "Hide assignee column" : "Show assignee column"}
              onClick={() => setShowAssigneeColumn(!showAssigneeColumn())}
            >
              @
            </button>
            <button
              type="button"
              class="list-col-toggle"
              classList={{ on: showChecklistColumn() }}
              aria-pressed={showChecklistColumn()}
              title={showChecklistColumn() ? "Hide checklist column" : "Show checklist column"}
              onClick={() => setShowChecklistColumn(!showChecklistColumn())}
            >
              ☑
            </button>
          </span>
        </div>
        <div class="list-body" style={{ height: `${virtualizer.getTotalSize()}px` }}>
          <For each={virtualizer.getVirtualItems()}>
            {(item) => (
              <Show when={rows()[item.index]}>
                {(s) => (
                  <Show when={cfg()}>
                    {(conf) => (
                      <>
                        <ListRow
                          s={s()}
                          config={conf()}
                          top={item.start - virtualizer.options.scrollMargin}
                          checklistColumn={showChecklistColumn()}
                          assigneeColumn={showAssigneeColumn()}
                          unfolded={unfolded() === s().address}
                          onChecklist={() => toggleUnfold(s())}
                          onMoveRepo={(key) => moveRepo(s(), key)}
                          cursor={cursor(tabId()) === s().address}
                          selected={selected(tabId()).has(s().address)}
                          edit={editOf(s())}
                          headings={todo.data ? headings(todo.data.lines) : []}
                          note={props.note?.(s().address)}
                          onEditEnd={endEdit}
                          onClick={(e) => onRowClick(s(), e)}
                          onCheck={(e) => onCheck(s(), e)}
                          onMenu={(x, y) => openMenuAt(s(), x, y)}
                          onOpen={() => openIssue(s())}
                          onColumn={(c) => moveToColumn(s(), c)}
                          onHeading={(h) => {
                            endEdit();
                            void send(s(), h);
                          }}
                        />
                        <Show when={unfolded() === s().address}>
                          <div
                            class="list-panel"
                            ref={measurePanel}
                            style={{ transform: `translateY(${item.start - virtualizer.options.scrollMargin + rowPx()}px)` }}
                          >
                            <ChecklistPanel address={s().address} onClose={() => setUnfolded(null)} />
                          </div>
                        </Show>
                      </>
                    )}
                  </Show>
                )}
              </Show>
            )}
          </For>
        </div>
        <Show when={rows().length === 0}>
          <div class="view-empty dim">No issues.</div>
        </Show>
      </div>
    </div>
  );
}

function ListRow(props: {
  s: IssueSummary;
  config: ConfigView;
  top: number;
  /** The checklist column is shown: progress goes there, not after the title. */
  checklistColumn: boolean;
  /** The assignee column is shown. */
  assigneeColumn: boolean;
  unfolded: boolean;
  onChecklist(): void;
  onMoveRepo(key: string): void;
  cursor: boolean;
  selected: boolean;
  edit: Editing["field"] | null;
  headings: string[];
  note?: string;
  onEditEnd(): void;
  onClick(e: MouseEvent): void;
  onCheck(e: MouseEvent): void;
  /** Opens the row menu at a point. */
  onMenu(x: number, y: number): void;
  /** Opens the issue (as Enter does). */
  onOpen(): void;
  onColumn(c: string): void;
  onHeading(h: string): void;
}) {
  const qc = useQueryClient();
  const [titleEdit, setTitleEdit] = createSignal(false);
  const columns = createMemo<ColumnView[]>(
    () => props.config.workspaces.find((w) => w.name === props.s.workspace)?.columns ?? [],
  );
  // A column's `label` is its GitLab label; the list shows the column's name.
  const marks = createMemo(() => columns().map((c, _, all) => markChoice(all, c)));
  const names = () => usernamesOf(props.config);
  const apply = (f: QuickField, v: string | number) => void applyIssueField(qc, props.s, f, v, props.config);
  const opened = (f: Editing["field"]) => props.edit === f;
  const end = () => props.onEditEnd();
  // A field, button or picker of the row keeps its own double-click and context menu (ui/rowMouse.ts);
  // the title's field a click of the double-click opened is not one of them (Call 1).
  let titleClickAt = Number.NEGATIVE_INFINITY;

  return (
    <div
      class="row list-row list-grid"
      classList={{
        cursor: props.cursor,
        selected: props.selected,
        "with-checklist": props.checklistColumn,
        "with-assignee": props.assigneeColumn,
      }}
      style={{ transform: `translateY(${props.top}px)` }}
      data-address={props.s.address}
      title={assigneeTip(props.s, names())}
      onClick={(e) => props.onClick(e)}
      onContextMenu={(e) => {
        if (keepsContextMenu(e.target)) return;
        e.preventDefault();
        props.onMenu(e.clientX, e.clientY);
      }}
      onDblClick={(e) => {
        if (!dblClickOpens(e, titleClickAt)) return;
        // Call 1: the double-click wins; an edit its second click started ends unwritten.
        e.preventDefault();
        setTitleEdit(false);
        end();
        props.onOpen();
      }}
    >
      <span class="list-check">
        <input type="checkbox" checked={props.selected} onClick={(e) => props.onCheck(e)} title="Select (x)" />
      </span>
      <RefLink address={props.s.address} text={props.s.short_ref} color={remoteColorVar(props.s.remote, props.config)} />
      <span class="list-title">
        <InlineEdit
          value={props.s.title}
          editing={titleEdit() || opened("title")}
          grow
          class="issue-title"
          textClass={props.s.closed ? "struck" : ""}
          onStart={(e) => {
            if (props.cursor && !e.shiftKey && !e.ctrlKey && !e.metaKey) {
              titleClickAt = e.timeStamp;
              setTitleEdit(true);
            }
          }}
          onCommit={(v) => {
            setTitleEdit(false);
            end();
            apply("title", v);
          }}
          onCancel={() => {
            setTitleEdit(false);
            end();
          }}
        />
        {/* Inside the title's cell, after the title: no column (the last one included) is covered. */}
        <RowMore onOpen={(x, y) => props.onMenu(x, y)} />
        {/* With the assignee column shown, "me" is there instead (as the checklist column does). */}
        <Show when={!props.assigneeColumn}>
          <MeMark s={props.s} names={names()} />
        </Show>
        <Show when={!props.checklistColumn && props.s.checklist}>
          {(c) => <ChecklistProgress counts={c()} open={props.unfolded} onToggle={props.onChecklist} />}
        </Show>
        <Show when={props.s.bubble}>
          <span class="bubble" title="new comment">
            ◆
          </span>
        </Show>
        <Show when={props.s.unpushed.length > 0}>
          <span class="prio" title={`not pushed: ${props.s.unpushed.join(", ")}`}>
            ·
          </span>
        </Show>
        <Show when={props.s.conflict}>
          <span style={{ color: "var(--special)" }} title="conflict">
            !
          </span>
        </Show>
        <Show when={props.note}>
          {(n) => (
            <span
              class="dim list-note"
              style={{ "min-width": 0, overflow: "hidden", "text-overflow": "ellipsis", "white-space": "nowrap" }}
              title={n()}
            >
              {n()}
            </span>
          )}
        </Show>
        <MoveRepoPicker
          config={props.config}
          from={props.s}
          open={opened("moveRepo")}
          onPick={props.onMoveRepo}
          onClose={end}
        />
      </span>
      <Show when={props.checklistColumn}>
        <span class="list-checklist">
          <Show when={props.s.checklist}>
            {(c) => <ChecklistProgress counts={c()} open={props.unfolded} onToggle={props.onChecklist} />}
          </Show>
        </span>
      </Show>
      <Show when={props.assigneeColumn}>
        <span class="dim list-clip list-assignee">
          <For each={assigneeNames(props.s, names())}>
            {(n, i) => (
              <>
                {i() > 0 ? ", " : ""}
                <span classList={{ "me-mark": n === "me" }}>{n}</span>
              </>
            )}
          </For>
        </span>
      </Show>
      <span class="list-clip">
        <TagsCell tags={props.s.tags} repo={props.s.repo} open={opened("tags")} onClose={end} onCommit={(v) => apply("tags", v)} />
      </span>
      <span class="list-clip list-column">
        <MarkCell
          mark={props.s.mark}
          marks={marks()}
          column={props.s.column}
          dashed={dashedColumn(columns(), props.s.column)}
          onPick={(m) => apply("column", m.label)}
        />
        <span class="dim">{props.s.column}</span>
        <ColumnPicker
          columns={columns()}
          current={props.s.column}
          open={opened("column")}
          beside
          onPick={props.onColumn}
          onClose={end}
        />
      </span>
      <span class="list-prio">
        <PriorityCell value={props.s.priority} open={opened("priority")} onClose={end} onPick={(p) => apply("priority", p)} />
      </span>
      <span class="list-clip">
        <DueCell value={props.s.due} open={opened("due")} onClose={end} onCommit={(v) => apply("due", v)} />
      </span>
      <span class="list-clip">
        <EstCell value={props.s.estimate_text} open={opened("estimate")} onClose={end} onCommit={(v) => apply("estimate", v)} />
      </span>
      <span class="dim list-clip" title={props.s.updated ?? ""}>
        {props.s.updated ? props.s.updated.slice(0, 10) : ""}
      </span>
      <span class="dim list-clip" title={props.s.todo_heading ?? ""}>
        <Show when={props.s.on_todo}>
          <span class="dot-todo" />
        </Show>
        {props.s.todo_heading ?? ""}
        <HeadingPicker headings={props.headings} open={opened("heading")} onPick={props.onHeading} onClose={end} />
      </span>
    </div>
  );
}

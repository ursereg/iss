// Board mode of the project view (design 2.5): the scope's columns left to right, equal widths,
// each a header (label, count) and its issues sorted priority, due, number (Decision 13); not
// virtualised (Decision 14). Rows are IssueRow; `m` or a drag moves an issue to another column,
// `t`/`T` send it to the TODO. The cursor is the tab's selectionStore cursor (what Preview shows).
// Cards have the row menu (right click, "⋯", the menu key) and open on a double-click; `X` selects
// every card shown and the bulk bar acts on a selection, as in List (usability plan Task 11).
// One card per board tab can unfold its checklist below it (`l`, its progress, the menu); a card
// can move to another local repo (Move to repo…).
import { draggable, dropTargetForElements } from "@atlaskit/pragmatic-drag-and-drop/adapter/element-adapter";
import { useQueryClient } from "@tanstack/solid-query";
import { For, Show, createEffect, createMemo, createSignal, on, onCleanup, onMount } from "solid-js";
import type { ColumnView, ConfigView, IssueSummary } from "../../api/types";
import {
  applyIssueCloseToggle,
  applyIssueField,
  moveTo,
  sendToTodo,
  todoHeadingFor,
  type QuickField,
} from "../../data/actions";
import { editIssue } from "../../data/mutations";
import { notify } from "../../data/notices";
import { useConfig, useIssueMap, useTodo } from "../../data/queries";
import { columnChoicesFor, tagsInSelection } from "../../lib/bulk";
import { isTextTarget } from "../../lib/keys";
import { openAside, openView, type Tab } from "../../lib/layout";
import { canMove } from "../../lib/moveTarget";
import type { MenuContext, MenuTarget, RowFacts } from "../../lib/rowMenu";
import { all, range, toggle } from "../../lib/selection";
import { headings } from "../../lib/todo";
import { dashedColumn } from "../../lib/views";
import { registerCommands, runCommandIn } from "../../state/commands";
import { layoutStore } from "../../state/layoutStore";
import { openRowMenu, registerRowMenu } from "../../state/rowMenu";
import { anchor, cursor, selected, setAnchor, setCursor, setSelected } from "../../state/selectionStore";
import { dragData, readDrag } from "../../shell/dnd";
import { BulkBar } from "../../ui/BulkBar";
import { ChecklistPanel } from "../../ui/Checklist";
import { ColumnPicker } from "../../ui/quick/ColumnPicker";
import { HeadingPicker } from "../../ui/quick/HeadingPicker";
import { IssueRow } from "../../ui/IssueRow";
import { MoveRepoPicker } from "../../ui/quick/MoveRepoPicker";
import "./board.css";

/** Priority desc, due asc (none last), number asc (none last), then address (Decision 13). */
export function boardOrder(a: IssueSummary, b: IssueSummary): number {
  if (a.priority !== b.priority) return b.priority - a.priority;
  if (a.due !== b.due) {
    if (a.due === null) return 1;
    if (b.due === null) return -1;
    return a.due < b.due ? -1 : 1;
  }
  if (a.iid !== b.iid) {
    if (a.iid === null) return 1;
    if (b.iid === null) return -1;
    return a.iid - b.iid;
  }
  return a.address < b.address ? -1 : a.address > b.address ? 1 : 0;
}

/** Send an issue to `column` with the revision the user saw; refuses a column its workspace lacks. */
function moveToColumn(qc: ReturnType<typeof useQueryClient>, s: IssueSummary, column: string, config: ConfigView) {
  if (s.column === column) return;
  const ws = config.workspaces.find((w) => w.name === s.workspace);
  if (ws && !ws.columns.some((c) => c.name === column)) {
    notify(`workspace ${s.workspace} has no column ${column}`, "error");
    return;
  }
  void editIssue(qc, { address: s.address, revision: s.revision, changes: { column }, add_tags: [], remove_tags: [] });
}

export function BoardMode(props: { tab: Tab; focused: boolean; issues: IssueSummary[]; columns: ColumnView[] }) {
  const qc = useQueryClient();
  const config = useConfig();
  const todo = useTodo();
  const issueMap = useIssueMap();
  const tabId = () => props.tab.id;

  const cols = createMemo(() =>
    props.columns.map((c) => ({
      col: c,
      issues: props.issues.filter((s) => s.column === c.name).sort(boardOrder),
    })),
  );
  const order = createMemo(() => cols().flatMap((c) => c.issues.map((s) => s.address)));
  const byAddress = createMemo(() => new Map(props.issues.map((s) => [s.address, s])));

  // Selection never holds an issue the board doesn't show (scope, filter, closed toggle), as in List.
  createEffect(
    on(order, (shown) => {
      const has = new Set(shown);
      const sel = selected(tabId());
      if ([...sel].some((a) => !has.has(a))) setSelected(tabId(), new Set([...sel].filter((a) => has.has(a))));
    }),
  );

  // Where the cursor is: [column index, row index], or null when it is on nothing shown.
  const pos = createMemo((): [number, number] | null => {
    const c = cursor(tabId());
    if (c === null) return null;
    const cs = cols();
    for (let ci = 0; ci < cs.length; ci++) {
      const ri = cs[ci].issues.findIndex((s) => s.address === c);
      if (ri >= 0) return [ci, ri];
    }
    return null;
  });
  const current = (): IssueSummary | null => {
    const p = pos();
    return p ? cols()[p[0]].issues[p[1]] : null;
  };

  // Field editors opened from a key, the column picker (`m`) and the heading picker (`t`/`T`).
  const [edit, setEdit] = createSignal<{ address: string; field: QuickField } | null>(null);
  const [moving, setMoving] = createSignal<string | null>(null);
  const [sending, setSending] = createSignal<string | null>(null);
  // The card whose checklist is unfolded (one per board tab) and the card the repo picker is on.
  const [unfolded, setUnfolded] = createSignal<string | null>(null);
  const [movingRepo, setMovingRepo] = createSignal<string | null>(null);
  // A card that leaves the board (moved, filtered out, deleted) folds.
  createEffect(() => {
    const u = unfolded();
    if (u !== null && !byAddress().has(u)) setUnfolded(null);
  });
  const toggleChecklist = (s: IssueSummary) => {
    if (unfolded() === s.address) return setUnfolded(null);
    if (!s.checklist) return notify("no checklist on this row");
    setUnfolded(s.address);
  };

  const moveCursor = (address: string) => {
    setCursor(tabId(), address);
    setAnchor(tabId(), address);
    queueMicrotask(() =>
      document
        .querySelector(`[data-board-tab="${CSS.escape(tabId())}"] [data-address="${CSS.escape(address)}"]`)
        ?.scrollIntoView({ block: "nearest" }),
    );
  };

  const firstRow = () => cols().find((c) => c.issues.length > 0)?.issues[0] ?? null;

  const step = (dRow: number) => {
    const p = pos();
    if (!p) {
      const f = firstRow();
      if (f) moveCursor(f.address);
      return;
    }
    const list = cols()[p[0]].issues;
    const ri = Math.max(0, Math.min(list.length - 1, p[1] + dRow));
    moveCursor(list[ri].address);
  };

  // Across columns: the nearest non-empty column that way, at the same row (clamped).
  const across = (dCol: number) => {
    const p = pos();
    if (!p) return step(0);
    const cs = cols();
    for (let ci = p[0] + dCol; ci >= 0 && ci < cs.length; ci += dCol) {
      const list = cs[ci].issues;
      if (list.length > 0) {
        moveCursor(list[Math.min(p[1], list.length - 1)].address);
        return;
      }
    }
  };

  const withCurrent = (fn: (s: IssueSummary, arg?: string) => void) => (arg?: string) => {
    const s = current();
    if (s) fn(s, arg);
  };

  const openIssue = (s: IssueSummary) => layoutStore.update((l) => openView(l, { kind: "issue", address: s.address }));
  const openIssueAside = (s: IssueSummary) => layoutStore.update((l) => openAside(l, { kind: "issue", address: s.address }));
  const allSelected = () => order().length > 0 && order().every((a) => selected(tabId()).has(a));
  let handingOver = false;
  const menuAt = (address: string, x: number, y: number) => openRowMenu({ tabId: tabId(), rowId: address, x, y });

  const send = async (s: IssueSummary, heading: string | null) => {
    const t = todo.data;
    if (!t) {
      notify("the TODO hasn't loaded yet", "error");
      return;
    }
    if ((await sendToTodo(qc, s, heading, t)) === "ask") setSending(s.address);
  };

  const askHeading = (s: IssueSummary) => {
    const t = todo.data;
    if (!t) return notify("the TODO hasn't loaded yet", "error");
    if (s.on_todo) return void sendToTodo(qc, s, null, t); // says where it already is
    if (headings(t.lines).length === 0) return void send(s, null);
    setSending(s.address);
  };

  const cfg = () => config.data;
  const field = (f: QuickField) => withCurrent((s) => setEdit({ address: s.address, field: f }));
  const prio = (p: number) =>
    withCurrent((s) => {
      const c = cfg();
      if (c) void applyIssueField(qc, s, "priority", p, c);
    });

  onMount(() => {
    onCleanup(
      registerCommands(tabId(), {
        down: () => step(1),
        up: () => step(-1),
        select: withCurrent((s) => {
          setSelected(tabId(), toggle(selected(tabId()), s.address));
          setAnchor(tabId(), s.address);
        }),
        open: withCurrent(openIssue),
        openAside: withCurrent(openIssueAside),
        // A row menu's pick (`arg`) goes straight to that column or heading.
        move: withCurrent((s, col) => {
          const c = cfg();
          if (col === undefined) setMoving(s.address);
          else if (c) moveToColumn(qc, s, col, c);
        }),
        todo: withCurrent((s, h) => {
          const t = todo.data;
          void send(s, h !== undefined ? h : t ? todoHeadingFor(t) : null);
        }),
        todoPick: withCurrent((s, h) => (h !== undefined ? void send(s, h) : askHeading(s))),
        editTitle: field("title"),
        close: withCurrent((s) => void applyIssueCloseToggle(qc, s)),
        prio0: prio(0),
        prio1: prio(1),
        prio2: prio(2),
        prio3: prio(3),
        due: field("due"),
        estimate: field("estimate"),
        tags: field("tags"),
        // X: select every card shown, or clear when all are (as List).
        selectAll: () => setSelected(tabId(), allSelected() ? new Set() : all(order())),
        checklist: withCurrent(toggleChecklist),
        moveRepo: withCurrent((s) => {
          const c = cfg();
          if (c && canMove(c, s)) setMovingRepo(s.address);
        }),
        escape: () => {
          if (unfolded() !== null) setUnfolded(null);
          else if (selected(tabId()).size > 0) setSelected(tabId(), new Set());
          else {
            const el = document.activeElement;
            if (el instanceof HTMLElement && el !== document.body) el.blur();
          }
        },
        // The menu key: the menu at the cursor card's right end, where its "⋯" is.
        rowMenu: withCurrent((s) => {
          const r = document
            .querySelector(`[data-board-tab="${CSS.escape(tabId())}"] .issue-row[data-address="${CSS.escape(s.address)}"]`)
            ?.getBoundingClientRect();
          if (r) menuAt(s.address, r.right, r.bottom);
        }),
        // Delete… on one card: the bulk bar's confirmation, for that card alone (with a selection
        // the bar's own handler, registered later, runs instead of this one).
        delete: withCurrent((s) => {
          if (handingOver) return;
          setSelected(tabId(), new Set([s.address]));
          handingOver = true;
          queueMicrotask(() => {
            runCommandIn(tabId(), "delete");
            handingOver = false;
          });
        }),
      }),
    );
    onCleanup(
      registerRowMenu(tabId(), {
        facts: (id): RowFacts | null => {
          const s = byAddress().get(id);
          if (!s) return null;
          const c = cfg();
          return {
            view: "board",
            kind: "issue",
            address: s.address,
            closed: s.closed,
            deletable: s.local || s.new_issue,
            checklist: !!s.checklist,
            movable: c ? canMove(c, s) : false,
          };
        },
        context: (id, t: MenuTarget): MenuContext => {
          const c = cfg();
          const heads = todo.data ? headings(todo.data.lines) : [];
          if (t.mode === "selection") {
            const ids = selected(tabId());
            return {
              choices: (c ? columnChoicesFor(ids, issueMap(), c) : []).map((x) => ({ label: x.name, arg: x.name, hint: x.mark })),
              headings: heads,
              tags: tagsInSelection(ids, issueMap(), todo.data),
              hasLocalRepo: false,
            };
          }
          const s = byAddress().get(id);
          const ws = s ? c?.workspaces.find((w) => w.name === s.workspace) : undefined;
          return {
            choices: (ws?.columns ?? []).map((x) => ({ label: x.name, arg: x.name, hint: x.mark })),
            headings: heads,
            tags: [],
            hasLocalRepo: false,
          };
        },
      }),
    );
    // ←/→ across columns: board-only keys, so they live here rather than in the key table.
    const onKey = (e: KeyboardEvent) => {
      if (!props.focused || e.defaultPrevented || e.isComposing) return;
      if (e.ctrlKey || e.altKey || e.metaKey || e.shiftKey) return;
      if (e.key !== "ArrowLeft" && e.key !== "ArrowRight") return;
      if (isTextTarget(document.activeElement)) return;
      e.preventDefault();
      across(e.key === "ArrowLeft" ? -1 : 1);
    };
    window.addEventListener("keydown", onKey);
    onCleanup(() => window.removeEventListener("keydown", onKey));
  });

  const onRowClick = (s: IssueSummary, e: MouseEvent) => {
    const id = tabId();
    if (e.shiftKey) {
      setSelected(id, range(selected(id), order(), anchor(id), s.address));
      setCursor(id, s.address);
    } else if (e.ctrlKey || e.metaKey) {
      setSelected(id, toggle(selected(id), s.address));
      setCursor(id, s.address);
      setAnchor(id, s.address);
    } else {
      setCursor(id, s.address);
      setAnchor(id, s.address);
    }
  };

  return (
    <Show when={cfg()}>
      {(conf) => (
        <div class="board-mode" data-board-tab={tabId()}>
          <BulkBar tabId={tabId()} context="list" ids={selected(tabId())} onClear={() => setSelected(tabId(), new Set())} />
          <div class="board">
            <For each={cols()}>
              {(c) => (
                <BoardColumn
                  col={c.col}
                  dashed={dashedColumn(props.columns, c.col.name)}
                  count={c.issues.length}
                  onDropIssue={(address) => {
                    const s = byAddress().get(address) ?? issueMap().get(address);
                    if (s) moveToColumn(qc, s, c.col.name, conf());
                  }}
                >
                  <For each={c.issues}>
                    {(s) => (
                      <DraggableRow
                        address={s.address}
                        onDragStart={() => {
                          if (unfolded() === s.address) setUnfolded(null);
                        }}
                      >
                        <IssueRow
                          s={s}
                          config={conf()}
                          cursor={cursor(tabId()) === s.address}
                          selected={selected(tabId()).has(s.address)}
                          edit={edit()?.address === s.address ? edit()!.field : null}
                          onEditEnd={() => setEdit(null)}
                          onClick={(e) => onRowClick(s, e)}
                          onMenu={(x, y) => menuAt(s.address, x, y)}
                          onOpen={() => openIssue(s)}
                          unfolded={unfolded() === s.address}
                          onChecklist={() => toggleChecklist(s)}
                        />
                        <Show when={unfolded() === s.address}>
                          <ChecklistPanel address={s.address} onClose={() => setUnfolded(null)} />
                        </Show>
                        <Show when={movingRepo() === s.address}>
                          <MoveRepoPicker
                            config={conf()}
                            from={s}
                            open
                            onPick={(key) => {
                              setMovingRepo(null);
                              void moveTo(qc, s, key);
                            }}
                            onClose={() => setMovingRepo(null)}
                          />
                        </Show>
                        <Show when={moving() === s.address}>
                          <ColumnPicker
                            columns={props.columns}
                            current={s.column}
                            open
                            beside
                            onPick={(col) => {
                              setMoving(null);
                              moveToColumn(qc, s, col, conf());
                            }}
                            onClose={() => setMoving(null)}
                          />
                        </Show>
                        <Show when={sending() === s.address}>
                          <HeadingPicker
                            headings={todo.data ? headings(todo.data.lines) : []}
                            initial={todo.data ? (todoHeadingFor(todo.data) ?? undefined) : undefined}
                            open
                            onPick={(h) => {
                              setSending(null);
                              void send(s, h);
                            }}
                            onClose={() => setSending(null)}
                          />
                        </Show>
                      </DraggableRow>
                    )}
                  </For>
                </BoardColumn>
              )}
            </For>
          </div>
        </div>
      )}
    </Show>
  );
}

function BoardColumn(props: { col: ColumnView; dashed: boolean; count: number; onDropIssue(address: string): void; children: unknown }) {
  let el!: HTMLDivElement;
  const [over, setOver] = createSignal(false);
  onMount(() => {
    onCleanup(
      dropTargetForElements({
        element: el,
        canDrop: ({ source }) => readDrag(source)?.type === "issue",
        onDragEnter: () => setOver(true),
        onDragLeave: () => setOver(false),
        onDrop: ({ source }) => {
          setOver(false);
          const d = readDrag(source);
          if (d?.type === "issue") props.onDropIssue(d.address);
        },
      }),
    );
  });
  return (
    <div ref={el} class="board-col" classList={{ "drop-over": over() }} data-column={props.col.name}>
      <div class="board-head">
        <span class="mark" classList={{ dashed: props.dashed }}>
          {props.col.mark}
        </span>
        <span class="board-name" title={props.col.label ?? undefined}>
          {props.col.name}
        </span>
        <span class="dim">{props.count}</span>
      </div>
      <div class="board-rows">{props.children as never}</div>
    </div>
  );
}

function DraggableRow(props: { address: string; onDragStart?(): void; children: unknown }) {
  let el!: HTMLDivElement;
  const [dragging, setDragging] = createSignal(false);
  onMount(() => {
    onCleanup(
      draggable({
        element: el,
        // Not while a field of the row is being edited: text selection must keep working.
        canDrag: () => !isTextTarget(document.activeElement) || !el.contains(document.activeElement),
        getInitialData: () => dragData({ type: "issue", address: props.address }),
        onDragStart: () => {
          setDragging(true);
          props.onDragStart?.();
        },
        onDrop: () => setDragging(false),
      }),
    );
  });
  return (
    <div ref={el} class="board-item" classList={{ dragging: dragging() }}>
      {props.children as never}
    </div>
  );
}

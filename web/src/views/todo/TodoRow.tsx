// One TODO.md line as a 22 px row (design 2.5 TODO): a heading (name, dim item count) or an issue /
// task line showing the line's parts as they are in the file (Decision 12). Every field edits in
// place; the view turns the new value into the request. Item rows drag; every row is a drop target
// (TODO lines and board issues: an item row's upper half → before it, lower half → after it).
import { draggable, dropTargetForElements } from "@atlaskit/pragmatic-drag-and-drop/adapter/element-adapter";
import { combine } from "@atlaskit/pragmatic-drag-and-drop/combine";
import { attachClosestEdge, extractClosestEdge } from "@atlaskit/pragmatic-drag-and-drop-hitbox/closest-edge";
import { Show, createMemo, createSignal, onCleanup, onMount, type JSX } from "solid-js";
import type { ConfigView, IssueSummary, TodoLineView } from "../../api/types";
import type { QuickField } from "../../data/actions";
import { isItem, type DropWhere, type SlotUse } from "../../lib/todo";
import { dashedIn, remoteColorVar, taskMarks, workspaceMarks } from "../../lib/views";
import { dragData, readDrag, type DragData } from "../../shell/dnd";
import { DueCell } from "../../ui/quick/DueCell";
import { EstCell } from "../../ui/quick/EstCell";
import { InlineEdit } from "../../ui/quick/InlineEdit";
import { ChecklistProgress } from "../../ui/Checklist";
import { MeMark } from "../../ui/MeMark";
import { assigneeTip, usernamesOf } from "../../lib/assignee";
import { MarkCell } from "../../ui/quick/MarkCell";
import { PriorityCell } from "../../ui/quick/PriorityCell";
import { TagsCell } from "../../ui/quick/TagsCell";
import { RefLink } from "../../ui/RefLink";
import { RowMore } from "../../ui/RowMore";
import { dblClickOpens, keepsContextMenu } from "../../ui/rowMouse";
import "./todo.css";

export type { DropWhere };

export function TodoRow(props: {
  line: TodoLineView;
  /** The issue's summary (issue lines), when the issue list has it. */
  summary?: IssueSummary;
  config: ConfigView;
  /** Items in the section (heading rows). */
  count?: number;
  /** Which right-hand slots the row's section uses; an unused one collapses (headings ignore it). */
  slots: SlotUse;
  cursor: boolean;
  selected: boolean;
  pending: boolean;
  /** The field open in this row (the view owns it: a key or a click opens it through
   * `onEditStart`, and it stays open across TODO refetches); cleared through `onEditEnd`. `title`
   * on a heading renames it. */
  edit: QuickField | null;
  /** Text the open field starts with (a draft being re-applied). */
  draft?: string;
  onEditStart(field: QuickField): void;
  onDraft(text: string): void;
  onEditEnd(): void;
  onApply(field: QuickField, value: string | number): void;
  onRename(name: string): void;
  onClick(e: MouseEvent): void;
  onDrop(d: DragData, where: DropWhere): void;
  /** A drop marker the view shows on this row (a drop in the empty space below its section: "bottom"). */
  mark?: DropWhere | null;
  /** Open the row menu at this point (right click, the "⋯" button). */
  onMenu(x: number, y: number): void;
  /** Double click: open the row's issue (issue lines; the view ignores other lines). */
  onOpen(): void;
  /** This row's checklist panel is open (the view renders it after the row). */
  unfolded: boolean;
  /** The checklist progress was clicked: unfold or fold. */
  onChecklist(): void;
  /** Pickers anchored in the row (move to heading, task into issue, move to repo). */
  children?: JSX.Element;
}) {
  let el!: HTMLDivElement;
  const [drop, setDrop] = createSignal<DropWhere | null>(null);

  const heading = () => props.line.kind === "heading";
  const issue = () => props.line.kind === "issue";

  onMount(() => {
    onCleanup(
      combine(
        draggable({
          element: el,
          canDrag: () => isItem(props.line),
          getInitialData: () => dragData({ type: "todo-line", index: props.line.index }),
        }),
        dropTargetForElements({
          element: el,
          canDrop: ({ source }) => {
            const d = readDrag(source);
            if (d?.type === "todo-line") return d.index !== props.line.index;
            return d?.type === "issue";
          },
          getData: ({ input, element }) =>
            heading() ? {} : attachClosestEdge({}, { input, element, allowedEdges: ["top", "bottom"] }),
          onDragEnter: ({ self }) => setDrop(where(self.data)),
          onDrag: ({ self }) => setDrop(where(self.data)),
          onDragLeave: () => setDrop(null),
          onDrop: ({ source, self }) => {
            setDrop(null);
            const d = readDrag(source);
            const w = where(self.data);
            if (d && w) props.onDrop(d, w);
          },
        }),
      ),
    );
  });

  const where = (data: Record<string | symbol, unknown>): DropWhere | null => {
    if (heading()) return "into";
    const e = extractClosestEdge(data);
    return e === "top" || e === "bottom" ? e : null;
  };

  const opened = (f: QuickField) => props.edit === f;
  const end = () => props.onEditEnd();
  const draftFor = (f: QuickField) => (opened(f) ? props.draft : undefined);
  // A click on the text of the row under the cursor edits it; the first click only moves the cursor.
  // When a click last started the title edit (Call 1: a double-click's own click).
  let titleClickAt = Number.NEGATIVE_INFINITY;
  const startTitle = (e: MouseEvent) => {
    if (props.cursor && !e.shiftKey && !e.ctrlKey && !e.metaKey) {
      titleClickAt = e.timeStamp;
      props.onEditStart("title");
    }
  };

  const marks = createMemo(() => {
    if (issue() && props.summary) {
      return workspaceMarks(props.config, props.summary.workspace);
    }
    return taskMarks(props.config);
  });
  // The `#column` tag repeats what the mark shows (Decision 12).
  const tags = createMemo(() => {
    const t = props.line.tags ?? [];
    const col = props.summary?.column;
    return col ? t.filter((x) => x !== col) : t;
  });
  const ref = () => props.summary?.short_ref ?? props.line.key ?? props.line.address ?? "";
  const remote = () => props.summary?.remote ?? (props.line.address ?? "").split(":")[0];
  // The pending note first; then every assignee of the line's issue (assignees spec).
  const rowTip = () => {
    const tips = [
      props.pending ? "edited on the list; Apply list edits to write it" : undefined,
      props.summary ? assigneeTip(props.summary, usernamesOf(props.config)) : undefined,
    ].filter((t) => t !== undefined);
    return tips.length ? tips.join("\n") : undefined;
  };

  return (
    <div
      ref={el}
      class="row todo-row"
      classList={{
        "todo-heading": heading(),
        cursor: props.cursor,
        selected: props.selected,
        pending: props.pending,
        "drop-top": (drop() ?? props.mark) === "top",
        "drop-bottom": (drop() ?? props.mark) === "bottom",
        "drop-into": (drop() ?? props.mark) === "into",
      }}
      data-line={props.line.index}
      data-kind={props.line.kind}
      data-address={props.line.address ?? undefined}
      title={rowTip()}
      onClick={(e) => props.onClick(e)}
      onContextMenu={(e) => {
        // A text field or open picker keeps the browser's menu (copy, paste).
        if (keepsContextMenu(e.target)) return;
        e.preventDefault();
        props.onMenu(e.clientX, e.clientY);
      }}
      onDblClick={(e) => {
        // Inside a field the double-click is the field's (select a word), except Call 1.
        if (!dblClickOpens(e, titleClickAt)) return;
        props.onOpen();
      }}
    >
      <Show
        when={!heading()}
        fallback={
          <>
            <InlineEdit
              value={props.line.heading ?? ""}
              editing={opened("title")}
              class="todo-heading-name"
              initial={draftFor("title")}
              onStart={startTitle}
              onInput={props.onDraft}
              onCommit={(v) => {
                end();
                props.onRename(v);
              }}
              onCancel={end}
            />
            <span class="dim count">{props.count ?? 0}</span>
            <RowMore onOpen={(x, y) => props.onMenu(x, y)} />
            {props.children}
          </>
        }
      >
        <MarkCell
          mark={props.line.mark ?? " "}
          marks={marks()}
          column={issue() ? props.summary?.column : undefined}
          dashed={!!props.summary && dashedIn(props.config, props.summary.workspace, props.summary.column)}
          open={opened("mark")}
          onOpen={() => props.onEditStart("mark")}
          onClose={end}
          onPick={(m) => (issue() && m.column !== undefined ? props.onApply("column", m.column) : props.onApply("mark", m.mark))}
        />
        <Show when={issue()}>
          <Show
            when={props.line.address}
            fallback={
              <span class="ref dim" title="not in the issue list">
                {ref()}
              </span>
            }
          >
            {(address) => (
              <RefLink
                address={address()}
                text={ref()}
                dim={!props.summary}
                color={remoteColorVar(remote(), props.config)}
                title={props.summary ? address() : "not in the issue list"}
              />
            )}
          </Show>
        </Show>
        <InlineEdit
          value={props.line.title ?? ""}
          editing={opened("title")}
          grow
          class="todo-title"
          textClass={props.line.struck ? "struck" : ""}
          initial={draftFor("title")}
          onStart={startTitle}
          onInput={props.onDraft}
          onCommit={(v) => {
            end();
            props.onApply("title", v);
          }}
          onCancel={end}
        />
        {/* After the title, taking its room only: the slots after it stay lined up and uncovered. */}
        <RowMore onOpen={(x, y) => props.onMenu(x, y)} />
        <Show when={props.summary}>{(s) => <MeMark s={s()} names={usernamesOf(props.config)} />}</Show>
        <Show when={props.summary?.bubble}>
          <span class="bubble" title="new comment">
            ◆
          </span>
        </Show>
        {/* Checklist progress between the bubble and the tags; nothing when there are no items. */}
        <Show when={props.summary?.checklist}>
          {(c) => <ChecklistProgress counts={c()} open={props.unfolded} onToggle={() => props.onChecklist()} />}
        </Show>
        {/* Tags right after the title, truncating; a spacer pushes the slots to the right. */}
        <span class="todo-tags">
          <TagsCell
            tags={tags()}
            repo={props.summary?.repo ?? null}
            open={opened("tags")}
            draft={draftFor("tags")}
            onOpen={() => props.onEditStart("tags")}
            onDraft={props.onDraft}
            onClose={end}
            onCommit={(v) => props.onApply("tags", v)}
          />
        </span>
        <span class="todo-fill" />
        {/* Fixed-width, right-aligned slots, lined up within the heading section; a slot no row of
            the section uses collapses to width 0 but stays, so its field can still open. */}
        <span class="todo-slot todo-prio" classList={{ "todo-slot-off": !props.slots.prio }}>
          <PriorityCell
            value={props.line.priority ?? 0}
            open={opened("priority")}
            onOpen={() => props.onEditStart("priority")}
            onClose={end}
            onPick={(p) => props.onApply("priority", p)}
          />
        </span>
        <span class="todo-slot todo-due" classList={{ "todo-slot-off": !props.slots.due }}>
          <DueCell
            value={props.line.due ?? null}
            open={opened("due")}
            draft={draftFor("due")}
            onOpen={() => props.onEditStart("due")}
            onDraft={props.onDraft}
            onClose={end}
            onCommit={(v) => props.onApply("due", v)}
          />
        </span>
        <span class="todo-slot todo-est" classList={{ "todo-slot-off": !props.slots.est }}>
          <EstCell
            value={props.line.est ?? null}
            open={opened("estimate")}
            draft={draftFor("estimate")}
            onOpen={() => props.onEditStart("estimate")}
            onDraft={props.onDraft}
            onClose={end}
            onCommit={(v) => props.onApply("estimate", v)}
          />
        </span>
        {props.children}
      </Show>
    </div>
  );
}

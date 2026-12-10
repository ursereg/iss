// One TODO.md line as a 22 px row (design 2.5 TODO): a heading (name, dim item count) or an issue /
// task line showing the line's parts as they are in the file (Decision 12). Every field edits in
// place; the view turns the new value into the request. Item rows drag; every row is a drop target.
import { draggable, dropTargetForElements } from "@atlaskit/pragmatic-drag-and-drop/adapter/element-adapter";
import { combine } from "@atlaskit/pragmatic-drag-and-drop/combine";
import { attachClosestEdge, extractClosestEdge } from "@atlaskit/pragmatic-drag-and-drop-hitbox/closest-edge";
import { Show, createMemo, createSignal, onCleanup, onMount, type JSX } from "solid-js";
import type { ConfigView, IssueSummary, TodoLineView } from "../../api/types";
import type { QuickField } from "../../data/actions";
import { isItem } from "../../lib/todo";
import { remoteColorVar } from "../../lib/views";
import { dragData, readDrag, type DragData } from "../../shell/dnd";
import { DueCell } from "../../ui/quick/DueCell";
import { EstCell } from "../../ui/quick/EstCell";
import { InlineEdit } from "../../ui/quick/InlineEdit";
import { MarkCell } from "../../ui/quick/MarkCell";
import { PriorityCell } from "../../ui/quick/PriorityCell";
import { TagsCell } from "../../ui/quick/TagsCell";
import "./todo.css";

export type DropWhere = "top" | "bottom" | "into";

export function TodoRow(props: {
  line: TodoLineView;
  /** The issue's summary (issue lines), when the issue list has it. */
  summary?: IssueSummary;
  config: ConfigView;
  /** Items in the section (heading rows). */
  count?: number;
  cursor: boolean;
  selected: boolean;
  pending: boolean;
  /** A field the view opens from a key; cleared through `onEditEnd`. `title` on a heading renames it. */
  edit: QuickField | null;
  onEditEnd(): void;
  onApply(field: QuickField, value: string | number): void;
  onRename(name: string): void;
  onClick(e: MouseEvent): void;
  onDrop(d: DragData, where: DropWhere): void;
  /** Pickers anchored in the row (move to heading, task into issue). */
  children?: JSX.Element;
}) {
  let el!: HTMLDivElement;
  const [titleEdit, setTitleEdit] = createSignal(false);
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
            return d?.type === "issue" && heading();
          },
          getData: ({ input, element }) =>
            heading() ? {} : attachClosestEdge({}, { input, element, allowedEdges: ["top", "bottom"] }),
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

  const opened = (f: QuickField) => props.cursor && props.edit === f;
  const end = () => {
    setTitleEdit(false);
    props.onEditEnd();
  };
  // A click on the text of the row under the cursor edits it; the first click only moves the cursor.
  const startTitle = (e: MouseEvent) => {
    if (props.cursor && !e.shiftKey && !e.ctrlKey && !e.metaKey) setTitleEdit(true);
  };

  const marks = createMemo(() => {
    if (issue() && props.summary) {
      const ws = props.config.workspaces.find((w) => w.name === props.summary?.workspace);
      return (ws?.columns ?? []).map((c) => ({ mark: c.mark, label: c.label ?? c.name }));
    }
    return Object.entries(props.config.marks).map(([m, cols]) => ({ mark: m, label: cols[0] ?? `[${m}]` }));
  });
  // The `#column` tag repeats what the mark shows (Decision 12).
  const tags = createMemo(() => {
    const t = props.line.tags ?? [];
    const col = props.summary?.column;
    return col ? t.filter((x) => x !== col) : t;
  });
  const ref = () => props.summary?.short_ref ?? props.line.key ?? props.line.address ?? "";
  const remote = () => props.summary?.remote ?? (props.line.address ?? "").split(":")[0];

  return (
    <div
      ref={el}
      class="row todo-row"
      classList={{
        "todo-heading": heading(),
        cursor: props.cursor,
        selected: props.selected,
        pending: props.pending,
        "drop-top": drop() === "top",
        "drop-bottom": drop() === "bottom",
        "drop-into": drop() === "into",
      }}
      data-line={props.line.index}
      data-kind={props.line.kind}
      data-address={props.line.address ?? undefined}
      title={props.pending ? "edited on the list; Apply list edits to write it" : undefined}
      onClick={(e) => props.onClick(e)}
    >
      <Show
        when={!heading()}
        fallback={
          <>
            <InlineEdit
              value={props.line.heading ?? ""}
              editing={titleEdit() || opened("title")}
              class="todo-heading-name"
              onStart={startTitle}
              onCommit={(v) => {
                end();
                props.onRename(v);
              }}
              onCancel={end}
            />
            <span class="dim count">{props.count ?? 0}</span>
            {props.children}
          </>
        }
      >
        <MarkCell
          mark={props.line.mark ?? " "}
          marks={marks()}
          open={opened("mark")}
          onClose={end}
          onPick={(m) => props.onApply("mark", m)}
        />
        <Show when={issue()}>
          <span
            class="ref"
            classList={{ dim: !props.summary }}
            style={props.summary || props.line.address ? { "--ref-color": remoteColorVar(remote(), props.config) } : undefined}
            title={props.summary ? props.line.address ?? undefined : "not in the issue list"}
          >
            {ref()}
          </span>
        </Show>
        <InlineEdit
          value={props.line.title ?? ""}
          editing={titleEdit() || opened("title")}
          grow
          class="todo-title"
          textClass={props.line.struck ? "struck" : ""}
          onStart={startTitle}
          onCommit={(v) => {
            end();
            props.onApply("title", v);
          }}
          onCancel={end}
        />
        <TagsCell tags={tags()} open={opened("tags")} onClose={end} onCommit={(v) => props.onApply("tags", v)} />
        <Show when={props.summary?.bubble}>
          <span class="bubble" title="new comment">
            ◆
          </span>
        </Show>
        <PriorityCell
          value={props.line.priority ?? 0}
          open={opened("priority")}
          onClose={end}
          onPick={(p) => props.onApply("priority", p)}
        />
        <DueCell value={props.line.due ?? null} open={opened("due")} onClose={end} onCommit={(v) => props.onApply("due", v)} />
        <EstCell value={props.line.est ?? null} open={opened("estimate")} onClose={end} onCommit={(v) => props.onApply("estimate", v)} />
        {props.children}
      </Show>
    </div>
  );
}

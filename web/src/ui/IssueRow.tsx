// One issue, one row (board and list): mark, ref in its remote's colour, title, tags, on-TODO dot,
// new-comment flag, priority, due, estimate, not-pushed and conflict flags. Every field edits in
// place and sends one request (actions.ts). `edit` lets the view open a field from a key.
// With `onMenu` the row has the row menu (right click, "⋯"); with `onOpen` a double-click opens it.
import { useQueryClient } from "@tanstack/solid-query";
import { Show, createMemo, createSignal } from "solid-js";
import type { ConfigView, IssueSummary } from "../api/types";
import { applyIssueField, type QuickField } from "../data/actions";
import { isTextTarget } from "../lib/keys";
import { remoteColorVar, workspaceMarks } from "../lib/views";
import { DueCell } from "./quick/DueCell";
import { EstCell } from "./quick/EstCell";
import { InlineEdit } from "./quick/InlineEdit";
import { MarkCell } from "./quick/MarkCell";
import { PriorityCell } from "./quick/PriorityCell";
import { TagsCell } from "./quick/TagsCell";
import { RefLink } from "./RefLink";
import { RowMore } from "./RowMore";

export function IssueRow(props: {
  s: IssueSummary;
  config: ConfigView;
  cursor: boolean;
  selected: boolean;
  showColumn?: boolean;
  /** A field the view opens from a key (`e`, `m`, `d`, `s`, `#`); cleared through `onEditEnd`. */
  edit?: QuickField | null;
  onEditEnd?(): void;
  onClick(e: MouseEvent): void;
  /** Opens the row menu at a point (right click, "⋯"). */
  onMenu?(x: number, y: number): void;
  /** Opens the issue (double-click). */
  onOpen?(): void;
}) {
  const qc = useQueryClient();
  const [titleEdit, setTitleEdit] = createSignal(false);

  const marks = createMemo(() => workspaceMarks(props.config, props.s.workspace));
  const apply = (field: QuickField, value: string | number) =>
    void applyIssueField(qc, props.s, field, value, props.config);
  const opened = (f: QuickField) => props.edit === f;
  const end = () => props.onEditEnd?.();

  return (
    <div
      class="row issue-row"
      classList={{ cursor: props.cursor, selected: props.selected }}
      data-address={props.s.address}
      onClick={(e) => props.onClick(e)}
      onContextMenu={(e) => {
        // A text field keeps the browser's menu (copy, paste).
        if (!props.onMenu || isTextTarget(e.target as Element)) return;
        e.preventDefault();
        props.onMenu(e.clientX, e.clientY);
      }}
      onDblClick={(e) => {
        if (!props.onOpen || (e.target as Element).closest?.("a.ref, .row-more")) return;
        // Call 1: the edit the second click started is dropped (an unchanged field writes nothing).
        setTitleEdit(false);
        end();
        props.onOpen();
      }}
    >
      <MarkCell mark={props.s.mark} marks={marks()} open={opened("mark")} onClose={end} onPick={(m) => apply("mark", m)} />
      <RefLink address={props.s.address} text={props.s.short_ref} color={remoteColorVar(props.s.remote, props.config)} />
      <InlineEdit
        value={props.s.title}
        editing={titleEdit() || opened("title")}
        grow
        class="issue-title"
        textClass={props.s.closed ? "struck" : ""}
        // A click on the title of the row under the cursor edits it; the first click only moves the cursor.
        onStart={(e) => {
          if (props.cursor && !e.shiftKey && !e.ctrlKey && !e.metaKey) setTitleEdit(true);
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
      <TagsCell tags={props.s.tags} repo={props.s.repo} open={opened("tags")} onClose={end} onCommit={(v) => apply("tags", v)} />
      <Show when={props.showColumn}>
        <span class="dim">{props.s.column}</span>
      </Show>
      <Show when={props.s.on_todo}>
        <span class="dot-todo" title={props.s.todo_heading ? `on the TODO under ${props.s.todo_heading}` : "on the TODO"} />
      </Show>
      <Show when={props.s.bubble}>
        <span class="bubble" title="new comment">
          ◆
        </span>
      </Show>
      <PriorityCell value={props.s.priority} open={opened("priority")} onClose={end} onPick={(p) => apply("priority", p)} />
      <DueCell value={props.s.due} open={opened("due")} onClose={end} onCommit={(v) => apply("due", v)} />
      <EstCell value={props.s.estimate_text} open={opened("estimate")} onClose={end} onCommit={(v) => apply("estimate", v)} />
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
      <Show when={props.onMenu}>{(menu) => <RowMore onOpen={(x, y) => menu()(x, y)} />}</Show>
    </div>
  );
}

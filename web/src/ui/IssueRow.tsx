// One issue, one row (board and list): mark, ref in its remote's colour, title, `@me`, checklist progress
// (with `onChecklist`), tags, on-TODO dot, new-comment flag, priority, due, estimate, not-pushed
// and conflict flags. Every field edits in place and sends one request (actions.ts). `edit` lets
// the view open a field from a key.
// With `onMenu` the row has the row menu (right click, "⋯"); with `onOpen` a double-click opens it.
import { useQueryClient } from "@tanstack/solid-query";
import { Show, createMemo, createSignal } from "solid-js";
import type { ConfigView, IssueSummary } from "../api/types";
import { applyIssueField, type QuickField } from "../data/actions";
import { assigneeTip, usernamesOf } from "../lib/assignee";
import { ChecklistProgress } from "./Checklist";
import { MeMark } from "./MeMark";
import { dashedIn, remoteColorVar, workspaceMarks } from "../lib/views";
import { DueCell } from "./quick/DueCell";
import { EstCell } from "./quick/EstCell";
import { InlineEdit } from "./quick/InlineEdit";
import { MarkCell } from "./quick/MarkCell";
import { PriorityCell } from "./quick/PriorityCell";
import { TagsCell } from "./quick/TagsCell";
import { RefLink } from "./RefLink";
import { RowMore } from "./RowMore";
import { dblClickOpens, keepsContextMenu } from "./rowMouse";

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
  /** The row's checklist panel is unfolded (the view renders the panel). */
  unfolded?: boolean;
  /** Unfold / fold the checklist; with it, a row whose issue has items shows `done/total`. */
  onChecklist?(): void;
}) {
  const qc = useQueryClient();
  const [titleEdit, setTitleEdit] = createSignal(false);
  // When a click last started the title edit (Call 1: a double-click's own click).
  let titleClickAt = Number.NEGATIVE_INFINITY;

  const marks = createMemo(() => workspaceMarks(props.config, props.s.workspace));
  const names = () => usernamesOf(props.config);
  const apply = (field: QuickField, value: string | number) =>
    void applyIssueField(qc, props.s, field, value, props.config);
  const opened = (f: QuickField) => props.edit === f;
  const end = () => props.onEditEnd?.();

  return (
    <div
      class="row issue-row"
      classList={{ cursor: props.cursor, selected: props.selected }}
      data-address={props.s.address}
      title={assigneeTip(props.s, names())}
      onClick={(e) => props.onClick(e)}
      onContextMenu={(e) => {
        // A text field or open picker keeps the browser's menu (copy, paste).
        if (!props.onMenu || keepsContextMenu(e.target)) return;
        e.preventDefault();
        props.onMenu(e.clientX, e.clientY);
      }}
      onDblClick={(e) => {
        // Inside a field the double-click is the field's (select a word), except Call 1.
        if (!props.onOpen || !dblClickOpens(e, titleClickAt)) return;
        // Call 1: the edit a click of the double-click started is dropped (an unchanged field writes nothing).
        setTitleEdit(false);
        end();
        props.onOpen();
      }}
    >
      <MarkCell
        mark={props.s.mark}
        marks={marks()}
        column={props.s.column}
        dashed={dashedIn(props.config, props.s.workspace, props.s.column)}
        open={opened("mark")}
        onClose={end}
        onPick={(m) => apply("column", m.label)}
      />
      <RefLink address={props.s.address} text={props.s.short_ref} color={remoteColorVar(props.s.remote, props.config)} />
      <InlineEdit
        value={props.s.title}
        editing={titleEdit() || opened("title")}
        grow
        class="issue-title"
        textClass={props.s.closed ? "struck" : ""}
        // A click on the title of the row under the cursor edits it; the first click only moves the cursor.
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
      {/* After the title, taking its room only: the fields and flags after it never move or hide. */}
      <Show when={props.onMenu}>{(menu) => <RowMore onOpen={(x, y) => menu()(x, y)} />}</Show>
      <MeMark s={props.s} names={names()} />
      <Show when={props.onChecklist && props.s.checklist}>
        {(counts) => <ChecklistProgress counts={counts()} open={!!props.unfolded} onToggle={() => props.onChecklist?.()} />}
      </Show>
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
    </div>
  );
}

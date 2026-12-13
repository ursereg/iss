// Bulk edit (design 2.7): an action on a List or TODO selection → one `/api/issues/bulk` request,
// its outcome, and the choices the bar's pickers offer.
import type {
  BulkRequest,
  BulkResponse,
  ChangeSetModel,
  ConfigView,
  IssueSummary,
  PartResultView,
  TodoLineView,
  TodoView,
} from "../api/types";
import type { Command } from "./actions";
import { findLine, lineRef, type LineRef } from "./todo";

export type BulkAction =
  | { kind: "column"; column: string }
  | { kind: "addTag"; tag: string }
  | { kind: "removeTag"; tag: string }
  | { kind: "priority"; value: 0 | 1 | 2 | 3 }
  | { kind: "due"; value: string }
  | { kind: "estimate"; value: string }
  | { kind: "close" }
  | { kind: "reopen" }
  | { kind: "toTodo"; heading: string }
  | { kind: "removeFromTodo" }
  | { kind: "delete" };

/** What the bar opens for an action that needs a value first. */
export type BulkOpen = "column" | "addTag" | "due" | "estimate" | "heading";

/** What a command does to the selection: send an action, open a picker or field, ask before
 * deleting, or clear the selection. */
export type BulkStep = { run: BulkAction } | { open: BulkOpen } | { confirmDelete: true } | { clear: true };

const BOTH: readonly Command[] = [
  "tags", "due", "estimate", "prio0", "prio1", "prio2", "prio3", "close", "escape", "move",
  "delete", "removeFromTodo", "removeTag",
];

/** The commands the bar takes over while the selection is non-empty (keys and row menu). */
export function bulkCommands(list: boolean): Command[] {
  return list ? [...BOTH, "todo", "todoPick", "remove"] : [...BOTH, "remove"];
}

/** A command (with a row menu's submenu pick as `arg`) on the selection; null when the bar
 * doesn't take it. */
export function bulkCommand(
  cmd: Command,
  arg: string | undefined,
  ctx: { list: boolean; closeKind: "close" | "reopen" },
): BulkStep | null {
  switch (cmd) {
    case "move":
      return arg !== undefined ? { run: { kind: "column", column: arg } } : { open: "column" };
    case "todo":
    case "todoPick":
      if (!ctx.list) return null;
      return arg !== undefined ? { run: { kind: "toTodo", heading: arg } } : { open: "heading" };
    case "remove":
      return ctx.list ? { confirmDelete: true } : { run: { kind: "removeFromTodo" } };
    case "delete":
      return { confirmDelete: true };
    case "removeFromTodo":
      return { run: { kind: "removeFromTodo" } };
    case "removeTag":
      return arg !== undefined ? { run: { kind: "removeTag", tag: arg } } : null;
    case "close":
      return { run: { kind: ctx.closeKind } };
    case "prio0":
    case "prio1":
    case "prio2":
    case "prio3":
      return { run: { kind: "priority", value: Number(cmd.slice(4)) as 0 | 1 | 2 | 3 } };
    case "tags":
      return { open: "addTag" };
    case "due":
      return { open: "due" };
    case "estimate":
      return { open: "estimate" };
    case "escape":
      return { clear: true };
    default:
      return null;
  }
}

const tagName = (t: string) => t.trim().replace(/^#/, "");

export function changeSet(a: BulkAction): ChangeSetModel {
  const cs: ChangeSetModel = {
    add_tags: [],
    remove_tags: [],
    fields: {},
    delete: false,
    todo_remove: false,
  };
  switch (a.kind) {
    case "column":
      cs.fields.column = a.column;
      break;
    case "addTag":
      cs.add_tags = [tagName(a.tag)];
      break;
    case "removeTag":
      cs.remove_tags = [tagName(a.tag)];
      break;
    case "priority":
      cs.fields.priority = a.value;
      break;
    case "due":
      cs.fields.due = a.value.trim() === "" ? null : a.value.trim();
      break;
    case "estimate":
      cs.fields.estimate = a.value.trim() === "" ? 0 : a.value.trim();
      break;
    case "close":
      cs.fields.closed = true;
      break;
    case "reopen":
      cs.fields.closed = false;
      break;
    case "toTodo":
      cs.todo_heading = a.heading;
      break;
    case "removeFromTodo":
      cs.todo_remove = true;
      break;
    case "delete":
      cs.delete = true;
      break;
  }
  return cs;
}

const LINE = "line:";

/** The TODO line a selection id names, or null for an address id. `undefined` when the id is a
 * line id that can't be parsed or whose line is gone. */
function lineOf(
  id: string,
  todo: TodoView | undefined,
): TodoLineView | null | undefined {
  if (!id.startsWith(LINE)) return null;
  let ref: LineRef;
  try {
    ref = JSON.parse(id.slice(LINE.length)) as LineRef;
  } catch {
    return undefined;
  }
  if (!todo || !ref || typeof ref !== "object") return undefined;
  const i = findLine(todo.lines, ref);
  return i === null ? undefined : todo.lines[i];
}

/** The request for `a` on the selection `ids`. Only issue addresses and plain task lines are
 * sent; headings, other lines and lines no longer in TODO.md are returned in `ignored` (the
 * line's text, or the id when the line can't be found). */
export function bulkRequest(
  ids: ReadonlySet<string>,
  a: BulkAction,
  todo: TodoView | undefined,
): { req: BulkRequest; ignored: string[] } {
  const addresses: string[] = [];
  const todoLines: number[] = [];
  const ignored: string[] = [];
  for (const id of ids) {
    const line = lineOf(id, todo);
    if (line === null) addresses.push(id);
    else if (line === undefined) ignored.push(id);
    else if (line.kind === "task") todoLines.push(line.index);
    else if (line.kind === "issue" && line.address)
      addresses.push(line.address);
    else ignored.push(line.text);
  }
  const req: BulkRequest = {
    addresses,
    change: changeSet(a),
    todo_lines: todoLines,
  };
  const todoAction = a.kind === "toTodo" || a.kind === "removeFromTodo";
  if (todo && (todoLines.length > 0 || todoAction))
    req.todo_revision = todo.revision;
  return { req, ignored };
}

/** Whether an applied part wrote anything. The response says so only through its report: a
 * written issue has an entry `<address>: <what was done>` on its address, a written task line
 * one `line <n>: <what was done>` on TODO.md; a part that already had the value has none (and
 * with nothing written at all there is no log entry). */
function wrote(res: BulkResponse, p: PartResultView): boolean {
  if (!res.entry_id) return false;
  return res.report.some((e) =>
    e.kind !== "refused" &&
    (p.line != null
      ? e.where === "TODO.md" && e.msg.startsWith(`line ${p.line}: `)
      : e.address === p.address && e.msg.startsWith(`${p.address}: `)),
  );
}

export function bulkOutcome(
  res: BulkResponse,
  labelOf: (p: PartResultView) => string,
): { changed: number; unchanged: number; skipped: { label: string; reason: string }[] } {
  let changed = 0;
  let unchanged = 0;
  const skipped: { label: string; reason: string }[] = [];
  for (const p of res.results) {
    if (!p.ok) skipped.push({ label: labelOf(p), reason: p.reason ?? "" });
    else if (wrote(res, p)) changed++;
    else unchanged++;
  }
  return { changed, unchanged, skipped };
}

/** The result line: `2 changed · 1 unchanged · 1 skipped · 1 ignored` (zero counts left out,
 * except `0 changed` when nothing else is said about the applied parts). */
export function outcomeSummary(r: { changed: number; unchanged: number; skipped: unknown[]; ignored: unknown[] }): string {
  const parts: string[] = [];
  if (r.changed || !r.unchanged) parts.push(`${r.changed} changed`);
  if (r.unchanged) parts.push(`${r.unchanged} unchanged`);
  if (r.skipped.length) parts.push(`${r.skipped.length} skipped`);
  if (r.ignored.length) parts.push(`${r.ignored.length} ignored`);
  return parts.join(" · ");
}

/** `close` if any selected issue is open or any selected task is not struck, else `reopen`. */
export function closeOrReopen(
  ids: ReadonlySet<string>,
  issues: Map<string, IssueSummary>,
  todo: TodoView | undefined,
): "close" | "reopen" {
  for (const id of ids) {
    const line = lineOf(id, todo);
    if (line === null) {
      const it = issues.get(id);
      if (it && !it.closed) return "close";
    } else if (line?.kind === "task" && !line.struck) return "close";
  }
  return "reopen";
}

/** The columns the selected issues' workspaces have: the first workspace's in its order, then
 * the others' new names; one entry per name. */
export function columnChoicesFor(
  ids: ReadonlySet<string>,
  issues: Map<string, IssueSummary>,
  config: ConfigView,
): { name: string; mark: string }[] {
  const out: { name: string; mark: string }[] = [];
  const seenWs = new Set<string>();
  const seenCol = new Set<string>();
  for (const id of ids) {
    // A TODO selection's issue lines are named by their address; plain tasks have no column.
    const it = issues.get(id);
    if (!it || seenWs.has(it.workspace)) continue;
    seenWs.add(it.workspace);
    const ws = config.workspaces.find((w) => w.name === it.workspace);
    for (const c of ws?.columns ?? []) {
      if (seenCol.has(c.name)) continue;
      seenCol.add(c.name);
      out.push({ name: c.name, mark: c.mark });
    }
  }
  return out;
}

/** Sorted union of the tags of the selected issues and tasks. */
export function tagsInSelection(
  ids: ReadonlySet<string>,
  issues: Map<string, IssueSummary>,
  todo: TodoView | undefined,
): string[] {
  const tags = new Set<string>();
  for (const id of ids) {
    const line = lineOf(id, todo);
    const list =
      line === null
        ? issues.get(id)?.tags
        : line?.kind === "task"
          ? line.tags
          : undefined;
    for (const t of list ?? []) tags.add(t);
  }
  return [...tags].sort();
}

/** After a bulk write changed TODO.md, the selection's task-line ids (which carry the line's
 * text) are moved to the lines as they are now: with the same number of lines, line for line
 * (a bulk edit rewrites task lines in place); otherwise by the old text, nearest the old place.
 * Returns old id → new id, or null for a line that can't be found any more. Address ids and ids
 * that didn't name a line of `before` are not in the map. */
export function rekeyLines(ids: Iterable<string>, before: TodoView, after: TodoView): Map<string, string | null> {
  const out = new Map<string, string | null>();
  const sameShape = before.lines.length === after.lines.length;
  for (const id of ids) {
    if (!id.startsWith(LINE)) continue;
    const old = lineOf(id, before);
    if (!old) continue;
    let now: TodoLineView | undefined;
    if (sameShape) {
      const l = after.lines[old.index];
      if (l && l.kind === old.kind) now = l;
    } else {
      const i = findLine(after.lines, { kind: old.kind, text: old.text, index: old.index });
      if (i !== null) now = after.lines[i];
    }
    const ref = now ? lineRef(now) : null;
    out.set(id, ref === null ? null : "address" in ref ? ref.address : LINE + JSON.stringify(ref));
  }
  return out;
}

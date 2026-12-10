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
import { findLine, type LineRef } from "./todo";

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

export function bulkOutcome(
  res: BulkResponse,
  labelOf: (p: PartResultView) => string,
): { changed: number; skipped: { label: string; reason: string }[] } {
  let changed = 0;
  const skipped: { label: string; reason: string }[] = [];
  for (const p of res.results) {
    if (p.ok) changed++;
    else skipped.push({ label: labelOf(p), reason: p.reason ?? "" });
  }
  return { changed, skipped };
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

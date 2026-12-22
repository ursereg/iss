// Quick-field actions (design 2.5 "edit in place", "send to TODO"): turn one field's new value into
// the stage 2 request, refuse bad input locally with a notice, else send it through the Task 7
// mutation. Issue edits carry the issue revision, task edits the TODO revision the user saw.
import type { QueryClient } from "@tanstack/query-core";
import type {
  ConfigView,
  EditRequest,
  IssueSummary,
  TodoEditTaskRequest,
  TodoLineView,
  TodoView,
} from "../api/types";
import { headings } from "../lib/todo";
import { setSettings, settings } from "../state/settingsStore";
import { editIssue, moveIssue, notifyUndoable, todoAdd, todoAddHeading, todoEditTask } from "./mutations";
import { notify } from "./notices";

/** `column` is an issue's, by name; `mark` a plain task's. */
export type QuickField = "title" | "mark" | "column" | "priority" | "due" | "estimate" | "tags";

export type Refused = { error: string };

const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

/** Space-separated tags; a leading `#` is dropped, empty parts too. */
export function parseTags(text: string): string[] {
  return text
    .split(/\s+/)
    .map((t) => t.replace(/^#+/, ""))
    .filter((t) => t !== "");
}

function parsePriority(value: string | number): number | Refused {
  const p = typeof value === "number" ? value : Number(String(value).trim() || "0");
  return Number.isInteger(p) && p >= 0 && p <= 3 ? p : { error: `priority must be 0–3, not ${value}` };
}

function parseDue(value: string | number): string | null | Refused {
  const d = String(value).trim();
  if (d === "") return null;
  return DATE_RE.test(d) ? d : { error: `due date must be YYYY-MM-DD, not "${d}"` };
}

function parseTitle(value: string | number): string | Refused {
  const t = String(value).trim();
  return t === "" ? { error: "the title can't be empty" } : t;
}

const refused = (v: unknown): v is Refused => typeof v === "object" && v !== null && "error" in v;

export function issueEditRequest(
  s: IssueSummary,
  field: QuickField,
  value: string | number,
  ctx: { config: ConfigView },
): EditRequest | Refused {
  const req = (changes: Record<string, unknown>): EditRequest => ({
    address: s.address,
    revision: s.revision,
    changes,
    add_tags: [],
    remove_tags: [],
  });
  switch (field) {
    case "column": {
      const column = String(value);
      const ws = ctx.config.workspaces.find((w) => w.name === s.workspace);
      const known = ws?.columns.some((c) => c.name === column);
      return known ? req({ column }) : { error: `workspace ${s.workspace} has no column ${column}` };
    }
    case "mark":
      return { error: "an issue is moved to a column, not marked" };
    case "priority": {
      const p = parsePriority(value);
      return refused(p) ? p : req({ priority: p });
    }
    case "due": {
      const d = parseDue(value);
      return refused(d) ? d : req({ due: d });
    }
    case "estimate": {
      const e = String(value).trim();
      return req({ estimate: e === "" ? 0 : e });
    }
    case "tags":
      return req({ tags: parseTags(String(value)) });
    case "title": {
      const t = parseTitle(value);
      return refused(t) ? t : req({ title: t });
    }
  }
}

export function taskEditRequest(
  line: TodoLineView,
  todoRevision: string,
  field: QuickField,
  value: string | number,
): TodoEditTaskRequest | Refused {
  const req = (part: Partial<TodoEditTaskRequest>): TodoEditTaskRequest => ({
    line: line.index,
    revision: todoRevision,
    ...part,
  });
  switch (field) {
    case "mark": {
      const mark = String(value);
      return mark.length === 1 ? req({ mark }) : { error: `a mark is one character, not "${mark}"` };
    }
    case "column":
      return { error: "a plain task has no column" };
    case "priority": {
      const p = parsePriority(value);
      return refused(p) ? p : req({ priority: p });
    }
    case "due": {
      const d = parseDue(value);
      // "" clears the due date of a task line (stage 1 rule); null would mean "unchanged".
      return refused(d) ? d : req({ due: d ?? "" });
    }
    case "estimate":
      return req({ est: String(value).trim() });
    case "tags":
      return req({ tags: parseTags(String(value)) });
    case "title": {
      const t = parseTitle(value);
      return refused(t) ? t : req({ title: t });
    }
  }
}

/** Cross out: close or reopen an issue; drop or restore a plain task (design 2.5). */
export function closeToggleRequest(s: IssueSummary): EditRequest;
export function closeToggleRequest(line: TodoLineView, todoRevision: string): TodoEditTaskRequest;
export function closeToggleRequest(
  x: IssueSummary | TodoLineView,
  todoRevision?: string,
): EditRequest | TodoEditTaskRequest {
  if (todoRevision === undefined) {
    const s = x as IssueSummary;
    return { address: s.address, revision: s.revision, changes: { closed: !s.closed }, add_tags: [], remove_tags: [] };
  }
  const line = x as TodoLineView;
  return { line: line.index, revision: todoRevision, struck: !line.struck };
}

export async function applyIssueField(
  qc: QueryClient,
  s: IssueSummary,
  field: QuickField,
  value: string | number,
  config: ConfigView,
): Promise<boolean> {
  const req = issueEditRequest(s, field, value, { config });
  if (refused(req)) {
    notify(req.error, "error");
    return false;
  }
  return (await editIssue(qc, req)).ok;
}

export async function applyTaskField(
  qc: QueryClient,
  line: TodoLineView,
  todoRevision: string,
  field: QuickField,
  value: string | number,
): Promise<boolean> {
  const req = taskEditRequest(line, todoRevision, field, value);
  if (refused(req)) {
    notify(req.error, "error");
    return false;
  }
  return (await todoEditTask(qc, req)).ok;
}

export async function applyIssueCloseToggle(qc: QueryClient, s: IssueSummary): Promise<boolean> {
  const r = await editIssue(qc, closeToggleRequest(s));
  if (r.ok) notifyUndoable(qc, `${s.closed ? "reopened" : "closed"} ${s.short_ref}`, r.value.entry_id);
  return r.ok;
}

export async function applyTaskCloseToggle(qc: QueryClient, line: TodoLineView, todoRevision: string): Promise<boolean> {
  const r = await todoEditTask(qc, closeToggleRequest(line, todoRevision));
  if (r.ok) notifyUndoable(qc, `${line.struck ? "restored" : "crossed out"} “${line.title ?? line.text}”`, r.value.entry_id);
  return r.ok;
}

/** The heading `t` sends to: the last one used while it still exists, else null (Decision 7). */
export function todoHeadingFor(todo: TodoView): string | null {
  const last = settings().lastHeading;
  return last !== null && headings(todo.lines).includes(last) ? last : null;
}

/**
 * Send an issue to the TODO under `heading`. An issue already on the TODO is not sent again; the
 * notice says where it is. `heading` null with headings in the file means the caller must ask
 * (HeadingPicker) — nothing is sent; with no heading in the file the line goes to the end.
 */
export async function sendToTodo(
  qc: QueryClient,
  s: IssueSummary,
  heading: string | null,
  todo: TodoView,
): Promise<"sent" | "already" | "ask" | "failed"> {
  const line = todo.lines.find((l) => l.kind === "issue" && l.address === s.address);
  if (line || s.on_todo) {
    const under = line ? sectionHeading(todo, line.index) : s.todo_heading;
    notify(under ? `${s.short_ref} is already on the TODO under ${under}` : `${s.short_ref} is already on the TODO`);
    return "already";
  }
  if (heading === null && headings(todo.lines).length > 0) return "ask";
  return (await addToTodo(qc, s.address, heading, todo)) ? "sent" : "failed";
}

/**
 * `heading` in the TODO (HeadingPicker's "New heading…"): the TODO as it is when the heading is
 * there, else the heading is added at the end of TODO.md first — the TODO view's + heading write
 * (`/api/todo/add-heading`), its own log entry. Returns the TODO to write against next, or null
 * when adding it failed (the notice is shown).
 */
export async function ensureHeading(qc: QueryClient, todo: TodoView, heading: string): Promise<TodoView | null> {
  if (headings(todo.lines).includes(heading)) return todo;
  const r = await todoAddHeading(qc, { name: heading, before: null, revision: todo.revision });
  return r.ok ? r.value.todo : null;
}

/** Add `address` to the TODO under `heading` (made first when new: two log entries, the heading's
 * and the line's), or at the end of the file for null; remembers the heading for `t`. */
export async function addToTodo(
  qc: QueryClient,
  address: string,
  heading: string | null,
  todo: TodoView,
): Promise<boolean> {
  const t = heading === null ? todo : await ensureHeading(qc, todo, heading);
  if (!t) return false;
  const r = await todoAdd(qc, { address, heading, revision: t.revision });
  if (!r.ok) return false;
  if (heading !== null) setSettings({ lastHeading: heading });
  return true;
}

function sectionHeading(todo: TodoView, index: number): string | null {
  let h: string | null = null;
  for (const l of todo.lines) {
    if (l.index >= index) break;
    if (l.kind === "heading") h = l.heading;
  }
  return h;
}

/** Move a local issue to the repo `toKey` (MoveRepoPicker), with the revision the row was read at. */
export async function moveTo(qc: QueryClient, s: IssueSummary, toKey: string): Promise<boolean> {
  const r = await moveIssue(qc, { address: s.address, to: toKey, revision: s.revision });
  if (!r.ok) return false;
  notify(`moved ${s.short_ref} → ${r.value.issue?.short_ref ?? r.value.address}`);
  return true;
}

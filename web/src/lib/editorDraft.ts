// The issue editor's state as pure data: drafts typed in the app, clashes with
// the file changing underneath, the save request built from current data, and
// the small async helpers (a save queue, a debounce) the editor drives.
//
// Anti-goal (design 2.5): never lose an edit typed in the app or in the editor.
// A field being typed keeps its text; a field not being typed follows the file;
// when both moved, the clash keeps both versions until the user picks one.
import type { EditRequest, IssueFull, IssueResponse } from "../api/types";

export type EditField = "title" | "column" | "tags" | "priority" | "due" | "estimate" | "description";
export type Value = string | number | string[] | null;

/** `base`: the file's value the typing started from. */
export interface Draft {
  base: Value;
  text: Value;
}
export interface Clash {
  mine: Value;
  theirs: Value;
}

export interface EditorState {
  address: string;
  revision: string;
  issue: IssueFull;
  drafts: Partial<Record<EditField, Draft>>;
  clashes: Partial<Record<EditField, Clash>>;
}

export const DESCRIPTION_PAUSE_MS = 1000;

export function valueOf(issue: IssueFull, f: EditField): Value {
  switch (f) {
    case "estimate":
      return issue.estimate_text ?? "";
    case "due":
      return issue.due ?? "";
    case "tags":
      return [...issue.tags];
    default:
      return issue[f];
  }
}

/** The server's `norm_text` (description) and strip (title). */
function normText(v: Value): string {
  return String(v ?? "")
    .replace(/\r\n/g, "\n")
    .trim();
}

export function sameValue(f: EditField, a: Value, b: Value): boolean {
  if (f === "title" || f === "description") return normText(a) === normText(b);
  if (f === "tags") {
    const sa = new Set(Array.isArray(a) ? a : []);
    const sb = new Set(Array.isArray(b) ? b : []);
    if (sa.size !== sb.size) return false;
    for (const t of sa) if (!sb.has(t)) return false;
    return true;
  }
  return a === b;
}

export function initEditor(issue: IssueFull): EditorState {
  return { address: issue.address, revision: issue.revision, issue, drafts: {}, clashes: {} };
}

export function edit(s: EditorState, f: EditField, text: Value): EditorState {
  const base = s.drafts[f]?.base ?? valueOf(s.issue, f);
  return { ...s, drafts: { ...s.drafts, [f]: { base, text } } };
}

function without<T extends object>(o: T, k: keyof T): T {
  const r = { ...o };
  delete r[k];
  return r;
}

export function leave(s: EditorState, f: EditField): EditorState {
  const d = s.drafts[f];
  if (!d || s.clashes[f]) return s;
  if (!sameValue(f, d.text, valueOf(s.issue, f))) return s;
  return { ...s, drafts: without(s.drafts, f) };
}

export function incoming(s: EditorState, issue: IssueFull): EditorState {
  if (issue.revision === s.revision) return s;
  const drafts = { ...s.drafts };
  const clashes = { ...s.clashes };
  for (const f of Object.keys(drafts) as EditField[]) {
    const d = drafts[f];
    if (!d) continue;
    const now = valueOf(issue, f);
    if (sameValue(f, now, d.base)) continue;
    if (sameValue(f, now, d.text)) {
      delete drafts[f];
      delete clashes[f];
      continue;
    }
    clashes[f] = { mine: d.text, theirs: now };
  }
  return { ...s, issue, revision: issue.revision, drafts, clashes };
}

function wire(f: EditField, text: Value): unknown {
  if (f === "estimate") return text === "" ? 0 : text;
  if (f === "due") return text === "" ? null : text;
  return text;
}

export function saveRequest(s: EditorState, f: EditField): EditRequest | null {
  const d = s.drafts[f];
  if (!d || s.clashes[f]) return null;
  if (sameValue(f, d.text, valueOf(s.issue, f))) return null;
  return { address: s.address, revision: s.revision, changes: { [f]: wire(f, d.text) }, add_tags: [], remove_tags: [] };
}

/** After a save of `f`: the other fields follow the answer. `sent`: the text the request carried.
 *  When `f` wasn't typed in since it was sent and the server stored it in another form
 *  (`1d` → `8h`, `90m` → `1h30m`), the server's value is adopted: the draft goes, so a later
 *  outside change or undo isn't read as a clash. Otherwise `f` keeps the typed text (still being
 *  typed, or only normalised the way `sameValue` reads it, e.g. a trailing newline) on the saved
 *  value as its base. */
export function saved(s: EditorState, f: EditField, res: IssueResponse, sent: Value): EditorState {
  if (!res.issue) return { ...s, revision: res.revision };
  const issue = res.issue;
  const d = s.drafts[f];
  if (!d) return incoming(s, issue);
  const now = valueOf(issue, f);
  const untouched = JSON.stringify(d.text) === JSON.stringify(sent);
  // Re-base or drop f before `incoming` so the saved value isn't read as an outside change.
  const drafts =
    untouched && !sameValue(f, d.text, now) ? without(s.drafts, f) : { ...s.drafts, [f]: { base: now, text: d.text } };
  return incoming({ ...s, drafts }, issue);
}

export function refused(s: EditorState, _f: EditField, current: IssueFull | null): EditorState {
  return current ? incoming(s, current) : s;
}

export function choose(s: EditorState, f: EditField, pick: "mine" | "theirs"): EditorState {
  const c = s.clashes[f];
  if (!c) return s;
  const clashes = without(s.clashes, f);
  if (pick === "theirs") return { ...s, drafts: without(s.drafts, f), clashes };
  return { ...s, clashes, drafts: { ...s.drafts, [f]: { base: c.theirs, text: c.mine } } };
}

export function renamed(s: EditorState, address: string): EditorState {
  return { ...s, address };
}

// --- not pushed --------------------------------------------------------------

export interface NotPushedRow {
  field: string;
  old: unknown;
  now: unknown;
}

const FIELDS = ["title", "description", "column", "closed", "tags", "priority", "due", "estimate"] as const;

export function notPushedRows(issue: IssueFull): NotPushedRow[] {
  if (issue.local || issue.new_issue) return [];
  const unpushed = new Set(issue.unpushed);
  return FIELDS.filter((f) => unpushed.has(f) && f in issue.base).map((f) => ({
    field: f,
    old: issue.base[f],
    now: issue[f],
  }));
}

export function revertRequest(issue: IssueFull, field: string): EditRequest {
  return {
    address: issue.address,
    revision: issue.revision,
    changes: { [field]: issue.base[field] },
    add_tags: [],
    remove_tags: [],
  };
}

// --- async helpers -----------------------------------------------------------

/** Runs jobs one at a time in call order; a failed job doesn't stop the next. */
export class SaveQueue {
  private tail: Promise<unknown> = Promise.resolve();

  run<T>(job: () => Promise<T>): Promise<T> {
    const next = this.tail.then(job, job);
    this.tail = next.catch(() => undefined);
    return next;
  }
}

export function debounce(
  ms: number,
  fn: () => void,
): { call(): void; flush(): void; cancel(): void; pending(): boolean } {
  let timer: ReturnType<typeof setTimeout> | null = null;
  const cancel = () => {
    if (timer !== null) clearTimeout(timer);
    timer = null;
  };
  return {
    call() {
      cancel();
      timer = setTimeout(() => {
        timer = null;
        fn();
      }, ms);
    },
    flush() {
      if (timer === null) return;
      cancel();
      fn();
    },
    cancel,
    pending: () => timer !== null,
  };
}

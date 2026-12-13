// Filter syntax (design 2.6, plan Decision 5): parsed and matched in the browser.
import type { IssueSummary, TodoLineView } from "../api/types";
import { meOf, type Usernames } from "./assignee";

export type IsKey = "closed" | "open" | "conflict" | "unpushed" | "todo" | "local";

type DueOp = "<" | "<=" | ">" | ">=" | "=";

export type Term = { neg: boolean } & (
  | { k: "word"; v: string }
  | { k: "tag"; v: string }
  | { k: "prio"; v: 1 | 2 | 3 }
  | { k: "col" | "remote" | "repo"; v: string }
  | { k: "due"; op: DueOp; v: string }
  | { k: "due-none" }
  | { k: "is"; v: IsKey }
  // `@me`, `@none` (unassigned) or `@<username>`
  | { k: "assignee"; v: string }
);

export interface Filter {
  terms: Term[];
  bad: { token: string; reason: string }[];
}

export interface FilterSubject {
  title: string;
  ref: string | null;
  tags: string[];
  priority: number;
  column: string | null;
  remote: string | null;
  repoKey: string | null;
  due: string | null;
  closed: boolean;
  conflict: boolean;
  unpushed: boolean;
  onTodo: boolean;
  local: boolean;
  /** GitLab usernames ([] for local issues and task lines). */
  assignees: string[];
  /** The user's username for this issue's remote (lower case), or null: nothing is "me". */
  me: string | null;
}

/** The filter's grammar in one line, for the filter box's tooltip. */
export const FILTER_HELP =
  "Filter the focused view: words, #tag, ! !! !!!, col:, remote:, repo:, due<YYYY-MM-DD, due:none, " +
  "is:closed|open|conflict|unpushed|todo|local, @me, @username, @none (unassigned); - in front negates";

const IS_KEYS: readonly IsKey[] = ["closed", "open", "conflict", "unpushed", "todo", "local"];

/** Split on whitespace; `"…"` keeps a phrase as one token (a leading `-` may precede the quote). */
function tokenize(text: string): { raw: string; quoted: boolean }[] {
  const out: { raw: string; quoted: boolean }[] = [];
  let i = 0;
  const n = text.length;
  while (i < n) {
    while (i < n && /\s/.test(text[i]!)) i++;
    if (i >= n) break;
    let neg = "";
    if (text[i] === "-" && text[i + 1] === '"') {
      neg = "-";
      i++;
    }
    if (text[i] === '"') {
      const end = text.indexOf('"', i + 1);
      const stop = end < 0 ? n : end;
      out.push({ raw: neg + text.slice(i + 1, stop), quoted: true });
      i = end < 0 ? n : end + 1;
      continue;
    }
    const start = i;
    while (i < n && !/\s/.test(text[i]!)) i++;
    out.push({ raw: text.slice(start, i), quoted: false });
  }
  return out;
}

/** A real calendar date in `YYYY-MM-DD` form. */
function isDate(v: string): boolean {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(v);
  if (!m) return false;
  const y = Number(m[1]);
  const mo = Number(m[2]);
  const d = Number(m[3]);
  if (mo < 1 || mo > 12 || d < 1) return false;
  return d <= new Date(Date.UTC(y, mo, 0)).getUTCDate();
}

type Parsed = Term | { bad: string } | null;

function parseBody(body: string, neg: boolean): Parsed {
  const low = body.toLowerCase();
  if (/^#./.test(low)) return { neg, k: "tag", v: low.slice(1) };
  if (/^@./.test(low)) return { neg, k: "assignee", v: low.slice(1) };
  if (low === "!" || low === "!!" || low === "!!!") return { neg, k: "prio", v: low.length as 1 | 2 | 3 };
  const due = /^due(<=|>=|<|>|=|:)(.*)$/.exec(low);
  if (due) {
    const op = due[1]!;
    const v = due[2]!;
    if (op === ":" && v === "none") return { neg, k: "due-none" };
    if (!isDate(v)) return { bad: "date must be YYYY-MM-DD" };
    return { neg, k: "due", op: op === ":" ? "=" : (op as DueOp), v };
  }
  const kv = /^(col|remote|repo|is):(.+)$/.exec(low);
  if (kv) {
    const key = kv[1]!;
    const v = kv[2]!;
    if (key === "is") {
      if (!(IS_KEYS as readonly string[]).includes(v)) return { bad: `is: takes ${IS_KEYS.join(", ")}` };
      return { neg, k: "is", v: v as IsKey };
    }
    return { neg, k: key as "col" | "remote" | "repo", v };
  }
  return null;
}

export function parseFilter(text: string): Filter {
  const f: Filter = { terms: [], bad: [] };
  for (const { raw, quoted } of tokenize(text)) {
    let neg = false;
    let body = raw;
    if (body.length > 1 && body.startsWith("-")) {
      neg = true;
      body = body.slice(1);
    }
    if (body === "") continue; // `""` or `-""`
    const parsed = quoted ? null : parseBody(body, neg);
    if (parsed === null) f.terms.push({ neg, k: "word", v: body.toLowerCase() });
    else if ("bad" in parsed) f.bad.push({ token: raw, reason: parsed.bad });
    else f.terms.push(parsed);
  }
  return f;
}

function repoMatches(key: string | null, v: string): boolean {
  if (!key) return false;
  const k = key.toLowerCase();
  const parts = k.split("/");
  return k === v || parts[parts.length - 1] === v || parts.slice(-2).join("/") === v;
}

function holds(t: Term, s: FilterSubject): boolean {
  switch (t.k) {
    case "word":
      return s.title.toLowerCase().includes(t.v) || (s.ref?.toLowerCase().includes(t.v) ?? false);
    case "tag":
      return s.tags.some((x) => x.toLowerCase() === t.v) || s.column?.toLowerCase() === t.v;
    case "prio":
      return s.priority === t.v;
    case "col":
      return s.column?.toLowerCase() === t.v;
    case "remote":
      return s.remote?.toLowerCase() === t.v;
    case "repo":
      return repoMatches(s.repoKey, t.v);
    case "assignee":
      if (t.v === "none") return s.assignees.length === 0;
      if (t.v === "me") return s.me !== null && s.assignees.some((a) => a.toLowerCase() === s.me);
      return s.assignees.some((a) => a.toLowerCase() === t.v);
    case "due-none":
      return s.due === null;
    case "due": {
      if (s.due === null) return false;
      const d = s.due.slice(0, 10);
      switch (t.op) {
        case "<":
          return d < t.v;
        case "<=":
          return d <= t.v;
        case ">":
          return d > t.v;
        case ">=":
          return d >= t.v;
        case "=":
          return d === t.v;
      }
      return false;
    }
    case "is":
      switch (t.v) {
        case "closed":
          return s.closed;
        case "open":
          return !s.closed;
        case "conflict":
          return s.conflict;
        case "unpushed":
          return s.unpushed;
        case "todo":
          return s.onTodo;
        case "local":
          return s.local;
      }
  }
}

/** Every term holds (AND); a negated term must not hold. */
export function matches(f: Filter, s: FilterSubject): boolean {
  return f.terms.every((t) => holds(t, s) !== t.neg);
}

/** `names`: the users' usernames per remote (lib/assignee.ts); without it nothing is "me". */
export function subjectOfSummary(s: IssueSummary, names?: Usernames): FilterSubject {
  return {
    title: s.title,
    ref: s.short_ref,
    tags: s.tags,
    priority: s.priority,
    column: s.column,
    remote: s.remote,
    repoKey: s.repo,
    due: s.due,
    closed: s.closed,
    conflict: s.conflict,
    unpushed: s.unpushed.length > 0,
    onTodo: s.on_todo,
    local: s.local,
    assignees: s.assignees ?? [],
    me: names ? meOf(s, names) : null,
  };
}

/** An issue line uses its issue's summary; a task line (or an issue line without one) its own parts. */
export function subjectOfTodoLine(
  line: TodoLineView,
  summary: IssueSummary | undefined,
  names?: Usernames,
): FilterSubject {
  if (line.kind === "issue" && summary) return { ...subjectOfSummary(summary, names), onTodo: true };
  return {
    title: line.title ?? line.text,
    ref: line.kind === "issue" ? (line.key ?? null) : null,
    tags: line.tags ?? [],
    priority: line.priority ?? 0,
    column: null,
    remote: null,
    repoKey: null,
    due: line.due ?? null,
    closed: line.struck ?? false,
    conflict: false,
    unpushed: false,
    onTodo: true,
    local: false,
    assignees: [],
    me: null,
  };
}

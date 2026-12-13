// Text for Dock: Log (design 2.5): entry summaries, field values, change lines, times.
// Everything here is plain text; the panel renders it as text nodes, never as HTML.
import type { Hunk, LogEntryView, LogTarget, ReportDict } from "../api/types";

/** The entry's targets, typed (the API serves them as plain dicts). */
export function targetsOf(e: LogEntryView): LogTarget[] {
  return (e.targets as unknown as LogTarget[]).map((t) => ({ ...t, fields: t.fields ?? {} }));
}

/** Report entries (Entry.as_dict), typed; a missing `address` becomes null. */
export function reportOf(list: unknown[]): ReportDict[] {
  return list.map((x) => {
    const d = (x ?? {}) as Record<string, unknown>;
    return {
      where: typeof d.where === "string" ? d.where : "",
      msg: typeof d.msg === "string" ? d.msg : "",
      kind: typeof d.kind === "string" ? d.kind : "",
      address: typeof d.address === "string" ? d.address : null,
    };
  });
}

/** As `iss.util.fmt_dur`, with "" where it returns None. */
export function fmtDur(sec: number | null | undefined): string {
  if (!sec) return "";
  const s = Math.trunc(sec);
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  return (h ? `${h}h` : "") + (m ? `${m}m` : "") || "0m";
}

const EMPTY = "—";

/** One field value as the log shows it. */
export function fmtValue(field: string, v: unknown): string {
  switch (field) {
    case "estimate":
      return fmtDur(typeof v === "number" ? v : null) || EMPTY;
    case "tags":
      return Array.isArray(v) && v.length ? v.map((t) => `#${t}`).join(" ") : EMPTY;
    case "priority": {
      const n = typeof v === "number" ? v : 0;
      return n > 0 ? "!".repeat(n) : "none";
    }
    case "closed":
      return v ? "closed" : "open";
  }
  if (v === null || v === undefined || v === "") return EMPTY;
  if (typeof v === "string") return v;
  if (typeof v === "number" || typeof v === "boolean") return String(v);
  return JSON.stringify(v);
}

export type ChangeLine =
  | { address: string; field: string; old: string; new: string }
  | { address: string; field: "description"; added: number; removed: number; hunks: Hunk[] };

/** Lines of `a` not matched by a line of `b`, counting repeats (multiset difference). */
function unmatched(a: string[], b: string[]): number {
  const left = new Map<string, number>();
  for (const l of b) left.set(l, (left.get(l) ?? 0) + 1);
  let n = 0;
  for (const l of a) {
    const c = left.get(l) ?? 0;
    if (c > 0) left.set(l, c - 1);
    else n++;
  }
  return n;
}

/** One line per changed field of every target; the description as counts plus its hunks. */
export function changeLines(e: LogEntryView): ChangeLine[] {
  const out: ChangeLine[] = [];
  for (const t of targetsOf(e)) {
    for (const [field, ch] of Object.entries(t.fields)) {
      if ("diff" in ch) {
        const hunks = ch.diff ?? [];
        let added = 0;
        let removed = 0;
        for (const h of hunks) {
          added += unmatched(h.new, h.old);
          removed += unmatched(h.old, h.new);
        }
        out.push({ address: t.address, field: "description", added, removed, hunks });
      } else {
        out.push({ address: t.address, field, old: fmtValue(field, ch.old), new: fmtValue(field, ch.new) });
      }
    }
  }
  return out;
}

function issues(n: number): string {
  return `${n} issue${n === 1 ? "" : "s"}`;
}

/** Changed fields over all targets, first-seen order, plus `comment` when one was filed. */
function fieldsOf(ts: LogTarget[]): string {
  const fields = [...new Set(ts.flatMap((t) => Object.keys(t.fields)))];
  if (ts.some((t) => t.comment_filed)) fields.push("comment");
  return fields.join(", ");
}

/** The entry in one line. `find` looks an entry up by id in the loaded pages (for `undo`). */
export function entrySummary(
  e: LogEntryView,
  refOf: (address: string) => string,
  find?: (id: string) => LogEntryView | undefined,
): string {
  const ts = targetsOf(e);
  const addrs = e.addresses.length ? e.addresses : [...new Set(ts.map((t) => t.address))];
  const refs = addrs.map(refOf).join(", ");
  const who = addrs.length === 1 ? refOf(addrs[0]) : issues(addrs.length);
  switch (e.kind) {
    case "edit":
    case "bulk": {
      const f = fieldsOf(ts);
      return `${e.kind} ${who}${f ? `: ${f}` : ""}`;
    }
    case "close": {
      const ch = ts[0]?.fields.closed;
      const reopened = ch && "new" in ch && !ch.new;
      return `${reopened ? "reopen" : "close"} ${refs}`;
    }
    case "new":
    case "delete":
    case "conflict":
      return `${e.kind} ${refs}`;
    case "move":
      // addresses = [old, new] (the op-log's move entry).
      if (addrs.length >= 2) return `move ${refOf(addrs[0])} → ${refOf(addrs[1])}`;
      break;
    case "todo":
      return "todo: TODO.md";
    case "undo": {
      const undone = e.undoes && find ? find(e.undoes) : undefined;
      return `undo: ${undone ? entrySummary(undone, refOf, find) : "an operation"}`;
    }
    case "sync-push":
    case "sync-pull":
      return `${e.kind} ${issues(addrs.length)}`;
    case "skipped": {
      const msg = reportOf(e.report)[0]?.msg ?? "";
      return `skipped${refs ? ` ${refs}` : ""}${msg ? `: ${msg}` : ""}`;
    }
  }
  return `${e.kind}${refs ? ` ${refs}` : ""}`;
}

/** Ids of every entry some loaded entry undoes. */
export function undoneIds(entries: LogEntryView[]): Set<string> {
  const out = new Set<string>();
  for (const e of entries) if (e.undoes) out.add(e.undoes);
  return out;
}

/** Addresses this entry offers Resolve for: its own if it is a conflict entry, and the conflict
 * report entries' (a sync run's) — only those still in conflict. */
export function resolvableAddresses(e: LogEntryView, inConflict: (address: string) => boolean): string[] {
  const out: string[] = [];
  if (e.kind === "conflict") out.push(...e.addresses);
  for (const r of reportOf(e.report)) if (r.kind === "conflict" && r.address) out.push(r.address);
  return [...new Set(out)].filter(inConflict);
}

const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

/** Local `HH:MM` for today, `Mon D HH:MM` for any other day. */
export function timeLabel(iso: string, now: Date): string {
  const t = new Date(iso);
  if (Number.isNaN(t.getTime())) return iso;
  const hm = `${String(t.getHours()).padStart(2, "0")}:${String(t.getMinutes()).padStart(2, "0")}`;
  const today = t.getFullYear() === now.getFullYear() && t.getMonth() === now.getMonth() && t.getDate() === now.getDate();
  return today ? hm : `${MONTHS[t.getMonth()]} ${t.getDate()} ${hm}`;
}

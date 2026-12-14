// TODO.md structure helpers over the server's parsed lines (`/api/todo`). Pure.
import type { TodoLineView, WorkspaceView } from "../api/types";

/** An issue or task line: the lines the user acts on. */
export function isItem(l: TodoLineView): boolean {
  return l.kind === "issue" || l.kind === "task";
}

/** Heading names in file order. */
export function headings(lines: TodoLineView[]): string[] {
  return lines.filter((l) => l.kind === "heading" && l.heading !== null).map((l) => l.heading as string);
}

/** What "New heading…" offers for the typed `query`: its trimmed text when that is not empty, one
 *  line and no heading has that name; else null. The server checks the rest. */
export function newHeadingName(existing: string[], query: string): string | null {
  const name = query.trim();
  if (name === "" || /[\r\n]/.test(name) || existing.includes(name)) return null;
  return name;
}

export interface Section {
  heading: string | null;
  headingIndex: number | null;
  items: number[];
}

/** Sections in file order; the lines before the first heading form a headless section only when they hold items. */
export function sections(lines: TodoLineView[]): Section[] {
  const out: Section[] = [];
  let cur: Section = { heading: null, headingIndex: null, items: [] };
  for (let i = 0; i < lines.length; i++) {
    const l = lines[i];
    if (l.kind === "heading") {
      if (cur.headingIndex !== null || cur.items.length) out.push(cur);
      cur = { heading: l.heading, headingIndex: i, items: [] };
    } else if (isItem(l)) {
      cur.items.push(i);
    }
  }
  if (cur.headingIndex !== null || cur.items.length) out.push(cur);
  return out;
}

/** Which right-hand slots a TODO section uses: a slot whose field no item of the section has collapses. */
export type SlotUse = { prio: boolean; due: boolean; est: boolean };

/** Line index of every item → its section's slot use (a slot is used when any item line of the
 * section, issue or plain task, has a value). */
export function sectionSlots(lines: TodoLineView[], secs: Section[]): Map<number, SlotUse> {
  const out = new Map<number, SlotUse>();
  for (const s of secs) {
    const use: SlotUse = { prio: false, due: false, est: false };
    for (const i of s.items) {
      const l = lines[i];
      if ((l.priority ?? 0) > 0) use.prio = true;
      if (l.due) use.due = true;
      if (l.est) use.est = true;
    }
    for (const i of s.items) out.set(i, use);
  }
  return out;
}

/** Indices of headings and items in file order. With `keep`, items failing it are hidden, and so are
 * headings whose section keeps no item. Title, blank and comment lines are never rows. */
export function visibleRows(lines: TodoLineView[], keep?: (l: TodoLineView) => boolean): number[] {
  const out: number[] = [];
  for (const s of sections(lines)) {
    const items = keep ? s.items.filter((i) => keep(lines[i])) : s.items;
    if (keep && !items.length) continue;
    if (s.headingIndex !== null) out.push(s.headingIndex);
    out.push(...items);
  }
  return out;
}

export type MoveTarget = { before: number } | { heading: string };

/** The `TodoMoveRequest` target for `Alt+↑/↓` (Decision 6), or null at the edge of the file. */
export function moveTarget(lines: TodoLineView[], index: number, dir: "up" | "down"): MoveTarget | null {
  const secs = sections(lines);
  const si = secs.findIndex((s) => s.items.includes(index));
  if (si < 0) return null;
  const items = secs[si].items;
  const pos = items.indexOf(index);
  if (dir === "down") {
    if (pos + 1 < items.length) return { before: items[pos + 1] + 1 };
    const next = secs[si + 1];
    if (!next) return null;
    if (next.items.length) return { before: next.items[0] };
    return next.heading !== null ? { heading: next.heading } : null;
  }
  if (pos > 0) return { before: items[pos - 1] };
  for (let j = si - 1; j >= 0; j--) {
    const h = secs[j].heading;
    if (h !== null) return { heading: h };
  }
  return null;
}

/** What identifies a line across a refetch: an issue by its address, anything else by kind and text near its old index. */
export type LineRef = { address: string } | { kind: string; text: string; index: number };

export function lineRef(l: TodoLineView): LineRef {
  if (l.kind === "issue" && l.address) return { address: l.address };
  return { kind: l.kind, text: l.text, index: l.index };
}

export function findLine(lines: TodoLineView[], ref: LineRef): number | null {
  if ("address" in ref) {
    const i = lines.findIndex((l) => l.kind === "issue" && l.address === ref.address);
    return i < 0 ? null : i;
  }
  let best: number | null = null;
  for (let i = 0; i < lines.length; i++) {
    const l = lines[i];
    if (l.kind !== ref.kind || l.text !== ref.text) continue;
    if (best === null || Math.abs(i - ref.index) < Math.abs(best - ref.index)) best = i;
  }
  return best;
}

/** A key per line that survives lines being added or removed elsewhere in the file: an issue line
 * by its address, any other line by its kind and text (with a count among identical lines). A line
 * whose text changes gets a new key. */
export function rowKeys(lines: TodoLineView[]): string[] {
  const seen = new Map<string, number>();
  return lines.map((l) => {
    if (l.kind === "issue" && l.address) return `a:${l.address}`;
    const base = `${l.kind}:${l.text}`;
    const n = seen.get(base) ?? 0;
    seen.set(base, n + 1);
    return `${base}#${n}`;
  });
}

/** Where a line seen earlier is now, only when that is certain: the same kind and text at its old
 * index, else the one line in the file with that kind and text. Null when it changed, went away or
 * can't be told from an identical line, so a write never lands on another line. */
export function relocate(lines: TodoLineView[], seen: Pick<TodoLineView, "index" | "kind" | "text">): number | null {
  const same = (l: TodoLineView | undefined) => !!l && l.kind === seen.kind && l.text === seen.text;
  if (same(lines[seen.index])) return seen.index;
  let found: number | null = null;
  for (let i = 0; i < lines.length; i++) {
    if (!same(lines[i])) continue;
    if (found !== null) return null;
    found = i;
  }
  return found;
}

/** The column a mark sets in this workspace: the first of `marks[mark]` the workspace has (as iss does). */
export function columnForMark(ws: WorkspaceView, marks: Record<string, string[]>, mark: string): string | null {
  const key = !(mark in marks) && mark === "X" ? "x" : mark;
  const names = new Set(ws.columns.map((c) => c.name));
  return (marks[key] ?? []).find((c) => names.has(c)) ?? null;
}

/** The mark shown for a column of this workspace (`" "` when unknown, as iss does). */
export function markOfColumn(ws: WorkspaceView, column: string): string {
  return ws.columns.find((c) => c.name === column)?.mark ?? " ";
}

export function priorityText(p: number | null | undefined): string {
  return p ? "!".repeat(Math.min(Math.max(p, 0), 3)) : "";
}

/** The line indices a selection names (issue lines by address, other lines by `"line:" + LineRef`),
 * issue and task lines only, in file order; ids whose line is gone are left out. */
export function selectedLines(lines: TodoLineView[], ids: ReadonlySet<string>): number[] {
  const at = new Set<number>();
  for (const id of ids) {
    let ref: LineRef;
    if (id.startsWith("line:")) {
      try {
        ref = JSON.parse(id.slice(5)) as LineRef;
      } catch {
        continue;
      }
      if (!ref || typeof ref !== "object") continue;
    } else ref = { address: id };
    const i = findLine(lines, ref);
    if (i !== null) at.add(i);
  }
  return [...at].sort((a, b) => a - b).filter((i) => isItem(lines[i]));
}

/** The lines a selection names, for a move to `heading`: the issue and task lines in file order,
 * leaving out those already under it and ids whose line is gone. */
export function linesToMove(lines: TodoLineView[], ids: ReadonlySet<string>, heading: string): LineRef[] {
  return selectedLines(lines, ids)
    .filter((i) => lines[i].heading !== heading)
    .map((i) => lineRef(lines[i]));
}

/** Where on a row a drag is: its upper or lower half (item rows), or onto a heading. */
export type DropWhere = "top" | "bottom" | "into";

/** Where dropped lines go: right before or after a line (found again after each move), or the end
 * of a section (by heading; null: the lines before the first heading). */
export type DropAnchor = { before: LineRef } | { after: LineRef } | { end: string | null };

/** The heading of the section line `i` (a heading or an item) is in; null before the first heading. */
export function sectionHeadingOf(lines: TodoLineView[], i: number): string | null {
  for (let j = Math.min(i, lines.length - 1); j >= 0; j--) if (lines[j].kind === "heading") return lines[j].heading;
  return null;
}

/** The anchor of a drop on row `target`: its upper half → before it, its lower half → after it, a
 * heading (or `"end"`: the empty space below a section's last row) → the end of its section. */
export function dropAnchor(lines: TodoLineView[], target: number, where: DropWhere | "end"): DropAnchor | null {
  const l = lines[target];
  if (!l) return null;
  if (where === "end" || l.kind === "heading") return { end: sectionHeadingOf(lines, target) };
  if (!isItem(l)) return null;
  return where === "top" ? { before: lineRef(l) } : where === "bottom" ? { after: lineRef(l) } : null;
}

const sameRef = (a: LineRef, b: LineRef) => JSON.stringify(a) === JSON.stringify(b);

/** The moves of a drop, in order: the first line to the anchor, each next one right after the one
 * before it (so the lines land together, in the order given). Nothing when the anchor is one of
 * the moved lines. */
export function dropPlan(moving: LineRef[], anchor: DropAnchor): { line: LineRef; anchor: DropAnchor }[] {
  const at = "before" in anchor ? anchor.before : "after" in anchor ? anchor.after : null;
  if (at && moving.some((m) => sameRef(m, at))) return [];
  return moving.map((line, k) => ({ line, anchor: k === 0 ? anchor : { after: moving[k - 1] } }));
}

/** The `TodoMoveRequest` target putting line `line` at `anchor`, or null when it is there already
 * or the anchor's line is gone. */
export function dropTarget(lines: TodoLineView[], line: number, anchor: DropAnchor): MoveTarget | null {
  const before = (b: number): MoveTarget | null => (b === line || b === line + 1 ? null : { before: b });
  if ("before" in anchor) {
    const b = findLine(lines, anchor.before);
    return b === null ? null : before(b);
  }
  if ("after" in anchor) {
    const a = findLine(lines, anchor.after);
    return a === null || a === line ? null : before(a + 1);
  }
  const sec = sections(lines).find((s) => s.heading === anchor.end);
  if (!sec) return null;
  const last = sec.items.at(-1);
  if (last === line) return null;
  if (anchor.end !== null) return { heading: anchor.end };
  return last === undefined ? null : before(last + 1);
}

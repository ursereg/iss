// Pure cache patches: the issue list is updated from events and write responses, never guessed.
import type { IssueList, IssueSummary } from "../api/types";

const SUMMARY_KEYS = [
  "address", "assignees", "bubble", "checklist", "closed", "column", "comment_count", "comment_waiting", "conflict",
  "due", "estimate", "estimate_text", "iid", "key", "local", "mark", "new_issue", "on_todo", "path",
  "priority", "project", "recent", "remote", "repo", "revision", "short_ref", "tags", "title",
  "todo_heading", "unknown_tags", "unpushed", "updated", "url", "workspace",
] as const satisfies readonly (keyof IssueSummary)[];

// Fails to compile if IssueSummary gains a field SUMMARY_KEYS doesn't list.
type Missing = Exclude<keyof IssueSummary, (typeof SUMMARY_KEYS)[number]>;
const _complete: [Missing] extends [never] ? true : never = true;
void _complete;

/** Only the IssueSummary fields of `s` (an IssueFull carries description, comments, ...). */
export function toSummary(s: IssueSummary): IssueSummary {
  const out: Record<string, unknown> = {};
  for (const k of SUMMARY_KEYS) out[k] = s[k];
  return out as IssueSummary;
}

/** Removed (by address) dropped; changed replace in place by address, new ones appended;
 * problems kept. */
export function patchIssues(
  list: IssueList,
  changed: IssueSummary[],
  removed: { key: string; address: string }[],
): IssueList {
  const gone = new Set(removed.map((r) => r.address));
  const byAddr = new Map(changed.map((s) => [s.address, s]));
  const issues: IssueSummary[] = [];
  for (const s of list.issues) {
    if (gone.has(s.address)) continue;
    const c = byAddr.get(s.address);
    if (c) {
      issues.push(c);
      byAddr.delete(s.address);
    } else issues.push(s);
  }
  for (const s of byAddr.values()) if (!gone.has(s.address)) issues.push(s);
  return { ...list, issues };
}

/** Replace (by address) or append one issue, keeping only its summary fields. */
export function upsertIssue(list: IssueList, s: IssueSummary): IssueList {
  return patchIssues(list, [toSummary(s)], []);
}

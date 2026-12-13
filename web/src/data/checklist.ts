// Ticking a checklist item (Decision 5): an ordinary description edit that rewrites one line, sent
// with the revision of the IssueFull the panel was read from, so the Log, Ctrl+Z, sync and the 409
// path are the existing ones.
import type { QueryClient } from "@tanstack/query-core";
import type { IssueFull } from "../api/types";
import { toggleItem } from "../lib/checklist";
import { editIssue } from "./mutations";
import { qk } from "./queryClient";

export type TickResult = "ok" | "stale" | "error";

/**
 * Flips the item on `line` of `issue.description`. When that line is no longer an item the issue is
 * reloaded and nothing is sent; a 409 is "stale" too (`editIssue` has put the current issue in the
 * caches and shown the server's notice).
 */
export async function tickItem(qc: QueryClient, issue: IssueFull, line: number): Promise<TickResult> {
  const text = toggleItem(issue.description, line);
  if (text === null) {
    void qc.invalidateQueries({ queryKey: qk.issue(issue.address), exact: true });
    return "stale";
  }
  const r = await editIssue(qc, {
    address: issue.address,
    revision: issue.revision,
    changes: { description: text },
    add_tags: [],
    remove_tags: [],
  });
  if (r.ok) return "ok";
  return r.error.status === 409 ? "stale" : "error";
}

/** Height of an unfolded panel: one row per item, at least one (loading / no checklist line). */
export function panelHeight(itemCount: number, row: number): number {
  return Math.max(1, itemCount) * row;
}

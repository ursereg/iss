// Pure parts of the editor's description pane and not-pushed strip (stage 4 Task 16): the
// remembered description mode (Decision 24) and the strip's rows (Decision 8).
import type { IssueFull } from "../../api/types";
import { collapse, diffStats, lineDiff, type Shown } from "../../lib/diff";
import { notPushedRows } from "../../lib/editorDraft";
import { fmtValue } from "../../lib/log";

export type DescMode = "source" | "preview" | "side";
export const DESC_MODES: readonly DescMode[] = ["source", "preview", "side"];
export const DESC_MODE_KEY = "iss.editor.descMode.v1";

/** The stored mode; anything else (nothing stored, an old value) is side by side. */
export function parseDescMode(raw: string | null): DescMode {
  return DESC_MODES.includes(raw as DescMode) ? (raw as DescMode) : "side";
}

export type StripRow =
  | { kind: "new" }
  | { kind: "field"; field: string; old: string; now: string }
  | { kind: "description"; added: number; removed: number; lines: Shown[] };

/** The strip's rows: one line for an issue not in GitLab yet, else one per field not pushed. */
export function stripRows(issue: IssueFull): StripRow[] {
  if (issue.new_issue) return [{ kind: "new" }];
  return notPushedRows(issue).map((r): StripRow => {
    if (r.field === "description") {
      const lines = lineDiff(String(r.old ?? ""), String(r.now ?? ""));
      return { kind: "description", ...diffStats(lines), lines: collapse(lines) };
    }
    return { kind: "field", field: r.field, old: fmtValue(r.field, r.old), now: fmtValue(r.field, r.now) };
  });
}

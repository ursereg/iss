// Where a local issue can move (spec 2, Call 1): every other local repo, in config order, grouped
// by workspace/project; the hint says when the column will change (target workspace lacks it).
import type { ConfigView, IssueSummary } from "../api/types";

export interface MoveChoice {
  key: string;
  label: string;
  group: string;
  hint: string;
}

export function moveChoices(config: ConfigView, from: IssueSummary): MoveChoice[] {
  const out: MoveChoice[] = [];
  for (const ws of config.workspaces) {
    const keeps = ws.columns.some((c) => c.name === from.column);
    const hint = keeps ? "" : `column: ${from.column} → ${ws.default_column}`;
    for (const p of ws.projects)
      for (const r of p.repos)
        if (r.local && r.key !== from.repo) out.push({ key: r.key, label: r.name, group: `${ws.name}/${p.name}`, hint });
  }
  return out;
}

/** A row offers "Move to repo…" only for a local issue with somewhere to go. */
export function canMove(config: ConfigView, s: IssueSummary): boolean {
  return s.local && moveChoices(config, s).length > 0;
}

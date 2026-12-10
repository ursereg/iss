// Pure helpers of Dock: Labels (LabelsPanel.tsx), kept apart so they can be unit tested.
import type { ConfigView, LabelsView, ReportDict } from "../api/types";
import { reportOf } from "../lib/log";

/** Remotes that are GitLab servers (local remotes have free tags, design 1.1). */
export function gitlabRemotes(config: ConfigView | undefined): string[] {
  return (config?.remotes ?? []).filter((r) => !r.local).map((r) => r.name);
}

/** Report entries the repo rows don't already show: problems (`✗ …`) and anything not about a listed repo. */
export function extraReport(view: LabelsView): ReportDict[] {
  const repos = new Set(view.repos.map((r) => r.repo));
  return reportOf(view.report).filter((e) => !repos.has(e.where) || e.msg.startsWith("✗"));
}

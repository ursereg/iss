// New issue dialog (design 2.5, stage 4 Decision 18): which repo it starts on. Repo keys are
// `RepoView.key` (`workspace/project/name`), which `POST /api/issue/new` takes as `where`.
import type { ConfigView, IssueSummary, RepoView } from "../api/types";
import { inScope, type View } from "./views";

/** The repo of the last issue created, remembered for TODO and all-issues views. */
export const LAST_REPO_KEY = "iss.newIssue.repo.v1";

export interface RepoGroup {
  label: string;
  repos: RepoView[];
}

/** The config's repos grouped by `workspace / project`, in config order. */
export function repoGroups(config: ConfigView): RepoGroup[] {
  return config.workspaces.flatMap((w) =>
    w.projects.filter((p) => p.repos.length > 0).map((p) => ({ label: `${w.name} / ${p.name}`, repos: p.repos })),
  );
}

function reposWhere(config: ConfigView, ws?: string, project?: string): string[] {
  return config.workspaces
    .filter((w) => ws === undefined || w.name === ws)
    .flatMap((w) => w.projects.filter((p) => project === undefined || p.name === project))
    .flatMap((p) => p.repos.map((r) => r.key));
}

/**
 * The repo the dialog starts on. `cursorIssue` is the issue of an issue view, else the issue under
 * the focused tab's cursor. That issue's repo wins when the view's scope contains it; then a repo
 * scope; a project or workspace scope takes `last` if it lies inside, else its first repo; TODO,
 * all issues and anything else take `last` if it still exists, else the config's first repo.
 */
export function defaultRepo(
  ctx: { view: View | null; cursorIssue: IssueSummary | undefined; last: string | null },
  config: ConfigView,
): string | null {
  const all = reposWhere(config);
  const known = (k: string | null | undefined): k is string => !!k && all.includes(k);
  const { view, cursorIssue, last } = ctx;
  const scope = view?.kind === "project" ? view.scope : null;

  if (cursorIssue && known(cursorIssue.repo) && (!scope || inScope(cursorIssue, scope))) return cursorIssue.repo;

  let pool = all;
  if (scope?.kind === "repo") {
    if (known(scope.key)) return scope.key;
  } else if (scope?.kind === "project") {
    pool = reposWhere(config, scope.ws, scope.project);
  } else if (scope?.kind === "workspace") {
    pool = reposWhere(config, scope.ws);
  }
  if (pool.length === 0) pool = all;
  if (last && pool.includes(last)) return last;
  return pool[0] ?? null;
}

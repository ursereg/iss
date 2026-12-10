// Pure helpers of the editor's comments, read-only facts and Delete (stage 4 Task 17).
import type { Comment, IssueFull, IssueSummary, RepoView, TodoLineView } from "../../api/types";

/** Comments oldest first (the file's order breaks ties). */
export function sortComments(cs: readonly Comment[]): Comment[] {
  return cs
    .map((c, i) => ({ c, i }))
    .sort((a, b) => (a.c.created < b.c.created ? -1 : a.c.created > b.c.created ? 1 : a.i - b.i))
    .map((x) => x.c);
}

/** A comment's time as ISO: the file stores `YYYY-MM-DD HH:MM` in UTC without a zone. */
export function commentIso(created: string): string {
  const m = /^(\d{4}-\d\d-\d\d)[ T](\d\d:\d\d(?::\d\d)?)$/.exec(created.trim());
  return m ? `${m[1]}T${m[2]}Z` : created;
}

/** Delete is offered only for issues GitLab doesn't have: local repos and new ones not yet pushed. */
export function canDelete(issue: Pick<IssueFull, "local" | "new_issue">): boolean {
  return issue.local || issue.new_issue;
}

/** How many TODO lines link to the address (deleting the issue removes them). */
export function todoLinesOf(lines: readonly TodoLineView[] | undefined, address: string): number {
  return (lines ?? []).filter((l) => l.address === address).length;
}

export function deletePrompt(shortRef: string, todoLines: number): string {
  return `Delete ${shortRef}? Removes the file and its ${todoLines} TODO line(s). Ctrl+Z undoes.`;
}

/** The tag field's completion and flagging, as `iss` decides unknown tags (`lists.warn_unknown_tags`,
 *  the index's `unknown_tags`): with the repo's labels known from the last sync (not a local repo),
 *  a tag is unknown unless it is one of them, and completion offers them. Tags other issues use
 *  don't make a tag known. Without labels (a local repo, or never synced) nothing is flagged and
 *  completion offers the tags the repo's issues use. */
export function tagChoices(
  repo: Pick<RepoView, "key" | "local" | "labels"> | undefined,
  issues: Iterable<Pick<IssueSummary, "repo" | "tags">>,
): { known: string[]; flag: boolean } {
  if (repo && !repo.local && repo.labels != null) return { known: [...new Set(repo.labels)], flag: true };
  const used = new Set<string>();
  if (repo) for (const s of issues) if (s.repo === repo.key) for (const t of s.tags) used.add(t);
  return { known: [...used], flag: false };
}

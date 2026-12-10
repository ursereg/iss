// Pure helpers of the editor's comments, read-only facts and Delete (stage 4 Task 17).
import type { Comment, IssueFull, TodoLineView } from "../../api/types";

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

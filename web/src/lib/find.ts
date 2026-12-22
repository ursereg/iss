// The find box's reading of what is typed (shell/SearchBox.tsx). Pure.

/** Something `/api/resolve` may know: one word with `#` or `/` in it (a short ref, an address, a
 * file path, a GitLab URL). Anything else is text to search for. */
export function looksLikeRef(q: string): boolean {
  return /^\S+$/.test(q) && /[#/]/.test(q);
}

/** Issues whose short ref is or starts with `q` (`api#1` → api#1, api#10 …), the exact one first. */
export function refMatches<T extends { short_ref: string }>(q: string, issues: readonly T[], limit: number): T[] {
  if (!q.includes("#")) return [];
  const t = q.toLowerCase();
  const found = issues.filter((s) => s.short_ref.toLowerCase().startsWith(t));
  const exact = (s: T) => s.short_ref.toLowerCase() === t;
  return [...found.filter(exact), ...found.filter((s) => !exact(s))].slice(0, limit);
}

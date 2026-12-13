// Assignees on rows and in the filter (assignees spec): "me" is, per issue, the `username:` of the
// issue's remote. A remote without one has no "me"; a local issue has no assignees and no "me".
import type { ConfigView, IssueSummary } from "../api/types";

/** Remote name → the user's username there (lower case); remotes without one are absent. */
export type Usernames = ReadonlyMap<string, string>;

const built = new WeakMap<object, Usernames>();
const NONE: Usernames = new Map();

export function usernamesOf(config: Pick<ConfigView, "remotes"> | undefined): Usernames {
  if (!config) return NONE;
  let m = built.get(config);
  if (!m) {
    const out = new Map<string, string>();
    for (const r of config.remotes) if (!r.local && r.username) out.set(r.name, r.username.toLowerCase());
    m = out;
    built.set(config, m);
  }
  return m;
}

type Who = Pick<IssueSummary, "remote" | "local">;

/** The user's username for this issue, or null (no username on its remote, or a local issue). */
export function meOf(s: Who, names: Usernames): string | null {
  return s.local ? null : (names.get(s.remote) ?? null);
}

/** The issue is assigned to the user. */
export function isMine(s: Who & Pick<IssueSummary, "assignees">, names: Usernames): boolean {
  const me = meOf(s, names);
  return me !== null && s.assignees.some((a) => a.toLowerCase() === me);
}

/** The assignees as shown: `me` in place of the user's own username, the user first. */
export function assigneeNames(s: Who & Pick<IssueSummary, "assignees">, names: Usernames): string[] {
  const me = meOf(s, names);
  const mine = me !== null && s.assignees.some((a) => a.toLowerCase() === me);
  const others = s.assignees.filter((a) => a.toLowerCase() !== me);
  return mine ? ["me", ...others] : others;
}

/** The row tooltip's line, or undefined when nobody is assigned. */
export function assigneeTip(s: Who & Pick<IssueSummary, "assignees">, names: Usernames): string | undefined {
  if (s.assignees.length === 0) return undefined;
  const me = meOf(s, names);
  return `assigned: ${s.assignees.map((a) => (a.toLowerCase() === me ? `${a} (me)` : a)).join(", ")}`;
}

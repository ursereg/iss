// Views, scopes and their URLs (design 2.4 "every view has a URL", 2.5 Project view scopes).
import type { ColumnView, ConfigView, IssueSummary, WorkspaceView } from "../api/types";

export type Scope =
  | { kind: "all" }
  | { kind: "workspace"; ws: string }
  | { kind: "project"; ws: string; project: string }
  | { kind: "repo"; key: string };

export type View =
  | { kind: "todo" }
  | { kind: "project"; scope: Scope; mode: "board" | "list"; closed: "recent" | "all" }
  | { kind: "issue"; address: string };

export function scopeToString(s: Scope): string {
  switch (s.kind) {
    case "all":
      return "all";
    case "workspace":
      return `ws:${s.ws}`;
    case "project":
      return `project:${s.ws}/${s.project}`;
    case "repo":
      return `repo:${s.key}`;
  }
}

export function scopeFromString(t: string): Scope | null {
  if (t === "all") return { kind: "all" };
  const colon = t.indexOf(":");
  if (colon < 0) return null;
  const kind = t.slice(0, colon);
  const rest = t.slice(colon + 1);
  if (!rest) return null;
  if (kind === "ws") return { kind: "workspace", ws: rest };
  if (kind === "repo") return { kind: "repo", key: rest };
  if (kind === "project") {
    const slash = rest.indexOf("/");
    if (slash <= 0 || slash === rest.length - 1) return null;
    return { kind: "project", ws: rest.slice(0, slash), project: rest.slice(slash + 1) };
  }
  return null;
}

export function viewKey(v: View): string {
  switch (v.kind) {
    case "todo":
      return "todo";
    case "project":
      return `project:${scopeToString(v.scope)}:${v.mode}:${v.closed}`;
    case "issue":
      return `issue:${v.address}`;
  }
}

export interface ViewLocation {
  to: "/todo" | "/project" | "/issue";
  search: Record<string, string>;
}

export function viewToLocation(v: View): ViewLocation {
  switch (v.kind) {
    case "todo":
      return { to: "/todo", search: {} };
    case "project": {
      const search: Record<string, string> = { scope: scopeToString(v.scope), mode: v.mode };
      if (v.closed !== "recent") search.closed = v.closed;
      return { to: "/project", search };
    }
    case "issue":
      return { to: "/issue", search: { address: v.address } };
  }
}

export function viewFromLocation(path: string, search: Record<string, unknown>): View | null {
  const str = (k: string): string | null => {
    const x = search[k];
    return typeof x === "string" && x !== "" ? x : null;
  };
  const p = path.replace(/\/+$/, "") || "/";
  if (p === "/todo") return { kind: "todo" };
  if (p === "/issue") {
    const address = str("address");
    return address ? { kind: "issue", address } : null;
  }
  if (p === "/project") {
    const raw = str("scope");
    const scope = raw ? scopeFromString(raw) : null;
    if (!scope) return null;
    const mode = str("mode") === "list" ? "list" : "board";
    const closed = str("closed") === "all" ? "all" : "recent";
    return { kind: "project", scope, mode, closed };
  }
  return null;
}

export function inScope(s: IssueSummary, scope: Scope): boolean {
  switch (scope.kind) {
    case "all":
      return true;
    case "workspace":
      return s.workspace === scope.ws;
    case "project":
      return s.workspace === scope.ws && s.project === scope.project;
    case "repo":
      return s.repo === scope.key;
  }
}

/** The workspaces a scope spans, in config order; empty when the scope names nothing in the config. */
export function scopeWorkspaces(scope: Scope, config: ConfigView): WorkspaceView[] {
  const all = config.workspaces;
  switch (scope.kind) {
    case "all":
      return all;
    case "workspace":
      return all.filter((w) => w.name === scope.ws);
    case "project":
      return all.filter((w) => w.name === scope.ws && w.projects.some((p) => p.name === scope.project));
    case "repo":
      return all.filter((w) => w.projects.some((p) => p.repos.some((r) => r.key === scope.key)));
  }
}

export function scopeExists(scope: Scope, config: ConfigView): boolean {
  return scope.kind === "all" || scopeWorkspaces(scope, config).length > 0;
}

/** Board columns of a scope, or null when it has none in common (design 2.5: List mode only). */
export function boardColumns(scope: Scope, config: ConfigView): ColumnView[] | null {
  const ws = scopeWorkspaces(scope, config);
  if (ws.length === 0) return null;
  const first = ws[0].columns;
  const names = first.map((c) => c.name).join("\n");
  for (const w of ws.slice(1)) {
    if (w.columns.map((c) => c.name).join("\n") !== names) return null;
  }
  return first;
}

function repoName(key: string, config: ConfigView): string | null {
  for (const w of config.workspaces)
    for (const p of w.projects)
      for (const r of p.repos) if (r.key === key) return r.name;
  return null;
}

export function viewTitle(v: View, config: ConfigView, issues: Map<string, IssueSummary>): string {
  switch (v.kind) {
    case "todo":
      return "TODO";
    case "issue":
      return issues.get(v.address)?.short_ref ?? v.address;
    case "project": {
      const s = v.scope;
      const name =
        s.kind === "all"
          ? "all"
          : s.kind === "workspace"
            ? s.ws
            : s.kind === "project"
              ? s.project
              : (repoName(s.key, config) ?? s.key);
      return `${name} ${v.mode}`;
    }
  }
}

const REMOTE_COLOURS = ["var(--accent)", "var(--ok)", "var(--remote-3)", "var(--remote-4)"];

/** Colour of a remote's short refs (Decision 9). A remote missing from the config takes the first colour. */
export function remoteColorVar(remote: string, config: ConfigView): string {
  let n = 0;
  for (const r of config.remotes) {
    if (r.name === remote) return r.local ? "var(--warn)" : REMOTE_COLOURS[n % REMOTE_COLOURS.length];
    if (!r.local) n++;
  }
  return REMOTE_COLOURS[0];
}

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
  | { kind: "issue"; address: string }
  | { kind: "config" };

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
    case "config":
      return "config";
  }
}

export interface ViewLocation {
  to: "/todo" | "/project" | "/issue" | "/config";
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
    case "config":
      return { to: "/config", search: {} };
  }
}

export function viewFromLocation(path: string, search: Record<string, unknown>): View | null {
  const str = (k: string): string | null => {
    const x = search[k];
    return typeof x === "string" && x !== "" ? x : null;
  };
  const p = path.replace(/\/+$/, "") || "/";
  if (p === "/todo") return { kind: "todo" };
  if (p === "/config") return { kind: "config" };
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

/** The workspace switch's choice (design 2.4): the setting if the config has it, else the first. */
export function selectedWorkspace(config: ConfigView | undefined, setting: string | null | undefined): string | null {
  const all = config?.workspaces ?? [];
  return all.some((w) => w.name === setting) ? (setting as string) : (all[0]?.name ?? null);
}

/** The workspace the switch shows pressed: the focused project view's own (none when it spans all),
 * and in any other view the default for new views. */
export function pressedWorkspace(
  config: ConfigView | undefined,
  setting: string | null | undefined,
  view: View | null,
): string | null {
  if (view?.kind !== "project" || !config) return selectedWorkspace(config, setting);
  if (view.scope.kind === "all") return null;
  return scopeWorkspaces(view.scope, config)[0]?.name ?? null;
}

/** A project view showing workspace `ws` instead of its scope; null for a view without a scope. */
export function rescope(view: View, ws: string): View | null {
  return view.kind === "project" ? { ...view, scope: { kind: "workspace", ws } } : null;
}

/** Whether the column's mark is drawn dashed: the first of several columns that share one mark
 * (`backlog` and `todo` are both `[ ]` in the files). Display only. */
export function dashedColumn(columns: ColumnView[], name: string): boolean {
  const i = columns.findIndex((c) => c.name === name);
  if (i < 0) return false;
  const same = columns.filter((c) => c.mark === columns[i].mark);
  return same.length > 1 && same[0].name === name;
}

/** `dashedColumn` for a column of a workspace, by the workspace's name. */
export function dashedIn(config: ConfigView, workspace: string, column: string): boolean {
  return dashedColumn(config.workspaces.find((w) => w.name === workspace)?.columns ?? [], column);
}

/** Column picker entries: the column's name (as board and list show it), its mark as the hint. */
export function columnChoices(columns: ColumnView[]): { key: string; label: string; hint: string }[] {
  return columns.map((c) => ({ key: c.name, label: c.name, hint: `[${c.mark}]` }));
}

export interface MarkChoice {
  mark: string;
  label: string;
  /** The column it stands for: several columns can share a mark. Absent for plain tasks. */
  column?: string;
  dashed?: boolean;
}

/** A column as a mark menu entry. */
export function markChoice(columns: ColumnView[], c: ColumnView): MarkChoice {
  return { mark: c.mark, label: c.name, column: c.name, ...(dashedColumn(columns, c.name) ? { dashed: true } : {}) };
}

/** Mark menu entries of a workspace: each column's mark, labelled by the column's name. */
export function workspaceMarks(config: ConfigView, workspace: string | undefined): MarkChoice[] {
  const ws = config.workspaces.find((w) => w.name === workspace);
  return (ws?.columns ?? []).map((c, _, all) => markChoice(all, c));
}

/** Mark menu entries of a plain task: every mark, labelled by the columns it stands for. */
export function taskMarks(config: ConfigView): MarkChoice[] {
  return Object.entries(config.marks).map(([mark, cols]) => ({ mark, label: cols.join(", ") || `[${mark}]` }));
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
    case "config":
      return "config files";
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

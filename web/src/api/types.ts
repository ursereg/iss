// Aliases of the server's API models (generated from /openapi.json by `npm run gen:api`).
import type { components } from "./schema";

type S = components["schemas"];

export type IssueSummary = S["IssueSummary"];
export type IssueFull = S["IssueFull"];
export type IssueList = S["IssueList"];
export type Comment = S["Comment"];
export type TodoView = S["TodoView"];
export type TodoLineView = S["TodoLineView"];
export type ConfigView = S["ConfigView"];
export type WorkspaceView = S["WorkspaceView"];
export type ProjectConf = S["ProjectView"];
export type RepoView = S["RepoView"];
export type ColumnView = S["ColumnView"];
export type RemoteView = S["RemoteView"];
export type StateView = S["StateView"];
export type SyncStateView = S["SyncStateView"];
export type RemoteStateView = S["RemoteStateView"];
export type PendingView = S["PendingView"];
export type ReportEntry = S["ReportEntry"];
export type OpResponse = S["OpResponse"];
export type IssueResponse = S["IssueResponse"];
export type TodoResponse = S["TodoResponse"];
export type ResolveResponse = S["ResolveResponse"];
export type ErrorBody = S["ErrorBody"];

export type EditRequest = S["EditRequest"];
export type TodoAddRequest = S["TodoAddRequest"];
export type TodoMoveRequest = S["TodoMoveRequest"];
export type TodoLineRequest = S["TodoLineRequest"];
export type TodoHeadingRequest = S["TodoHeadingRequest"];
export type TodoRenameRequest = S["TodoRenameRequest"];
export type TodoTaskRequest = S["TodoTaskRequest"];
export type TodoEditTaskRequest = S["TodoEditTaskRequest"];
export type TodoToIssueRequest = S["TodoToIssueRequest"];
export type SyncStartRequest = S["SyncStartRequest"];

// Server-sent events (src/iss/server/events.py, published from context.py and jobs.py).
export type EventType = "hello" | "issues" | "lists" | "config" | "log" | "sync" | "remotes" | "renamed";

export interface IssuesEvent {
  changed: IssueSummary[];
  removed: { key: string; address: string }[];
}
export interface ListsEvent {
  todo_revision: string;
  pending: number;
}
export interface ConfigEvent {
  error: string | null;
}
export interface RemotesEvent {
  remotes: RemoteStateView[];
}
export interface RenamedEvent {
  renamed: Record<string, string>;
}
export type SyncEvent = SyncStateView;

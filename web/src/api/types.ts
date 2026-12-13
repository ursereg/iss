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
export type LabelColorView = S["LabelColorView"];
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

// stage 4
export type NewRequest = S["NewRequest"];
export type AddressRequest = S["AddressRequest"];
export type MoveRequest = S["MoveRequest"];
export type BulkRequest = S["BulkRequest"];
export type ChangeSetModel = S["ChangeSetModel"];
export type BulkResponse = S["BulkResponse"];
export type PartResultView = S["PartResultView"];
export type LogPage = S["LogPage"];
export type LogEntryView = S["LogEntryView"];
export type UndoRequest = S["UndoRequest"];
export type ConflictView = S["ConflictView"];
export type ConflictFieldView = S["ConflictFieldView"];
export type ResolveRequest = S["ResolveRequest"];
export type SearchResponse = S["SearchResponse"];
export type SearchHit = S["SearchHit"];
export type LabelsView = S["LabelsView"];
export type RepoLabelsView = S["RepoLabelsView"];
export type CreateGroupRequest = S["CreateGroupRequest"];
export type ConfigFile = S["ConfigFile"];
export type SyncOutcomeView = S["SyncOutcomeView"];
export type SyncProgressView = S["SyncProgressView"];

// The API types these as `dict`; shapes from iss.oplog (Target, Entry.as_dict) and textpatch.
export type LogFilter = "all" | "unpushed" | "sync" | "issue";
export interface Hunk {
  start: number;
  old: string[];
  new: string[];
}
export type FieldChange = { old: unknown; new: unknown } | { diff: Hunk[]; old_hash: string; new_hash: string };
/** One entry of `LogEntryView.targets` (iss.oplog.Target). */
export interface LogTarget {
  address: string;
  key: string;
  repo: string;
  fields: Record<string, FieldChange>;
  content?: string | null;
  revision?: string | null;
  comment_filed?: boolean;
  // a `move` entry: the new place (address/key/repo are the old one)
  to_address?: string | null;
  to_key?: string | null;
  to_repo?: string | null;
}
/** One entry of `LogEntryView.report` (Entry.as_dict). */
export interface ReportDict {
  where: string;
  msg: string;
  kind: string;
  address: string | null;
}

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

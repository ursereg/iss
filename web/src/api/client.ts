// fetch wrapper and one function per endpoint the app uses. Every request sends `X-Iss: 1`;
// addresses go in query strings and JSON bodies, never in paths.
import type {
  AddressRequest,
  BulkRequest,
  BulkResponse,
  ConfigFile,
  ConfigView,
  ConflictView,
  CreateGroupRequest,
  LabelsView,
  LogFilter,
  LogPage,
  MoveRequest,
  NewRequest,
  ResolveRequest,
  SearchResponse,
  UndoRequest,
  EditRequest,
  ErrorBody,
  IssueFull,
  IssueList,
  IssueResponse,
  OpResponse,
  PendingView,
  ResolveResponse,
  StateView,
  SyncStartRequest,
  SyncStateView,
  TodoAddRequest,
  TodoEditTaskRequest,
  TodoHeadingRequest,
  TodoLineRequest,
  TodoMoveRequest,
  TodoRenameRequest,
  TodoResponse,
  TodoTaskRequest,
  TodoToIssueRequest,
  TodoView,
} from "./types";

export type ApiErrorBody = ErrorBody | { error: string } | null;

export class ApiError extends Error {
  status: number;
  body: ApiErrorBody;

  constructor(status: number, body: ApiErrorBody, message?: string) {
    super(message ?? body?.error ?? `HTTP ${status}`);
    this.name = "ApiError";
    this.status = status;
    this.body = body;
  }
}

/** A `string[]` value is sent as the same key repeated. */
type Query = Record<string, string | number | string[] | undefined>;

function url(path: string, query?: Query): string {
  if (!query) return path;
  const params = new URLSearchParams();
  for (const [k, v] of Object.entries(query)) {
    if (v === undefined) continue;
    if (Array.isArray(v)) for (const x of v) params.append(k, x);
    else params.append(k, String(v));
  }
  const qs = params.toString();
  return qs ? `${path}?${qs}` : path;
}

async function request<T>(path: string, init: RequestInit): Promise<T> {
  let res: Response;
  try {
    res = await fetch(path, init);
  } catch {
    throw new ApiError(0, null, "server not reachable");
  }
  const text = await res.text().catch(() => "");
  let data: unknown = null;
  if (text) {
    try {
      data = JSON.parse(text);
    } catch {
      data = null;
    }
  }
  if (!res.ok) {
    const body =
      data && typeof data === "object" && typeof (data as { error?: unknown }).error === "string"
        ? (data as ApiErrorBody)
        : null;
    throw new ApiError(res.status, body);
  }
  return data as T;
}

export async function getJson<T>(path: string, query?: Query): Promise<T> {
  return request<T>(url(path, query), {
    method: "GET",
    headers: { "X-Iss": "1", Accept: "application/json" },
  });
}

export async function postJson<T>(path: string, body?: unknown): Promise<T> {
  return request<T>(path, {
    method: "POST",
    headers: { "X-Iss": "1", Accept: "application/json", "Content-Type": "application/json" },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
}

// reads
export const getState = () => getJson<StateView>("/api/state");
export const getConfig = () => getJson<ConfigView>("/api/config");
export const getIssues = () => getJson<IssueList>("/api/issues");
export const getIssue = (address: string) => getJson<IssueFull>("/api/issue", { address });
export const getTodo = () => getJson<TodoView>("/api/todo");
export const getPending = () => getJson<PendingView>("/api/pending");
export const resolve = (q: string) => getJson<ResolveResponse>("/api/resolve", { q });
export const getLog = (q: { filter: LogFilter; address?: string; before?: string; limit?: number }) =>
  getJson<LogPage>("/api/log", { filter: q.filter, address: q.address, before: q.before, limit: q.limit });
export const getConflicts = () => getJson<ConflictView[]>("/api/conflicts");
export const search = (q: string, limit = 500) => getJson<SearchResponse>("/api/search", { q, limit });
export const getConfigFiles = () => getJson<ConfigFile[]>("/api/config/files");

// issue writes
export const editIssue = (req: EditRequest) => postJson<IssueResponse>("/api/issue/edit", req);
export const applyListEdits = () => postJson<OpResponse>("/api/apply-list-edits");
export const newIssue = (req: NewRequest) => postJson<IssueResponse>("/api/issue/new", req);
export const deleteIssue = (req: AddressRequest) => postJson<OpResponse>("/api/issue/delete", req);
export const moveIssue = (req: MoveRequest) => postJson<IssueResponse>("/api/issue/move", req);
export const bulkEdit = (req: BulkRequest) => postJson<BulkResponse>("/api/issues/bulk", req);
export const resolveConflict = (req: ResolveRequest) => postJson<IssueResponse>("/api/issue/resolve", req);

// log
export const undo = (req: UndoRequest) => postJson<OpResponse>("/api/undo", req);

// TODO writes (each carries the TODO revision the user saw)
export const todoAdd = (req: TodoAddRequest) => postJson<TodoResponse>("/api/todo/add", req);
export const todoMove = (req: TodoMoveRequest) => postJson<TodoResponse>("/api/todo/move", req);
export const todoRemove = (req: TodoLineRequest) => postJson<TodoResponse>("/api/todo/remove", req);
export const todoAddHeading = (req: TodoHeadingRequest) => postJson<TodoResponse>("/api/todo/add-heading", req);
export const todoRenameHeading = (req: TodoRenameRequest) => postJson<TodoResponse>("/api/todo/rename-heading", req);
export const todoRemoveHeading = (req: TodoHeadingRequest) => postJson<TodoResponse>("/api/todo/remove-heading", req);
export const todoAddTask = (req: TodoTaskRequest) => postJson<TodoResponse>("/api/todo/add-task", req);
export const todoEditTask = (req: TodoEditTaskRequest) => postJson<TodoResponse>("/api/todo/edit-task", req);
export const todoTaskToIssue = (req: TodoToIssueRequest) => postJson<TodoResponse>("/api/todo/task-to-issue", req);

// remotes
export const startSync = (req: SyncStartRequest) => postJson<SyncStateView>("/api/sync", req);
export const getLabels = (q: { workspace?: string[]; remote?: string[] }) =>
  getJson<LabelsView>("/api/labels", { workspace: q.workspace, remote: q.remote });
export const labelsCreateGroup = (req: CreateGroupRequest) =>
  postJson<LabelsView>("/api/labels/create-group", req);

// Writes: one POST each, the cache set from the response. No optimistic updates and no retries:
// a 409 refetches and tells the user (Decision 16). API errors never throw; they come back as
// `{ok: false}` with a status-line notice already shown.
import type { QueryClient } from "@tanstack/query-core";
import * as api from "../api/client";
import { ApiError } from "../api/client";
import type {
  EditRequest,
  IssueList,
  IssueResponse,
  OpResponse,
  StateView,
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
} from "../api/types";
import { upsertIssue } from "./cache";
import { notify } from "./notices";
import { qk } from "./queryClient";

export type Result<T> = { ok: true; value: T } | { ok: false; error: ApiError };

type RenameHook = (map: Record<string, string>) => void;
let renameHook: RenameHook | null = null;

/** Called with every non-empty `renamed` map a write answers with (Task 9 updates the layout). */
export function onRenamed(fn: RenameHook | null): void {
  renameHook = fn;
}

function asApiError(e: unknown): ApiError {
  if (e instanceof ApiError) return e;
  return new ApiError(0, null, e instanceof Error ? e.message : String(e));
}

async function run<T>(
  call: () => Promise<T>,
  onOk: (v: T) => void,
  onErr: (e: ApiError) => void,
): Promise<Result<T>> {
  let value: T;
  try {
    value = await call();
  } catch (e) {
    const error = asApiError(e);
    onErr(error);
    return { ok: false, error };
  }
  onOk(value);
  const renamed = (value as { renamed?: Record<string, string> } | null)?.renamed;
  if (renamed && Object.keys(renamed).length > 0) renameHook?.(renamed);
  return { ok: true, value };
}

function genericError(e: ApiError): void {
  notify(e.message, "error");
}

// --- TODO writes -------------------------------------------------------------------------------

function todoWrite<R>(call: (req: R) => Promise<TodoResponse>) {
  return (qc: QueryClient, req: R): Promise<Result<TodoResponse>> =>
    run(
      () => call(req),
      (res) => qc.setQueryData(qk.todo, res.todo),
      (e) => {
        if (e.status === 409) {
          void qc.invalidateQueries({ queryKey: qk.todo });
          notify("TODO.md changed; reloaded. " + e.message, "error");
        } else genericError(e);
      },
    );
}

export const todoAdd = todoWrite<TodoAddRequest>(api.todoAdd);
export const todoMove = todoWrite<TodoMoveRequest>(api.todoMove);
export const todoRemove = todoWrite<TodoLineRequest>(api.todoRemove);
export const todoAddHeading = todoWrite<TodoHeadingRequest>(api.todoAddHeading);
export const todoRenameHeading = todoWrite<TodoRenameRequest>(api.todoRenameHeading);
export const todoRemoveHeading = todoWrite<TodoHeadingRequest>(api.todoRemoveHeading);
export const todoAddTask = todoWrite<TodoTaskRequest>(api.todoAddTask);
export const todoEditTask = todoWrite<TodoEditTaskRequest>(api.todoEditTask);
export const todoTaskToIssue = todoWrite<TodoToIssueRequest>(api.todoTaskToIssue);

// --- issue writes ------------------------------------------------------------------------------

export function editIssue(qc: QueryClient, req: EditRequest): Promise<Result<IssueResponse>> {
  return run(
    () => api.editIssue(req),
    (res) => {
      const old = Object.keys(res.renamed ?? {});
      if (old.length > 0)
        qc.setQueryData<IssueList>(qk.issues, (l) =>
          l ? { ...l, issues: l.issues.filter((s) => !old.includes(s.address)) } : l,
        );
      if (res.issue) {
        const issue = res.issue;
        qc.setQueryData<IssueList>(qk.issues, (l) => (l ? upsertIssue(l, issue) : l));
        qc.setQueryData(qk.issue(res.address), issue);
      } else {
        void qc.invalidateQueries({ queryKey: qk.issues });
        void qc.invalidateQueries({ queryKey: qk.issue(res.address), exact: true });
      }
    },
    (e) => {
      const current = e.status === 409 && e.body && "issue" in e.body ? e.body.issue : null;
      if (current) {
        qc.setQueryData<IssueList>(qk.issues, (l) => (l ? upsertIssue(l, current) : l));
        qc.setQueryData(qk.issue(current.address), current);
      } else if (e.status === 409) {
        void qc.invalidateQueries({ queryKey: qk.issues });
        void qc.invalidateQueries({ queryKey: qk.issue(req.address), exact: true });
      }
      notify(e.message, "error");
    },
  );
}

export function applyListEdits(qc: QueryClient): Promise<Result<OpResponse>> {
  return run(
    () => api.applyListEdits(),
    // The resulting `issues` and `lists` events patch the cache; pending is cheap to reread.
    () => void qc.invalidateQueries({ queryKey: qk.pending }),
    genericError,
  );
}

// --- remotes -----------------------------------------------------------------------------------

export function startSync(qc: QueryClient, opts: { push: boolean }): Promise<Result<SyncStateView>> {
  return run(
    () => api.startSync({ push: opts.push, dry_run: false, all_closed: false }),
    // Progress arrives as `sync` events; the response is the first state.
    (sync) => qc.setQueryData<StateView>(qk.state, (s) => (s ? { ...s, sync } : s)),
    genericError,
  );
}

// Writes: one POST each, the cache set from the response. No optimistic updates and no retries:
// a 409 refetches and tells the user (Decision 16). API errors never throw; they come back as
// `{ok: false}` with a status-line notice already shown.
import type { QueryClient } from "@tanstack/query-core";
import * as api from "../api/client";
import { ApiError } from "../api/client";
import type {
  BulkRequest,
  BulkResponse,
  EditRequest,
  LabelsView,
  MoveRequest,
  NewRequest,
  ResolveRequest,
  SyncStartRequest,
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
  // The rename goes first: readers of an old address follow it before the caches change under them.
  const renamed = (value as { renamed?: Record<string, string> } | null)?.renamed;
  if (renamed && Object.keys(renamed).length > 0) renameHook?.(renamed);
  onOk(value);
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

/** Sets the list and the full issue from an issue response (renamed addresses dropped first). */
function setIssueCaches(qc: QueryClient, res: IssueResponse): void {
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
}

export function editIssue(qc: QueryClient, req: EditRequest): Promise<Result<IssueResponse>> {
  return run(
    () => api.editIssue(req),
    (res) => setIssueCaches(qc, res),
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

export function newIssue(qc: QueryClient, req: NewRequest): Promise<Result<IssueResponse>> {
  return run(() => api.newIssue(req), (res) => setIssueCaches(qc, res), genericError);
}

/** Move a local issue to another local repo: the old address leaves the list (via `renamed`, which
 * also reaches the rename hook so tabs follow), the moved issue comes in; TODO lines were rewritten. */
export function moveIssue(qc: QueryClient, req: MoveRequest): Promise<Result<IssueResponse>> {
  return run(
    () => api.moveIssue(req),
    (res) => {
      setIssueCaches(qc, res);
      void qc.invalidateQueries({ queryKey: qk.todo });
    },
    genericError,
  );
}

export function deleteIssue(qc: QueryClient, address: string): Promise<Result<OpResponse>> {
  return run(
    () => api.deleteIssue({ address }),
    () => {
      qc.setQueryData<IssueList>(qk.issues, (l) =>
        l ? { ...l, issues: l.issues.filter((s) => s.address !== address) } : l,
      );
      qc.removeQueries({ queryKey: qk.issue(address), exact: true });
      void qc.invalidateQueries({ queryKey: qk.todo });
    },
    genericError,
  );
}

/** Summaries arrive as `issues` events; TODO lines may have changed. A 409 (stale TODO or issue
 * revision) wrote nothing: both are refetched and the user decides again. */
export function bulkEdit(qc: QueryClient, req: BulkRequest): Promise<Result<BulkResponse>> {
  return run(
    () => api.bulkEdit(req),
    () => void qc.invalidateQueries({ queryKey: qk.todo }),
    (e) => {
      if (e.status === 409) {
        void qc.invalidateQueries({ queryKey: qk.todo });
        void qc.invalidateQueries({ queryKey: qk.issues });
        notify("Nothing changed: " + e.message, "error");
      } else genericError(e);
    },
  );
}

export function resolveConflict(qc: QueryClient, req: ResolveRequest): Promise<Result<IssueResponse>> {
  return run(
    () => api.resolveConflict(req),
    (res) => {
      setIssueCaches(qc, res);
      void qc.invalidateQueries({ queryKey: qk.conflicts });
    },
    (e) => {
      if (e.status === 409) void qc.invalidateQueries({ queryKey: qk.conflicts });
      notify(e.message, "error");
    },
  );
}

// --- log ---------------------------------------------------------------------------------------

/** Entries this client has undone, by id. The server writes the files before the undo's log
 *  entry, so a log read right after an undo may not show it yet; Ctrl+Z skips these. */
export const undoneHere = new Set<string>();

export function undoEntry(qc: QueryClient, entryId: string): Promise<Result<OpResponse>> {
  return run(
    () => api.undo({ entry_id: entryId }),
    (res) => {
      undoneHere.add(entryId);
      const msgs = res.report.map((r) => r.msg).filter((m) => m !== "");
      notify(msgs.length > 0 ? "Undone: " + msgs.join("; ") : "Undone");
      void qc.invalidateQueries({ queryKey: ["log"] });
      void qc.invalidateQueries({ queryKey: qk.todo });
    },
    (e) => {
      if (e.status === 409) notify("Can't undo: " + e.message, "error");
      else genericError(e);
    },
  );
}

/** Says what a one-key close or removal did, with an Undo button for that very operation. */
export function notifyUndoable(qc: QueryClient, text: string, entryId: string | null | undefined): void {
  notify(text, "info", entryId ? { label: "Undo", run: () => void undoEntry(qc, entryId) } : undefined);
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

export function startSync(qc: QueryClient, req: SyncStartRequest): Promise<Result<SyncStateView>> {
  const before = qc.getQueryData<StateView>(qk.state)?.sync;
  return run(
    () => api.startSync(req),
    // Progress arrives as `sync` events; the response is the first state. Events that came before it
    // are newer: a quick sync is over by then and must not show as running again.
    (sync) => qc.setQueryData<StateView>(qk.state, (s) => (s && s.sync === before ? { ...s, sync } : s)),
    genericError,
  );
}

/** Calls GitLab; the answer is the fresh labels report. */
export function createGroupLabels(remote: string): Promise<Result<LabelsView>> {
  return run(() => api.labelsCreateGroup({ remote }), () => undefined, genericError);
}

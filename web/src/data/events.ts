// The server-sent event stream patches the query cache (design 2.2). The server has no replay:
// on every `hello` (first connect and each reconnect) everything is refetched.
import type { QueryClient } from "@tanstack/query-core";
import { createSignal, type Accessor } from "solid-js";
import type {
  EventType,
  IssueList,
  IssuesEvent,
  ListsEvent,
  RemotesEvent,
  RenamedEvent,
  StateView,
  SyncEvent,
  TodoView,
} from "../api/types";
import { patchIssues } from "./cache";
import { qk } from "./queryClient";

export interface EventHooks {
  renamed(map: Record<string, string>): void;
}

export const EVENT_TYPES: readonly EventType[] = [
  "hello", "issues", "lists", "config", "log", "sync", "remotes", "renamed",
];

/** Addresses a rename took away, per client: an `issues` event that reports one as removed must not
 * refetch it (it answers 404) - the rename already moved its readers to the new address. */
const renamedAway = new WeakMap<QueryClient, Set<string>>();

/** Records a `renamed` map (from the event stream or a write's answer) before its `issues` event. */
export function noteRenamed(qc: QueryClient, map: Record<string, string>): void {
  let gone = renamedAway.get(qc);
  if (!gone) renamedAway.set(qc, (gone = new Set()));
  for (const old of Object.keys(map)) gone.add(old);
  for (const now of Object.values(map)) gone.delete(now); // a move back makes the address live again
}

function patchState(qc: QueryClient, patch: Partial<StateView>): void {
  qc.setQueryData<StateView>(qk.state, (s) => (s ? { ...s, ...patch } : s));
}

export function applyEvent(qc: QueryClient, type: EventType, data: unknown, hooks: EventHooks): void {
  switch (type) {
    case "hello":
      void qc.invalidateQueries();
      return;
    case "issues": {
      const ev = data as IssuesEvent;
      qc.setQueryData<IssueList>(qk.issues, (l) => (l ? patchIssues(l, ev.changed, ev.removed) : l));
      const gone = renamedAway.get(qc);
      const removed = new Set(ev.removed.map((x) => x.address));
      for (const a of new Set([...ev.changed.map((x) => x.address), ...removed])) {
        if (removed.has(a) && gone?.delete(a)) continue;
        void qc.invalidateQueries({ queryKey: qk.issue(a), exact: true });
      }
      void qc.invalidateQueries({ queryKey: qk.conflicts });
      void qc.invalidateQueries({ queryKey: ["search"] });
      return;
    }
    case "lists": {
      const ev = data as ListsEvent;
      patchState(qc, { todo_revision: ev.todo_revision, pending: ev.pending });
      const todo = qc.getQueryData<TodoView>(qk.todo);
      if (todo && todo.revision !== ev.todo_revision) void qc.invalidateQueries({ queryKey: qk.todo });
      void qc.invalidateQueries({ queryKey: qk.pending });
      return;
    }
    case "config":
      for (const key of [qk.config, qk.state, qk.issues, qk.todo, qk.configFiles])
        void qc.invalidateQueries({ queryKey: key });
      return;
    case "sync":
      patchState(qc, { sync: data as SyncEvent });
      return;
    case "remotes":
      patchState(qc, { remotes: (data as RemotesEvent).remotes });
      return;
    case "log":
      void qc.invalidateQueries({ queryKey: ["log"] });
      return;
    case "renamed":
      noteRenamed(qc, (data as RenamedEvent).renamed);
      hooks.renamed((data as RenamedEvent).renamed);
      return;
  }
}

export type StreamStatus = "live" | "reconnecting";

export function connectEvents(
  qc: QueryClient,
  hooks: EventHooks,
): { close(): void; status: Accessor<StreamStatus> } {
  const [status, setStatus] = createSignal<StreamStatus>("reconnecting");
  const es = new EventSource("/api/events");
  es.onopen = () => setStatus("live");
  // The browser reconnects by itself; the next `hello` refetches everything.
  es.onerror = () => setStatus("reconnecting");
  for (const type of EVENT_TYPES) {
    es.addEventListener(type, (e) => {
      if (type === "hello") setStatus("live");
      let data: unknown;
      try {
        data = JSON.parse((e as MessageEvent<string>).data);
      } catch {
        return;
      }
      applyEvent(qc, type, data, hooks);
    });
  }
  return { close: () => es.close(), status };
}

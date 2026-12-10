// Solid hooks over the query cache, one per read.
import {
  QueryObserver,
  useQueryClient,
  type QueryClient,
  type QueryKey,
  type QueryObserverOptions,
  type QueryObserverResult,
} from "@tanstack/solid-query";
import { createComputed, createMemo, on, onCleanup } from "solid-js";
import { createStore } from "solid-js/store";
import * as api from "../api/client";
import type { IssueSummary, LogFilter } from "../api/types";
import { qk } from "./queryClient";

export { qk };

type Options<T> = QueryObserverOptions<T, Error, T, T, QueryKey>;

/**
 * solid-query's `useQuery` without Suspense. Its `.data` is a resource read: in a component that
 * has just mounted, or right after the key changed to one not yet cached, the read suspends, and
 * the nearest <Suspense> is the router's root one, so the whole app was taken out of the page and
 * put back (scroll reset, a click in progress lost) each time the Preview moved to another
 * issue. Here the result is a plain store, updated by a query-core observer: `.data` is just
 * undefined until it is fetched. Top-level fields are tracked one by one (the store merges).
 */
export function createQuery<T>(options: () => Options<T>, client?: QueryClient): QueryObserverResult<T, Error> {
  const qc = client ?? useQueryClient();
  const defaulted = (o: Options<T>) => {
    const d = qc.defaultQueryOptions(o);
    d._optimisticResults = "optimistic";
    return d;
  };
  const first = defaulted(options());
  const observer = new QueryObserver<T, Error, T, T, QueryKey>(qc, first);
  const [result, setResult] = createStore<QueryObserverResult<T, Error>>(observer.getOptimisticResult(first));
  createComputed(
    on(
      options,
      (o) => {
        const d = defaulted(o);
        observer.setOptions(d);
        setResult(observer.getOptimisticResult(d));
      },
      { defer: true },
    ),
  );
  onCleanup(observer.subscribe((r) => setResult(r)));
  return result;
}

export const useConfig = () => createQuery(() => ({ queryKey: qk.config, queryFn: api.getConfig }));
export const useServerState = () => createQuery(() => ({ queryKey: qk.state, queryFn: api.getState }));
export const useIssues = () => createQuery(() => ({ queryKey: qk.issues, queryFn: api.getIssues }));
export const useTodo = () => createQuery(() => ({ queryKey: qk.todo, queryFn: api.getTodo }));
export const usePending = () => createQuery(() => ({ queryKey: qk.pending, queryFn: api.getPending }));

export function useIssue(address: () => string | null) {
  return createQuery(() => {
    const a = address();
    return {
      queryKey: qk.issue(a ?? ""),
      queryFn: () => api.getIssue(a as string),
      enabled: a !== null,
    };
  });
}

/** The first log page (100 entries); "This issue" waits for an address. */
export function useLog(filter: () => LogFilter, address: () => string | null) {
  return createQuery(() => {
    const f = filter();
    const a = address();
    return {
      queryKey: qk.log(f, a),
      queryFn: () => api.getLog({ filter: f, address: a ?? undefined, limit: 100 }),
      enabled: f !== "issue" || a !== null,
    };
  });
}

export const useConflicts = () => createQuery(() => ({ queryKey: qk.conflicts, queryFn: api.getConflicts }));
export const useConfigFiles = () => createQuery(() => ({ queryKey: qk.configFiles, queryFn: api.getConfigFiles }));

export function useSearch(q: () => string) {
  return createQuery(() => {
    const text = q();
    return { queryKey: qk.search(text), queryFn: () => api.search(text), enabled: text.trim() !== "" };
  });
}

/** Summaries by address, recomputed only when the issue list changes. */
export function useIssueMap(): () => Map<string, IssueSummary> {
  const issues = useIssues();
  return createMemo(() => new Map((issues.data?.issues ?? []).map((s) => [s.address, s])));
}

// Solid hooks over the query cache, one per stage 3 read.
import { useQuery } from "@tanstack/solid-query";
import { createMemo } from "solid-js";
import * as api from "../api/client";
import type { IssueSummary } from "../api/types";
import { qk } from "./queryClient";

export { qk };

export const useConfig = () => useQuery(() => ({ queryKey: qk.config, queryFn: api.getConfig }));
export const useServerState = () => useQuery(() => ({ queryKey: qk.state, queryFn: api.getState }));
export const useIssues = () => useQuery(() => ({ queryKey: qk.issues, queryFn: api.getIssues }));
export const useTodo = () => useQuery(() => ({ queryKey: qk.todo, queryFn: api.getTodo }));
export const usePending = () => useQuery(() => ({ queryKey: qk.pending, queryFn: api.getPending }));

export function useIssue(address: () => string | null) {
  return useQuery(() => {
    const a = address();
    return {
      queryKey: qk.issue(a ?? ""),
      queryFn: () => api.getIssue(a as string),
      enabled: a !== null,
    };
  });
}

/** Summaries by address, recomputed only when the issue list changes. */
export function useIssueMap(): () => Map<string, IssueSummary> {
  const issues = useIssues();
  return createMemo(() => new Map((issues.data?.issues ?? []).map((s) => [s.address, s])));
}

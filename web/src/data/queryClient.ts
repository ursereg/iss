// The query cache. Data stays fresh through the event stream (events.ts), not refetch timers.
// Types come from query-core so this module (and everything that patches the cache) runs in Node.
import { QueryClient } from "@tanstack/query-core";

export function createIssQueryClient(): QueryClient {
  return new QueryClient({
    defaultOptions: {
      queries: { staleTime: Infinity, retry: 1, refetchOnWindowFocus: false },
    },
  });
}

// Query keys. Defined here (re-exported by queries.ts) so cache code needn't import Solid hooks.
export const qk = {
  config: ["config"],
  state: ["state"],
  issues: ["issues"],
  todo: ["todo"],
  pending: ["pending"],
  issue: (a: string) => ["issue", a] as const,
} as const;

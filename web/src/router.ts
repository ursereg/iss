// URLs (Decision 3): the URL shows the focused tab's view, and opening a URL opens or focuses
// that view as a tab. Routes render nothing; `/` keeps the remembered arrangement.
import { createRootRoute, createRoute, createRouter } from "@tanstack/solid-router";
import { createEffect, createRoot, on } from "solid-js";
import App from "./App";
import { focusedTab, openView } from "./lib/layout";
import { viewFromLocation, viewKey, viewToLocation } from "./lib/views";
import { layoutStore } from "./state/layoutStore";

const str = (x: unknown): string | undefined => (typeof x === "string" && x !== "" ? x : undefined);

const rootRoute = createRootRoute({ component: App });
const nothing = () => null;

const indexRoute = createRoute({ getParentRoute: () => rootRoute, path: "/", component: nothing });
const todoRoute = createRoute({ getParentRoute: () => rootRoute, path: "/todo", component: nothing });
const projectRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: "/project",
  component: nothing,
  validateSearch: (s: Record<string, unknown>): { scope?: string; mode?: string; closed?: string } => ({
    scope: str(s.scope),
    mode: str(s.mode),
    closed: str(s.closed),
  }),
});
const issueRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: "/issue",
  component: nothing,
  validateSearch: (s: Record<string, unknown>): { address?: string } => ({ address: str(s.address) }),
});

const configRoute = createRoute({ getParentRoute: () => rootRoute, path: "/config", component: nothing });

const routeTree = rootRoute.addChildren([indexRoute, todoRoute, projectRoute, issueRoute, configRoute]);

// Plain query strings: the default parser JSON-decodes values, which would turn an address or
// workspace name like "12" or "true" into a number or boolean.
function parseSearch(q: string): Record<string, string> {
  return Object.fromEntries(new URLSearchParams(q.startsWith("?") ? q.slice(1) : q));
}
function stringifySearch(search: Record<string, unknown>): string {
  const p = new URLSearchParams();
  for (const [k, v] of Object.entries(search)) if (typeof v === "string" && v !== "") p.set(k, v);
  const q = p.toString();
  return q ? `?${q}` : "";
}

export const router = createRouter({ routeTree, parseSearch, stringifySearch });

declare module "@tanstack/solid-router" {
  interface Register {
    router: typeof router;
  }
}

function locationView() {
  const loc = router.state.location;
  return viewFromLocation(loc.pathname, loc.search as Record<string, unknown>);
}

/** Two-way sync between the URL and the focused tab; returns the stop function. */
export function startUrlSync(): () => void {
  const openFromUrl = () => {
    const v = locationView();
    if (v) layoutStore.update((l) => openView(l, v));
  };
  const unsubscribe = router.subscribe("onResolved", openFromUrl);
  openFromUrl();

  const dispose = createRoot((dispose) => {
    const focusedKey = () => {
      const t = focusedTab(layoutStore.layout());
      return t ? viewKey(t.view) : null;
    };
    createEffect(
      on(focusedKey, (key) => {
        const t = focusedTab(layoutStore.layout());
        if (!t || key === null) return;
        const current = locationView();
        if (current && viewKey(current) === key) return;
        const loc = viewToLocation(t.view);
        void router.navigate({ to: loc.to, search: loc.search as never, replace: true });
      }),
    );
    return dispose;
  });

  return () => {
    unsubscribe();
    dispose();
  };
}

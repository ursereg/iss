// The options of Pull and Sync: set in Dock: Sync, used by the top bar's two buttons. Kept while
// the page lives, not stored: a forgotten dry run must not outlast the session.
import { createSignal } from "solid-js";
import type { SyncStartRequest } from "../api/types";

export type LabelMode = "" | "refuse" | "project" | "group";

export interface SyncOptions {
  /** "all", "ws:<name>" or "remote:<name>" (stage 4 Decision 15: one of the three). */
  scope: string;
  dryRun: boolean;
  allClosed: boolean;
  labels: LabelMode;
}

export const DEFAULT_SYNC_OPTIONS: SyncOptions = { scope: "all", dryRun: false, allClosed: false, labels: "" };

const [options, setOptions] = createSignal<SyncOptions>(DEFAULT_SYNC_OPTIONS);

export const syncOptions = options;
export const setSyncOptions = (patch: Partial<SyncOptions>): void => void setOptions((o) => ({ ...o, ...patch }));

const named = (prefix: string): string | null => {
  const s = options().scope;
  return s.startsWith(prefix) ? s.slice(prefix.length) : null;
};

export function syncRequest(push: boolean): SyncStartRequest {
  const o = options();
  const ws = named("ws:");
  const remote = named("remote:");
  return {
    push,
    dry_run: o.dryRun,
    all_closed: o.allClosed,
    new_labels: o.labels || null,
    workspaces: ws === null ? null : [ws],
    remotes: remote === null ? null : [remote],
  };
}

/** The options that differ from a plain full run, in words; "" for none. */
export function syncOptionsText(): string {
  const o = options();
  const only = named("ws:") ?? named("remote:");
  return [
    o.dryRun ? "dry run" : "",
    only === null ? "" : `${only} only`,
    o.allClosed ? "with closed" : "",
    o.labels ? `labels: ${o.labels}` : "",
  ]
    .filter((t) => t !== "")
    .join(", ");
}

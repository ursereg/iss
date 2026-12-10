// Dock: Sync (design 2.5): start a sync or pull (all, one workspace, one remote; dry run, with
// closed, label mode), its live progress, and the last report with links to the issues it names.
// Report text is rendered as text nodes.
import { useQueryClient } from "@tanstack/solid-query";
import { createMemo, createSignal, For, Show } from "solid-js";
import type { SyncStartRequest } from "../api/types";
import { startSync } from "../data/mutations";
import { useConfig, useServerState } from "../data/queries";
import { openView } from "../lib/layout";
import { reportOf, timeLabel } from "../lib/log";
import { layoutStore } from "../state/layoutStore";
import "./sync.css";

type LabelMode = "" | "refuse" | "project" | "group";

const openIssue = (address: string) => layoutStore.update((l) => openView(l, { kind: "issue", address }));

function IssueLink(props: { address: string; text?: string }) {
  return (
    <button class="sy-link" title={`Open ${props.address}`} onClick={() => openIssue(props.address)}>
      {props.text ?? props.address}
    </button>
  );
}

export function SyncPanel() {
  const qc = useQueryClient();
  const config = useConfig();
  const state = useServerState();

  // Scope: "all", "ws:<name>" or "remote:<name>" (stage 4 Decision 15: one of the three).
  const [scope, setScope] = createSignal("all");
  const [dryRun, setDryRun] = createSignal(false);
  const [allClosed, setAllClosed] = createSignal(false);
  const [labels, setLabels] = createSignal<LabelMode>("");

  const sync = () => state.data?.sync;
  const running = () => sync()?.running ?? false;
  const last = () => sync()?.last ?? null;

  const request = (push: boolean): SyncStartRequest => {
    const s = scope();
    return {
      push,
      dry_run: dryRun(),
      all_closed: allClosed(),
      new_labels: labels() || null,
      workspaces: s.startsWith("ws:") ? [s.slice(3)] : null,
      remotes: s.startsWith("remote:") ? [s.slice(7)] : null,
    };
  };
  const go = (push: boolean) => void startSync(qc, request(push));

  const groups = createMemo(() => {
    const l = last();
    const out = new Map<string, ReturnType<typeof reportOf>>();
    for (const e of reportOf(l?.report ?? [])) {
      const g = out.get(e.where) ?? [];
      g.push(e);
      out.set(e.where, g);
    }
    return [...out.entries()];
  });
  const renames = () => Object.entries(last()?.renames ?? {});
  const pct = () => {
    const p = sync()?.progress;
    return p && p.total > 0 ? Math.min(100, (100 * p.done) / p.total) : 0;
  };

  return (
    <div class="sync-panel">
      <div class="sy-form">
        <label>
          <span class="dim">scope</span>{" "}
          <select class="ctl" aria-label="Scope" value={scope()} onChange={(e) => setScope(e.currentTarget.value)}>
            <option value="all">all</option>
            <For each={config.data?.workspaces ?? []}>
              {(w) => <option value={`ws:${w.name}`}>workspace: {w.name}</option>}
            </For>
            <For each={config.data?.remotes ?? []}>
              {(r) => (
                <option value={`remote:${r.name}`}>
                  remote: {r.name}
                  {r.local ? " (local)" : ""}
                </option>
              )}
            </For>
          </select>
        </label>
        <label title="Show what would change, change nothing">
          <input type="checkbox" checked={dryRun()} onChange={(e) => setDryRun(e.currentTarget.checked)} /> Dry run
        </label>
        <label title="Also fetch closed issues outside the closed-days window">
          <input type="checkbox" checked={allClosed()} onChange={(e) => setAllClosed(e.currentTarget.checked)} /> With
          closed
        </label>
        <label title="What to do with tags that are not labels in GitLab yet">
          <span class="dim">labels</span>{" "}
          <select
            class="ctl"
            aria-label="Label mode"
            value={labels()}
            onChange={(e) => setLabels(e.currentTarget.value as LabelMode)}
          >
            <option value="">as configured</option>
            <option value="refuse">refuse</option>
            <option value="project">project</option>
            <option value="group">group</option>
          </select>
        </label>
        <button class="ctl" disabled={running()} title="Fetch from the remotes, push nothing" onClick={() => go(false)}>
          Pull
        </button>
        <button
          class="ctl"
          disabled={running()}
          title="Fetch from the remotes and push local edits"
          onClick={() => go(true)}
        >
          Sync
        </button>
      </div>

      <Show when={running()}>
        <div class="sy-progress" aria-label="Sync progress">
          <div class="sy-progress-text">
            <Show when={sync()?.progress} fallback={<span>starting</span>}>
              {(p) => (
                <>
                  <span>{p().phase}</span>
                  <Show when={p().remote}>
                    <span class="dim">{p().remote}</span>
                  </Show>
                  <Show when={p().repo}>
                    <span class="dim">{p().repo}</span>
                  </Show>
                  <span>
                    {p().done}/{p().total}
                  </span>
                </>
              )}
            </Show>
          </div>
          <div class="sy-bar">
            <div class="sy-bar-fill" style={{ width: `${pct()}%` }} />
          </div>
        </div>
      </Show>

      <Show when={last()} fallback={<div class="dim sy-none">No sync yet in this session</div>}>
        {(l) => (
          <div class="sy-report" aria-label="Last sync report">
            <div class="sy-head">
              <span class="dim">last</span>
              <span>
                {timeLabel(l().started, new Date())}–{timeLabel(l().finished, new Date())}
              </span>
              <Show when={l().params.dry_run === true}>
                <span class="sy-badge">dry run</span>
              </Show>
              <Show when={l().params.push === false}>
                <span class="dim">pull</span>
              </Show>
              <Show when={l().ok} fallback={<span class="sy-error">error</span>}>
                <span class="sy-ok">ok</span>
              </Show>
              <Show when={l().error}>
                <span class="sy-error sy-msg">{l().error}</span>
              </Show>
            </div>
            <Show when={groups().length > 0 || renames().length > 0} fallback={<div class="dim sy-empty">Nothing to do</div>}>
              <For each={groups()}>
                {([where, entries]) => (
                  <div class="sy-group">
                    <div class="sy-where">{where || "general"}</div>
                    <For each={entries}>
                      {(e) => (
                        <div
                          class="sy-entry"
                          classList={{
                            conflict: e.kind === "conflict",
                            warn: e.kind === "refused" || e.kind === "warning",
                          }}
                        >
                          <span class="sy-msg">{e.msg}</span>
                          <Show when={e.address}>{(a) => <IssueLink address={a()} />}</Show>
                        </div>
                      )}
                    </For>
                  </div>
                )}
              </For>
              <Show when={renames().length > 0}>
                <div class="sy-group">
                  <div class="sy-where">renamed</div>
                  <For each={renames()}>
                    {([from, to]) => (
                      <div class="sy-entry">
                        <span class="dim">{from}</span>
                        <span class="dim">→</span>
                        <IssueLink address={to} />
                      </div>
                    )}
                  </For>
                </div>
              </Show>
            </Show>
          </div>
        )}
      </Show>
    </div>
  );
}

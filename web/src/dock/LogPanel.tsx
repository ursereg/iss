// Dock: Log (design 2.5): the operation log, newest first, filtered all / not pushed / sync /
// this issue. A row expands to its field changes and report; Undo where the server allows it,
// Resolve on conflict lines. Paging (Decision 13): the first 100 come from `useLog`, `More` appends
// older pages; a `log` event refetches the first page and the extra pages are dropped.
// Everything is rendered as text nodes (log values are never HTML).
import { useQueryClient } from "@tanstack/solid-query";
import { For, Match, Show, Switch, createEffect, createMemo, createSignal, on } from "solid-js";
import * as api from "../api/client";
import type { LogEntryView, LogFilter, LogPage } from "../api/types";
import { undoEntry } from "../data/mutations";
import { notify } from "../data/notices";
import { useIssueMap, useLog } from "../data/queries";
import { collapse, hunkLines } from "../lib/diff";
import { focusedTab, openView } from "../lib/layout";
import { changeLines, entrySummary, reportOf, resolvableAddresses, targetsOf, timeLabel, undoneIds } from "../lib/log";
import { showConflict } from "../state/dockFocus";
import { layoutStore } from "../state/layoutStore";
import { cursor } from "../state/selectionStore";
import "./log.css";

const FILTERS: { id: LogFilter; name: string }[] = [
  { id: "all", name: "All" },
  { id: "unpushed", name: "Not pushed" },
  { id: "sync", name: "Sync" },
  { id: "issue", name: "This issue" },
];

const PAGE = 100;

/** The issue "This issue" means (Decision 14): the focused issue tab's, else its cursor's issue. */
function focusedIssue(): string | null {
  const tab = focusedTab(layoutStore.layout());
  if (!tab) return null;
  if (tab.view.kind === "issue") return tab.view.address;
  const c = cursor(tab.id);
  return c && !c.startsWith("line:") ? c : null;
}

export function LogPanel() {
  const qc = useQueryClient();
  const map = useIssueMap();
  const [filter, setFilter] = createSignal<LogFilter>("all");
  const issue = createMemo(focusedIssue);
  const address = () => (filter() === "issue" ? issue() : null);
  const log = useLog(filter, address);

  // Older pages loaded with `More`; dropped whenever the first page changes (refetch, filter).
  const [extra, setExtra] = createSignal<LogPage[]>([]);
  const [loadingMore, setLoadingMore] = createSignal(false);
  createEffect(on(() => log.data, () => setExtra([])));

  const entries = createMemo(() => [...(log.data?.entries ?? []), ...extra().flatMap((p) => p.entries)]);
  const nextBefore = () => {
    const pages = extra();
    return pages.length ? pages[pages.length - 1].next_before : (log.data?.next_before ?? null);
  };
  const byId = createMemo(() => new Map(entries().map((e) => [e.id, e])));
  const undone = createMemo(() => undoneIds(entries()));

  const more = async () => {
    const before = nextBefore();
    const first = log.data;
    if (!before || !first) return;
    setLoadingMore(true);
    try {
      const page = await api.getLog({ filter: filter(), address: address() ?? undefined, before, limit: PAGE });
      // The first page changed meanwhile: this page belongs to an older listing.
      if (log.data === first) setExtra((p) => [...p, page]);
    } catch (e) {
      notify(e instanceof Error ? e.message : String(e), "error");
    } finally {
      setLoadingMore(false);
    }
  };

  const refOf = (a: string) => map().get(a)?.short_ref ?? a.split("/").slice(-2).join("#");
  const inConflict = (a: string) => map().get(a)?.conflict === true;
  const [expanded, setExpanded] = createSignal<ReadonlySet<string>>(new Set());
  const toggle = (id: string) =>
    setExpanded((s) => {
      const n = new Set(s);
      if (!n.delete(id)) n.add(id);
      return n;
    });
  const [busy, setBusy] = createSignal<string | null>(null);
  const undo = async (id: string) => {
    setBusy(id);
    try {
      await undoEntry(qc, id);
    } finally {
      setBusy(null);
    }
  };
  const open = (a: string) => layoutStore.update((l) => openView(l, { kind: "issue", address: a }));

  const empty = () => (filter() === "unpushed" ? "No edits waiting to be pushed" : "Nothing logged yet");

  return (
    <div class="log-panel">
      <div class="log-head">
        <span class="seg" role="group" aria-label="Log filter">
          <For each={FILTERS}>
            {(f) => (
              <button
                class="ctl"
                aria-pressed={filter() === f.id}
                disabled={f.id === "issue" && issue() === null}
                title={
                  f.id === "issue"
                    ? issue() === null
                      ? "No issue in the focused tab"
                      : `Only ${refOf(issue() as string)}`
                    : f.name
                }
                onClick={() => setFilter(f.id)}
              >
                {f.name}
              </button>
            )}
          </For>
        </span>
      </div>
      <div class="log-body">
        <Switch>
          <Match when={filter() === "issue" && issue() === null}>
            <div class="view-empty dim">No issue in the focused tab</div>
          </Match>
          <Match when={log.isError}>
            <div class="view-empty dim">{log.error?.message ?? "The log could not be read"}</div>
          </Match>
          <Match when={!log.data}>
            <div class="view-empty dim">Loading…</div>
          </Match>
          <Match when={entries().length === 0}>
            <div class="view-empty dim">{empty()}</div>
          </Match>
          <Match when={true}>
            <For each={entries()}>
              {(e) => (
                <Entry
                  entry={e}
                  open={expanded().has(e.id)}
                  undone={undone().has(e.id)}
                  busy={busy() === e.id}
                  refOf={refOf}
                  find={(id) => byId().get(id)}
                  resolvable={resolvableAddresses(e, inConflict)}
                  onToggle={() => toggle(e.id)}
                  onUndo={() => void undo(e.id)}
                  onOpen={open}
                  known={(a) => map().has(a)}
                />
              )}
            </For>
            <Show when={nextBefore()}>
              <div class="log-more">
                <button class="ctl" disabled={loadingMore()} onClick={() => void more()}>
                  More
                </button>
              </div>
            </Show>
          </Match>
        </Switch>
      </div>
    </div>
  );
}

function Entry(props: {
  entry: LogEntryView;
  open: boolean;
  undone: boolean;
  busy: boolean;
  refOf: (a: string) => string;
  find: (id: string) => LogEntryView | undefined;
  resolvable: string[];
  onToggle(): void;
  onUndo(): void;
  onOpen(a: string): void;
  known(a: string): boolean;
}) {
  const e = () => props.entry;
  const addrs = () => (e().addresses.length ? e().addresses : [...new Set(targetsOf(e()).map((t) => t.address))]);
  const own = () => e().origin === "app" || e().origin === "cli";
  const stop = (f: () => void) => (ev: MouseEvent) => {
    ev.stopPropagation();
    f();
  };
  return (
    <div class="log-entry" classList={{ "is-undone": props.undone }} data-entry-id={e().id} data-kind={e().kind}>
      <div
        class="row log-row"
        role="button"
        tabindex="0"
        aria-expanded={props.open}
        onClick={() => props.onToggle()}
        onKeyDown={(ev) => {
          if (ev.target === ev.currentTarget && (ev.key === "Enter" || ev.key === " ")) {
            ev.preventDefault();
            ev.stopPropagation();
            props.onToggle();
          }
        }}
      >
        <span class="log-time dim" title={e().time}>
          {timeLabel(e().time, new Date())}
        </span>
        <span class="log-origin dim">{e().origin}</span>
        <span class="log-kind">{e().kind}</span>
        <span class="log-refs">
          <For each={addrs().slice(0, 3)}>
            {(a) =>
              props.known(a) ? (
                <button class="log-ref ref" title={`Open ${props.refOf(a)}`} onClick={stop(() => props.onOpen(a))}>
                  {props.refOf(a)}
                </button>
              ) : (
                <span class="log-ref dim">{props.refOf(a)}</span>
              )
            }
          </For>
          <Show when={addrs().length > 3}>
            <span class="dim">+{addrs().length - 3}</span>
          </Show>
        </span>
        <span class="log-summary">{entrySummary(e(), props.refOf, props.find)}</span>
        <span class="log-actions">
          <For each={props.resolvable}>
            {(a) => (
              <button class="ctl" title={`Resolve the conflict of ${props.refOf(a)}`} onClick={stop(() => showConflict(a))}>
                {props.resolvable.length > 1 ? `Resolve ${props.refOf(a)}` : "Resolve"}
              </button>
            )}
          </For>
          <Show
            when={!props.undone}
            fallback={
              <span class="log-undone dim" title="This operation was undone">
                undone
              </span>
            }
          >
            <Show when={e().undoable === true || (e().undoable === false && own())}>
              <button
                class="ctl log-undo"
                disabled={e().undoable !== true || props.busy}
                title={e().undoable === true ? "Undo this operation" : (e().undo_refusal ?? "Can't be undone")}
                onClick={stop(() => props.onUndo())}
              >
                Undo
              </button>
            </Show>
          </Show>
        </span>
      </div>
      <Show when={props.open}>
        <Details entry={e()} refOf={props.refOf} />
      </Show>
    </div>
  );
}

function Details(props: { entry: LogEntryView; refOf: (a: string) => string }) {
  const lines = createMemo(() => changeLines(props.entry));
  const report = createMemo(() => reportOf(props.entry.report));
  const many = () => new Set(lines().map((l) => l.address)).size > 1;
  return (
    <div class="log-details">
      <For each={lines()}>
        {(l) => (
          <>
            <div class="log-change">
              <Show when={many()}>
                <span class="ref">{props.refOf(l.address)}</span>
              </Show>
              <span class="log-field dim">{l.field}</span>
              {"added" in l ? (
                <span>
                  <span class="log-add">+{l.added}</span> <span class="log-del">−{l.removed}</span>
                </span>
              ) : (
                <span class="log-value">
                  {l.old} → {l.new}
                </span>
              )}
            </div>
            <Show when={"hunks" in l && l.hunks}>
              {(hunks) => (
                <pre class="log-diff">
                  <For each={collapse(hunkLines(hunks()))}>
                    {(d) =>
                      "skip" in d ? (
                        <div class="dim">… {d.skip} unchanged</div>
                      ) : (
                        <div class={`log-diff-${d.op}`}>
                          {d.op === "add" ? "+" : d.op === "del" ? "−" : " "}
                          {d.text}
                        </div>
                      )
                    }
                  </For>
                </pre>
              )}
            </Show>
          </>
        )}
      </For>
      <For each={report()}>
        {(r) => (
          <div class="log-report">
            <span class="dim">{r.kind || "note"}</span>
            <Show when={r.address ?? r.where}>{(w) => <span class="ref">{r.address ? props.refOf(w()) : w()}</span>}</Show>
            <span>{r.msg}</span>
          </div>
        )}
      </For>
      <Show when={lines().length === 0 && report().length === 0}>
        <div class="dim">No field changes recorded</div>
      </Show>
    </div>
  );
}

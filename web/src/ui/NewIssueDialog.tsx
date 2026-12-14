// New issue dialog (design 2.5, stage 4 Decision 18), key `n` from any view: a repo, the `iss new`
// line (`Title #tag !! [date] est:2h`) and an optional description. Enter in the line or Ctrl+Enter
// creates; Alt+Enter (`Create and open`) also opens the issue tab. A refusal stays in the dialog.
// Escape closes it; the text is kept until the next open, the repo is chosen afresh each time.
// "To TODO" (none by default, reset on each open) adds the new issue to the TODO under a heading,
// a new one included: client-side after the create (`/api/issues/new` takes no TODO heading), so
// the log gets the create, then the heading if new, then the TODO line.
import { Dialog } from "@kobalte/core/dialog";
import { useQueryClient } from "@tanstack/solid-query";
import { createEffect, createSignal, For, on, Show } from "solid-js";
import { addToTodo } from "../data/actions";
import { notify } from "../data/notices";
import { useConfig, useIssueMap, useTodo } from "../data/queries";
import { newIssue } from "../data/mutations";
import { focusedTab, openView } from "../lib/layout";
import { defaultRepo, LAST_REPO_KEY, repoGroups } from "../lib/newIssue";
import { headings } from "../lib/todo";
import { closeNewIssue, newIssueOpen } from "../state/dialogs";
import { layoutStore } from "../state/layoutStore";
import { cursor } from "../state/selectionStore";
import { HeadingPicker } from "./quick/HeadingPicker";
import "./dialog.css";

function lastRepo(): string | null {
  try {
    return window.localStorage.getItem(LAST_REPO_KEY);
  } catch {
    return null; // storage can be blocked
  }
}

function rememberRepo(key: string): void {
  try {
    window.localStorage.setItem(LAST_REPO_KEY, key);
  } catch {
    // storage can be blocked; the default just won't remember
  }
}

export function NewIssueDialog() {
  const qc = useQueryClient();
  const config = useConfig();
  const issues = useIssueMap();
  const todo = useTodo();
  const [repo, setRepo] = createSignal("");
  const [line, setLine] = createSignal("");
  const [body, setBody] = createSignal("");
  const [error, setError] = createSignal<string | null>(null);
  const [busy, setBusy] = createSignal(false);
  const [toTodo, setToTodo] = createSignal<string | null>(null);
  const [picking, setPicking] = createSignal(false);
  let lineEl: HTMLInputElement | undefined;
  // A signal, not a `let`: the picker below is created before the ref is set.
  const [contentEl, setContentEl] = createSignal<HTMLDivElement>();

  const groups = () => (config.data ? repoGroups(config.data) : []);

  const pickRepo = (): string => {
    const c = config.data;
    if (!c) return "";
    const tab = focusedTab(layoutStore.layout());
    const view = tab?.view ?? null;
    const at = view?.kind === "issue" ? view.address : tab ? cursor(tab.id) : null;
    const cursorIssue = at ? issues().get(at) : undefined;
    return defaultRepo({ view, cursorIssue, last: lastRepo() }, c) ?? "";
  };

  createEffect(
    on(newIssueOpen, (open) => {
      if (!open) return;
      setError(null);
      setToTodo(null);
      setPicking(false);
      setRepo(pickRepo());
    }),
  );
  // The config may arrive after `n` on a fresh page.
  createEffect(
    on(
      () => config.data,
      () => {
        if (newIssueOpen() && !repo()) setRepo(pickRepo());
      },
    ),
  );

  const create = async (andOpen: boolean) => {
    const where = repo();
    if (busy()) return;
    if (!where) {
      setError("no repo to create the issue in");
      return;
    }
    setBusy(true);
    setError(null);
    const r = await newIssue(qc, { where, line: line(), body: body() });
    setBusy(false);
    if (!r.ok) {
      setError(r.error.message);
      lineEl?.focus();
      return;
    }
    const res = r.value;
    notify(`created ${res.issue?.short_ref ?? res.address}`);
    for (const e of res.report) notify(e.msg, e.kind === "error" ? "error" : "info");
    rememberRepo(where);
    const heading = toTodo();
    const t = todo.data;
    if (heading !== null) {
      if (!t) notify("the TODO hasn't loaded yet; the issue was not added to it", "error");
      else await addToTodo(qc, res.address, heading, t); // a failure says why in a notice
    }
    setLine("");
    setBody("");
    closeNewIssue();
    if (andOpen) layoutStore.update((l) => openView(l, { kind: "issue", address: res.address }));
  };

  // Keys stay inside the dialog: the app's keys don't act behind it, and Escape closes it.
  const onKeyDown = (e: KeyboardEvent) => {
    e.stopPropagation();
    if (e.isComposing) return;
    if (e.key === "Escape") {
      e.preventDefault();
      closeNewIssue();
    } else if (e.key === "Enter" && e.altKey && !e.ctrlKey && !e.metaKey) {
      e.preventDefault();
      void create(true);
    } else if (e.key === "Enter" && (e.ctrlKey || e.metaKey) && !e.altKey) {
      e.preventDefault();
      void create(false);
    } else if (e.key === "Enter" && e.target === lineEl && !e.shiftKey && !e.altKey && !e.ctrlKey && !e.metaKey) {
      e.preventDefault();
      void create(false);
    }
  };

  return (
    <Dialog
      open={newIssueOpen()}
      onOpenChange={(open) => {
        if (!open) closeNewIssue();
      }}
    >
      <Dialog.Portal>
        <Dialog.Overlay class="dialog-overlay" />
        <div class="dialog-pos">
          <Dialog.Content
            ref={setContentEl}
            class="dialog new-issue"
            onKeyDown={onKeyDown}
            onOpenAutoFocus={(e) => {
              // Focus the line once the focus trap is listening (a microtask: the trap's listener
              // is attached after this event, in the same flush). Focused before that, the trap
              // has no element to return to, so a late focus elsewhere — e.g. the `+` menu
              // closing just before `n` refocusing its trigger — would leave the dialog unfocused.
              e.preventDefault();
              queueMicrotask(() => lineEl?.focus());
            }}
          >
            <div class="dialog-head">
              <Dialog.Title class="dialog-title">New issue</Dialog.Title>
              <Dialog.CloseButton class="ctl dialog-x" aria-label="Close" title="Close (Escape)">
                ×
              </Dialog.CloseButton>
            </div>
            <select
              class="ctl"
              aria-label="Repo"
              title="Repo"
              onChange={(e) => setRepo(e.currentTarget.value)}
            >
              <For each={groups()}>
                {(g) => (
                  <optgroup label={g.label}>
                    <For each={g.repos}>
                      {(r) => (
                        <option value={r.key} selected={r.key === repo()} title={r.key}>
                          {r.local ? `${r.name} · local` : r.name}
                        </option>
                      )}
                    </For>
                  </optgroup>
                )}
              </For>
            </select>
            <input
              ref={lineEl}
              class="ctl"
              type="text"
              aria-label="Issue line"
              placeholder="Title #tag !! [2026-12-20] est:2h"
              autocomplete="off"
              spellcheck={false}
              value={line()}
              onInput={(e) => setLine(e.currentTarget.value)}
            />
            <div class="new-todo">
              <span class="dim">To TODO</span>
              <span class="new-todo-anchor">
                <button
                  class="ctl"
                  aria-label="To TODO"
                  title="Add the new issue to the TODO under a heading"
                  onClick={() => setPicking(true)}
                >
                  {toTodo() ?? "none"} ▾
                </button>
                <HeadingPicker
                  headings={todo.data ? headings(todo.data.lines) : []}
                  current={toTodo() ?? undefined}
                  none="none"
                  class="dialog-pop"
                  mount={contentEl()}
                  open={picking()}
                  onPick={(h) => {
                    setPicking(false);
                    setToTodo(h);
                  }}
                  onNone={() => {
                    setPicking(false);
                    setToTodo(null);
                  }}
                  onClose={() => setPicking(false)}
                />
              </span>
            </div>
            <textarea
              class="mono"
              aria-label="Description"
              placeholder="Description (optional)"
              rows={6}
              value={body()}
              onInput={(e) => setBody(e.currentTarget.value)}
            />
            <Show when={error()}>
              {(msg) => (
                <div class="dialog-error" role="alert">
                  {msg()}
                </div>
              )}
            </Show>
            <div class="dialog-actions">
              <span class="dim">Enter or Ctrl+Enter creates</span>
              <button class="ctl" disabled={busy()} title="Create (Ctrl+Enter)" onClick={() => void create(false)}>
                Create
              </button>
              <button
                class="ctl"
                disabled={busy()}
                title="Create and open the issue (Alt+Enter)"
                onClick={() => void create(true)}
              >
                Create and open
              </button>
            </div>
          </Dialog.Content>
        </div>
      </Dialog.Portal>
    </Dialog>
  );
}

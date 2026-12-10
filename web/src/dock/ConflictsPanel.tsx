// Dock: Conflicts (design 2.5, stage 4 Decision 17): every issue with a `conflict:` key or merge
// markers, one block per issue and one row per field. Each field is settled with mine, GitLab's
// or an edited value (prefilled from mine): one `/api/issue/resolve` with the revision the list
// showed; the list is refetched after each, and until it arrives the response's revision is used
// for the issue's next field. Values are text nodes (`fmtValue`), descriptions a line diff.
import { useQueryClient } from "@tanstack/solid-query";
import { For, Match, Show, Switch, createEffect, createSignal, on } from "solid-js";
import type { ConflictFieldView, ConflictView } from "../api/types";
import { resolveConflict } from "../data/mutations";
import { notify } from "../data/notices";
import { useConflicts, useIssueMap } from "../data/queries";
import { canEdit, editText, editValue, isIssueField } from "../lib/conflict";
import { collapse, lineDiff } from "../lib/diff";
import { openView } from "../lib/layout";
import { fmtValue } from "../lib/log";
import { conflictFocus } from "../state/dockFocus";
import { layoutStore } from "../state/layoutStore";
import "./conflicts.css";

type Take = "mine" | "theirs" | "value";
const keyOf = (address: string, field: string) => `${address}\u0000${field}`;

export function ConflictsPanel() {
  const qc = useQueryClient();
  const map = useIssueMap();
  const conflicts = useConflicts();

  // Kept at panel level so a refetch (an `issues` event) never drops a half-typed value.
  const [drafts, setDrafts] = createSignal<Record<string, string>>({});
  const setDraft = (k: string, v: string | null) =>
    setDrafts((d) => {
      const n = { ...d };
      if (v === null) delete n[k];
      else n[k] = v;
      return n;
    });
  // What the last responses said, until the refetched list replaces it.
  const [revs, setRevs] = createSignal<Record<string, string>>({});
  const [settled, setSettled] = createSignal<ReadonlySet<string>>(new Set());
  createEffect(
    on(
      () => conflicts.data,
      () => {
        setRevs({});
        setSettled(new Set<string>());
      },
    ),
  );
  const [busy, setBusy] = createSignal<string | null>(null);

  const choose = async (v: ConflictView, f: ConflictFieldView, take: Take) => {
    const k = keyOf(v.address, f.field);
    let value: unknown;
    if (take === "value") {
      const parsed = editValue(f.field, drafts()[k] ?? editText(f.field, f.mine));
      if ("error" in parsed) {
        notify(parsed.error, "error");
        return;
      }
      value = parsed.value;
    }
    setBusy(v.address);
    try {
      const revision = revs()[v.address] ?? v.revision;
      const r = await resolveConflict(qc, {
        address: v.address,
        field: f.field,
        take,
        ...(take === "value" ? { value } : {}),
        revision,
      });
      if (r.ok) {
        setDraft(k, null);
        setRevs((m) => ({ ...m, [v.address]: r.value.revision }));
        setSettled((s) => new Set(s).add(k));
      }
    } finally {
      setBusy(null);
    }
  };

  const refOf = (a: string) => map().get(a)?.short_ref ?? a.replace(/^[^:]*:/, "");
  const open = (a: string) => layoutStore.update((l) => openView(l, { kind: "issue", address: a }));

  // Bring the focused issue's block forward (a log line's Resolve, a conflict flag).
  let body: HTMLDivElement | undefined;
  createEffect(() => {
    const a = conflictFocus();
    if (!a || !conflicts.data) return;
    queueMicrotask(() => {
      const el = body?.querySelector<HTMLElement>(`.cf-issue[data-address="${CSS.escape(a)}"]`);
      el?.scrollIntoView({ block: "nearest" });
    });
  });

  const views = () => (conflicts.data ?? []).filter((v) => v.fields.some((f) => !settled().has(keyOf(v.address, f.field))));

  return (
    <div class="conflicts-panel" ref={body}>
      <Switch>
        <Match when={conflicts.isError}>
          <div class="view-empty dim">{conflicts.error?.message ?? "Conflicts could not be read"}</div>
        </Match>
        <Match when={!conflicts.data}>
          <div class="view-empty dim">Loading…</div>
        </Match>
        <Match when={views().length === 0}>
          <div class="view-empty dim">No conflicts</div>
        </Match>
        <Match when={true}>
          <For each={views()}>
            {(v) => (
              <div class="cf-issue" classList={{ "cf-focus": conflictFocus() === v.address }} data-address={v.address}>
                <div class="row cf-head">
                  <button class="cf-ref ref" title={`Open ${refOf(v.address)}`} onClick={() => open(v.address)}>
                    {refOf(v.address)}
                  </button>
                  <span class="cf-title">{map().get(v.address)?.title ?? ""}</span>
                </div>
                <For each={v.fields.filter((f) => !settled().has(keyOf(v.address, f.field)))}>
                  {(f) => (
                    <Field
                      f={f}
                      busy={busy() === v.address}
                      draft={drafts()[keyOf(v.address, f.field)]}
                      onDraft={(t) => setDraft(keyOf(v.address, f.field), t)}
                      onChoose={(take) => void choose(v, f, take)}
                    />
                  )}
                </For>
              </div>
            )}
          </For>
        </Match>
      </Switch>
    </div>
  );
}

function Field(props: {
  f: ConflictFieldView;
  busy: boolean;
  /** The edit box's text; undefined while it is closed. */
  draft: string | undefined;
  onDraft(text: string | null): void;
  onChoose(take: Take): void;
}) {
  const f = () => props.f;
  const isText = () => f().field === "description";
  const field = () => isIssueField(f().field);
  const editing = () => props.draft !== undefined;
  const text = (v: unknown) => (typeof v === "string" ? v : v == null ? "" : String(v));
  const save = () => props.onChoose("value");
  const keys = (e: KeyboardEvent) => {
    if (e.key === "Escape") {
      e.preventDefault();
      e.stopPropagation();
      props.onDraft(null);
    } else if (e.key === "Enter" && (!isText() || e.ctrlKey || e.metaKey)) {
      e.preventDefault();
      e.stopPropagation();
      save();
    }
  };
  return (
    <div class="cf-field" data-field={f().field}>
      <div class="row cf-row">
        <span class="cf-name">{f().field}</span>
        <Show when={f().note}>
          <span class="cf-note dim">{f().note}</span>
        </Show>
        <Show when={!isText()}>
          <span class="cf-values">
            <span class="dim">Mine:</span> <span class="cf-mine">{fmtValue(f().field, f().mine)}</span>
            <Show when={field()}>
              <span class="dim">GitLab's:</span> <span class="cf-theirs">{fmtValue(f().field, f().theirs)}</span>
            </Show>
          </span>
        </Show>
        <span class="cf-actions">
          <button class="ctl" disabled={props.busy} title="Keep my value" onClick={() => props.onChoose("mine")}>
            Mine
          </button>
          <Show when={field()}>
            <button class="ctl" disabled={props.busy} title="Take GitLab's value" onClick={() => props.onChoose("theirs")}>
              GitLab's
            </button>
          </Show>
          <Show when={canEdit(f().field)}>
            <button
              class="ctl"
              aria-pressed={editing()}
              disabled={props.busy}
              title="Write a value of my own, starting from mine"
              onClick={() => props.onDraft(editing() ? null : editText(f().field, f().mine))}
            >
              Edit…
            </button>
          </Show>
        </span>
      </div>
      <Show when={isText()}>
        <pre class="cf-diff" aria-label="GitLab's (−) against mine (+)">
          <For each={collapse(lineDiff(text(f().theirs), text(f().mine)))}>
            {(d) =>
              "skip" in d ? (
                <div class="dim">… {d.skip} unchanged</div>
              ) : (
                <div class={`cf-diff-${d.op}`}>
                  {d.op === "add" ? "+" : d.op === "del" ? "−" : " "}
                  {d.text}
                </div>
              )
            }
          </For>
        </pre>
      </Show>
      <Show when={editing()}>
        <div class="cf-editor" classList={{ "is-text": isText() }}>
          <Show
            when={isText()}
            fallback={
              <input
                class="ctl cf-edit"
                aria-label={`New ${f().field}`}
                value={props.draft ?? ""}
                onInput={(e) => props.onDraft(e.currentTarget.value)}
                onKeyDown={keys}
                ref={(el) => queueMicrotask(() => el.focus())}
              />
            }
          >
            <textarea
              class="cf-edit"
              aria-label={`New ${f().field}`}
              value={props.draft ?? ""}
              onInput={(e) => props.onDraft(e.currentTarget.value)}
              onKeyDown={keys}
              ref={(el) => queueMicrotask(() => el.focus())}
            />
          </Show>
          <span class="cf-actions">
            <button class="ctl" disabled={props.busy} title={isText() ? "Save (Ctrl+Enter)" : "Save (Enter)"} onClick={save}>
              Save
            </button>
            <button class="ctl" title="Close without saving (Escape)" onClick={() => props.onDraft(null)}>
              Cancel
            </button>
          </span>
        </div>
      </Show>
    </div>
  );
}

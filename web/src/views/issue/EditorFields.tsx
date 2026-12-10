// The editor's fields (design 2.5; stage 4 Decisions 5, 9, 23): the title at 14 px, then one dense
// row — column, tags, priority, due, estimate, Close/Reopen, actions. No Save button: single-line
// inputs are written when left (blur, Enter); pickers and Close at once; Escape restores the file's
// value. A field that moved on disk while being typed shows both versions under the row.
// The pickers live here, so this registers `m`, `t` and `T` for the tab.
import { useQueryClient } from "@tanstack/solid-query";
import { For, Show, createMemo, createSignal, onCleanup, onMount } from "solid-js";
import type { ColumnView, ConfigView, IssueFull, IssueSummary, RepoView } from "../../api/types";
import { sendToTodo, todoHeadingFor } from "../../data/actions";
import { notify } from "../../data/notices";
import { useConfig, useIssueMap, useTodo } from "../../data/queries";
import { valueOf, type EditField } from "../../lib/editorDraft";
import { headings } from "../../lib/todo";
import { remoteColorVar } from "../../lib/views";
import { registerCommands } from "../../state/commands";
import { ColumnPicker } from "../../ui/quick/ColumnPicker";
import { HeadingPicker } from "../../ui/quick/HeadingPicker";
import { PriorityCell } from "../../ui/quick/PriorityCell";
import { TagInput } from "../../ui/quick/TagInput";
import { BothVersions } from "./BothVersions";
import { EditorActions } from "./EditorActions";
import type { Editor } from "./useEditor";

const ROW_FIELDS: EditField[] = ["title", "column", "tags", "priority", "due", "estimate"];

function repoOf(config: ConfigView | undefined, key: string): RepoView | undefined {
  for (const w of config?.workspaces ?? []) for (const p of w.projects) for (const r of p.repos) if (r.key === key) return r;
  return undefined;
}

export function EditorFields(props: { ed: Editor }) {
  const qc = useQueryClient();
  const config = useConfig();
  const todo = useTodo();
  const map = useIssueMap();
  const ed = props.ed;
  const issue = () => ed.issue() as IssueFull;
  const [moving, setMoving] = createSignal(false);
  const [sending, setSending] = createSignal(false);

  const columns = createMemo<ColumnView[]>(
    () => config.data?.workspaces.find((w) => w.name === issue().workspace)?.columns ?? [],
  );
  const repo = createMemo(() => repoOf(config.data, issue().repo));
  const known = createMemo(() => {
    const out = new Set(repo()?.labels ?? []);
    for (const s of map().values()) if (s.repo === issue().repo) for (const t of s.tags) out.add(t);
    for (const t of issue().unknown_tags) out.delete(t);
    return [...out];
  });
  const flag = () => {
    const r = repo();
    return (!!r && !r.local && r.labels !== null) || issue().unknown_tags.length > 0;
  };

  // --- single-line inputs ---
  const text = (f: EditField) => {
    const v = ed.value(f);
    return v === null ? "" : Array.isArray(v) ? v.join(" ") : String(v);
  };
  const restore = (f: EditField, el: HTMLElement) => {
    if (ed.clash(f)) ed.choose(f, "theirs");
    else ed.edit(f, valueOf(issue(), f));
    el.blur();
  };
  const keys = (f: EditField) => (e: KeyboardEvent) => {
    if (e.isComposing) return;
    const el = e.currentTarget as HTMLElement;
    if (e.key === "Enter") {
      e.preventDefault();
      el.blur();
    } else if (e.key === "Escape") {
      e.preventDefault();
      e.stopPropagation();
      restore(f, el.querySelector("input") ?? el);
    }
  };
  const line = (f: "title" | "due" | "estimate", id: string, attrs: { class: string; placeholder: string; title: string }) => (
    <input
      id={id}
      class={`ctl ${attrs.class}`}
      classList={{ "ed-draft": ed.value(f) !== valueOf(issue(), f) }}
      placeholder={attrs.placeholder}
      title={attrs.title}
      autocomplete="off"
      spellcheck={f === "title"}
      value={text(f)}
      onInput={(e) => ed.edit(f, e.currentTarget.value)}
      onBlur={() => ed.leave(f)}
      onKeyDown={keys(f)}
    />
  );

  // --- send to TODO (as the Preview and the views do) ---
  const summary = (): IssueSummary => map().get(ed.address()) ?? issue();
  const send = async (heading: string | null) => {
    const t = todo.data;
    if (!t) return notify("the TODO hasn't loaded yet", "error");
    if ((await sendToTodo(qc, summary(), heading, t)) === "ask") setSending(true);
  };
  const askHeading = () => {
    const t = todo.data;
    if (!t) return notify("the TODO hasn't loaded yet", "error");
    if (summary().on_todo) return void sendToTodo(qc, summary(), null, t);
    if (headings(t.lines).length === 0) return void send(null);
    setSending(true);
  };

  onMount(() => {
    onCleanup(
      registerCommands(ed.tabId, {
        move: () => setMoving(true),
        todo: () => void send(todo.data ? todoHeadingFor(todo.data) : null),
        todoPick: askHeading,
      }),
    );
  });

  return (
    <div class="ed-fields">
      <div class="ed-title-row">
        <span class="ref" style={{ "--ref-color": config.data ? remoteColorVar(issue().remote, config.data) : undefined }}>
          {issue().short_ref}
        </span>
        {line("title", `title-${ed.tabId}`, { class: "ed-title", placeholder: "title", title: "title (e)" })}
      </div>
      <div class="row ed-row">
        <span class="ed-anchor">
          <button class="ctl ed-column" title="column (m)" onClick={() => setMoving(true)}>
            {text("column")}
          </button>
          <ColumnPicker
            columns={columns()}
            current={text("column")}
            open={moving()}
            onPick={(c) => {
              setMoving(false);
              ed.commit("column", c);
            }}
            onClose={() => setMoving(false)}
          />
        </span>
        <span class="ed-tags" onKeyDown={keys("tags")} onFocusOut={() => ed.leave("tags")}>
          <TagInput
            id={`tags-${ed.tabId}`}
            value={text("tags")}
            known={known()}
            flag={flag()}
            onInput={(v) => ed.edit("tags", v.split(/\s+/).map((t) => t.replace(/^#+/, "")).filter((t) => t !== ""))}
            onCommit={() => (document.getElementById(`tags-${ed.tabId}`) as HTMLInputElement | null)?.blur()}
          />
        </span>
        <span class="dim">prio</span>
        <PriorityCell value={Number(ed.value("priority") ?? 0)} onPick={(p) => ed.commit("priority", p)} />
        <span class="dim">due</span>
        {line("due", `due-${ed.tabId}`, { class: "ed-due", placeholder: "YYYY-MM-DD", title: "due date (d)" })}
        <span class="dim">est</span>
        {line("estimate", `est-${ed.tabId}`, { class: "ed-est", placeholder: "2h", title: "estimate (s)" })}
        <button class="ctl" title="close or reopen (c)" onClick={() => ed.toggleClosed()}>
          {issue().closed ? "Reopen" : "Close"}
        </button>
        <span class="ed-anchor">
          <HeadingPicker
            headings={todo.data ? headings(todo.data.lines) : []}
            current={todo.data ? (todoHeadingFor(todo.data) ?? undefined) : undefined}
            open={sending()}
            onPick={(h) => {
              setSending(false);
              void send(h);
            }}
            onClose={() => setSending(false)}
          />
        </span>
        <Show when={ed.busy()}>
          <span class="dim ed-saving">saving…</span>
        </Show>
        <EditorActions ed={ed} />
      </div>
      <For each={ROW_FIELDS}>
        {(f) => (
          <Show when={ed.clash(f)}>{(c) => <BothVersions field={f} clash={c()} onChoose={(p) => ed.choose(f, p)} />}</Show>
        )}
      </For>
    </div>
  );
}

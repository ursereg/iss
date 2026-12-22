// The editor's fields (design 2.5; stage 4 Decisions 5, 9, 23): the title at 14 px, then one dense
// row — column, tags, priority, due, estimate, Close/Reopen, actions. No Save button: single-line
// inputs are written when left (blur, Enter); pickers and Close at once; Escape restores the file's
// value. A field that moved on disk while being typed shows both versions under the row.
// The column picker lives here, so this registers `m` for the tab (`t`/`T`: EditorActions).
import { For, Show, createMemo, createSignal, onCleanup, onMount } from "solid-js";
import type { ColumnView, ConfigView, IssueFull, RepoView } from "../../api/types";
import { useConfig, useIssueMap } from "../../data/queries";
import { tip } from "../../lib/actions";
import { sameValue, valueOf, type EditField } from "../../lib/editorDraft";
import { remoteColorVar } from "../../lib/views";
import { priorityText } from "../../lib/todo";
import { registerCommands } from "../../state/commands";
import { getEditor } from "../../state/editorStore";
import { ColumnPicker } from "../../ui/quick/ColumnPicker";
import { TagInput } from "../../ui/quick/TagInput";
import { BothVersions } from "./BothVersions";
import { EditorActions } from "./EditorActions";
import { tagChoices } from "./issueExtras";
import type { Editor } from "./useEditor";

const ROW_FIELDS: EditField[] = ["title", "column", "tags", "priority", "due", "estimate"];

function repoOf(config: ConfigView | undefined, key: string): RepoView | undefined {
  for (const w of config?.workspaces ?? []) for (const p of w.projects) for (const r of p.repos) if (r.key === key) return r;
  return undefined;
}

export function EditorFields(props: { ed: Editor }) {
  const config = useConfig();
  const map = useIssueMap();
  const ed = props.ed;
  const issue = () => ed.issue() as IssueFull;
  const [moving, setMoving] = createSignal(false);

  const columns = createMemo<ColumnView[]>(
    () => config.data?.workspaces.find((w) => w.name === issue().workspace)?.columns ?? [],
  );
  const repo = createMemo(() => repoOf(config.data, issue().repo));
  const tagRule = createMemo(() => tagChoices(repo(), map().values()));

  const priority = () => Number(ed.value("priority") ?? 0);
  const saving = () => {
    if (ed.busy()) return "saving…";
    // A field still in use keeps its draft after a write: only one that differs from the file counts.
    const drafts = Object.keys(getEditor(ed.tabId)?.drafts ?? {}) as EditField[];
    const unsaved = drafts.some((f) => !!ed.clash(f) || !sameValue(f, ed.value(f), valueOf(issue(), f)));
    return unsaved ? "not saved yet" : "✓ saved";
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

  onMount(() => {
    onCleanup(
      registerCommands(ed.tabId, {
        move: () => setMoving(true),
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
          <button class="ctl ed-column" title={tip("Move to column", "move")} onClick={() => setMoving(true)}>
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
            known={tagRule().known}
            flag={tagRule().flag}
            repo={issue().repo}
            onInput={(v) => ed.edit("tags", v.split(/\s+/).map((t) => t.replace(/^#+/, "")).filter((t) => t !== ""))}
            onCommit={() => (document.getElementById(`tags-${ed.tabId}`) as HTMLInputElement | null)?.blur()}
          />
        </span>
        <span class="ed-field">
          <span class="dim">prio</span>
          <span class="seg ed-prio" role="group" aria-label="Priority">
            <For each={[0, 1, 2, 3]}>
              {(p) => (
                <button
                  class="ctl prio"
                  aria-pressed={priority() === p}
                  aria-label={p === 0 ? "No priority" : `Priority ${p}`}
                  title={`${p === 0 ? "No priority" : `Priority ${p}`} (${p})`}
                  onClick={() => p !== priority() && ed.commit("priority", p)}
                >
                  {priorityText(p) || "—"}
                </button>
              )}
            </For>
          </span>
        </span>
        <span class="ed-field">
          <span class="dim">due</span>
          {line("due", `due-${ed.tabId}`, { class: "ed-due", placeholder: "YYYY-MM-DD", title: "due date (d)" })}
        </span>
        <span class="ed-field">
          <span class="dim">est</span>
          {line("estimate", `est-${ed.tabId}`, { class: "ed-est", placeholder: "2h", title: "estimate (s)" })}
        </span>
        <button class="ctl" title={tip(issue().closed ? "Reopen issue" : "Close issue", "close")} onClick={() => ed.toggleClosed()}>
          {issue().closed ? "Reopen" : "Close"}
        </button>
        <span class="ed-saving" classList={{ unsaved: saving() === "not saved yet" }} role="status" title="Each field is written when you leave it, the description also when you pause">
          {saving()}
        </span>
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

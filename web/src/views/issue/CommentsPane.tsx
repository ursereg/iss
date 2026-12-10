// Comments (design 2.5; stage 4 Decision 6): read-only, oldest first, then the new-comment box with
// an `Add comment` button (Ctrl+Enter): a comment is a message, not a field, so it is not autosaved.
// A local repo files it at once; a GitLab repo keeps it under `## New comment` until the next sync,
// shown here as waiting with Edit and Remove. Issue text reaches innerHTML only through renderMarkdown.
import { For, Show, createMemo, createSignal } from "solid-js";
import { renderMarkdown } from "../../lib/markdown";
import { timeLabel } from "../../lib/log";
import { commentIso, sortComments } from "./issueExtras";
import type { Editor } from "./useEditor";
import "./comments.css";

export function CommentsPane(props: { ed: Editor }) {
  const ed = props.ed;
  const [text, setText] = createSignal("");
  const [sending, setSending] = createSignal(false);
  let box!: HTMLTextAreaElement;
  const comments = createMemo(() => sortComments(ed.issue()?.comments ?? []));
  const local = () => ed.issue()?.local ?? true;
  const waiting = () => (local() ? "" : (ed.issue()?.new_comment ?? ""));

  const add = async () => {
    const t = text();
    if (!t.trim() || sending()) return;
    setSending(true);
    try {
      if (await ed.comment(t)) setText("");
    } finally {
      setSending(false);
    }
  };
  const remove = async () => {
    setSending(true);
    try {
      await ed.comment("");
    } finally {
      setSending(false);
    }
  };

  return (
    <section class="ed-comments" aria-label="comments">
      <Show when={comments().length > 0} fallback={<div class="row dim">No comments.</div>}>
        <For each={comments()}>
          {(c) => (
            <div class="pv-comment">
              <div class="row dim">
                <span class="pv-author">{c.author}</span>
                <span title={c.created}>{timeLabel(commentIso(c.created), new Date())}</span>
              </div>
              <div class="pv-md" innerHTML={renderMarkdown(c.body)} />
            </div>
          )}
        </For>
      </Show>
      <Show when={waiting()}>
        {(w) => (
          <div class="cm-waiting pending">
            <div class="row">
              <span class="dim">Waiting for sync:</span>
              <span class="cm-spacer" />
              <button
                class="ctl"
                disabled={sending()}
                onClick={() => {
                  setText(w());
                  box.focus();
                }}
              >
                Edit
              </button>
              <button class="ctl" disabled={sending()} onClick={() => void remove()}>
                Remove
              </button>
            </div>
            <div class="pv-md" innerHTML={renderMarkdown(w())} />
          </div>
        )}
      </Show>
      <div class="cm-new">
        <textarea
          ref={box}
          class="ctl cm-box"
          aria-label="new comment"
          placeholder="New comment"
          rows={3}
          value={text()}
          onInput={(e) => setText(e.currentTarget.value)}
          onKeyDown={(e) => {
            if (e.key === "Enter" && (e.ctrlKey || e.metaKey) && !e.isComposing) {
              e.preventDefault();
              e.stopPropagation();
              void add();
            }
          }}
        />
        <div class="row cm-bar">
          <button class="ctl" disabled={sending() || !text().trim()} onClick={() => void add()}>
            Add comment
          </button>
          <span class="dim cm-hint">{local() ? "Filed at once" : "Posted on the next sync"} · Ctrl+Enter</span>
        </div>
      </div>
    </section>
  );
}

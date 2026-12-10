// Comments (design 2.5): read-only, oldest first. Stage 4 Task 17 adds the new-comment box.
// Issue text reaches innerHTML only through renderMarkdown.
import { For, Show, createMemo } from "solid-js";
import type { Comment } from "../../api/types";
import { renderMarkdown } from "../../lib/markdown";
import type { Editor } from "./useEditor";

export function CommentsPane(props: { ed: Editor }) {
  const comments = createMemo<Comment[]>(() => {
    const cs = [...(props.ed.issue()?.comments ?? [])];
    cs.sort((a, b) => (a.created < b.created ? -1 : a.created > b.created ? 1 : 0));
    return cs;
  });
  return (
    <section class="ed-comments" aria-label="comments">
      <Show when={comments().length > 0} fallback={<div class="row dim">No comments.</div>}>
        <For each={comments()}>
          {(c) => (
            <div class="pv-comment">
              <div class="row dim">
                <span class="pv-author">{c.author}</span>
                <span>{c.created.replace("T", " ").slice(0, 16)}</span>
              </div>
              <div class="pv-md" innerHTML={renderMarkdown(c.body)} />
            </div>
          )}
        </For>
      </Show>
    </section>
  );
}

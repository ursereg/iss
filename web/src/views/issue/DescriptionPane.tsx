// The description (design 2.5): markdown source, preview, side by side. Stage 4 Task 7 shows the
// rendered text read-only; Task 16 adds the editing (written after a pause in typing, on blur and
// when the editor unmounts) and its both-versions view. `#desc-<tabId>` is what `Enter` focuses.
// Issue text reaches innerHTML only through renderMarkdown.
import { Show } from "solid-js";
import { renderMarkdown } from "../../lib/markdown";
import type { Editor } from "./useEditor";

export function DescriptionPane(props: { ed: Editor }) {
  const text = () => String(props.ed.value("description") ?? "");
  return (
    <section class="ed-desc" id={`desc-${props.ed.tabId}`} tabIndex={-1} aria-label="description">
      <Show when={text().trim() !== ""} fallback={<div class="row dim">No description.</div>}>
        <div class="pv-md" innerHTML={renderMarkdown(text())} />
      </Show>
    </section>
  );
}

// "Not pushed yet" (design 2.5): the fields that differ from the last sync. Stage 4 Task 7 names
// them; Task 16 shows each old value with Revert and a diff for the description.
import { Show } from "solid-js";
import type { Editor } from "./useEditor";

export function NotPushedStrip(props: { ed: Editor }) {
  const fields = () => props.ed.issue()?.unpushed ?? [];
  return (
    <Show when={fields().length > 0}>
      <div class="row ed-unpushed">
        <span class="prio">not pushed: {fields().join(", ")}</span>
      </div>
    </Show>
  );
}

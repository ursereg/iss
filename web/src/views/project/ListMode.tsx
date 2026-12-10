// List mode of the project view (Task 14 fills this in).
import { For } from "solid-js";
import type { IssueSummary } from "../../api/types";
import type { Tab } from "../../lib/layout";

export function ListMode(props: { tab: Tab; focused: boolean; issues: IssueSummary[] }) {
  return (
    <div class="view-empty">
      <For each={props.issues}>
        {(s) => (
          <div class="row">
            <span class="ref">{s.short_ref}</span>
            <span>{s.title}</span>
          </div>
        )}
      </For>
    </div>
  );
}

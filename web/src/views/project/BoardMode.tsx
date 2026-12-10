// Board mode of the project view (Task 13 fills this in).
import { For } from "solid-js";
import type { ColumnView, IssueSummary } from "../../api/types";
import type { Tab } from "../../lib/layout";

export function BoardMode(props: { tab: Tab; focused: boolean; issues: IssueSummary[]; columns: ColumnView[] }) {
  return (
    <div class="view-empty dim">
      <For each={props.columns}>
        {(c) => (
          <div>
            {c.name} {props.issues.filter((s) => s.column === c.name).length}
          </div>
        )}
      </For>
    </div>
  );
}

// TODO view (Task 12 fills this in).
import type { Tab } from "../../lib/layout";

export function TodoView(props: { tab: Tab; focused: boolean }) {
  return <div class="view-empty dim" data-tab={props.tab.id}>TODO</div>;
}

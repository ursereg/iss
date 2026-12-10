// The issue tab (Task 15 shows the Preview content here; stage 4 replaces it with the editor).
import type { Tab } from "../../lib/layout";

export function IssueTab(props: { tab: Tab; focused: boolean }) {
  const address = () => (props.tab.view.kind === "issue" ? props.tab.view.address : "");
  return <div class="view-empty dim mono">{address()}</div>;
}

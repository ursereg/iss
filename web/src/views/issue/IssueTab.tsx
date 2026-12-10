// The issue tab, the stage 4 editor's route (design 2.5 Issue editor). Stage 3 shows the Preview's
// content full width (whole description, every comment), title 14 px; stage 4 replaces this file.
// A renamed issue (local issue pushed) keeps its tab: the layout follows `renamed` (Task 9).
import { IssueContent } from "../../dock/Preview";
import type { Tab } from "../../lib/layout";

export function IssueTab(props: { tab: Tab; focused: boolean }) {
  const address = () => (props.tab.view.kind === "issue" ? props.tab.view.address : "");
  return (
    <div class="view-body">
      <IssueContent address={address()} full />
      <div class="row dim">Full editing (description, comments) comes with the next stage.</div>
    </div>
  );
}

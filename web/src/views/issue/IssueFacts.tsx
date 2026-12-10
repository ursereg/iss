// The read-only facts in one 11 px line (design 2.5; stage 4 Decision 23): author, assignees,
// milestone, updated, the link to GitLab and the file's path with Copy. Nothing here is editable.
import { Show } from "solid-js";
import type { IssueFull } from "../../api/types";
import { notify } from "../../data/notices";
import { timeLabel } from "../../lib/log";

async function copy(text: string): Promise<void> {
  try {
    await navigator.clipboard.writeText(text);
    notify(`copied ${text}`);
  } catch {
    notify("could not copy to the clipboard", "error");
  }
}

export function IssueFacts(props: { issue: IssueFull }) {
  return (
    <div class="row ed-facts dim">
      <Show when={props.issue.author}>{(a) => <span class="ed-author">by {a()}</span>}</Show>
      <Show when={props.issue.assignees.length > 0}>
        <span>assignee {props.issue.assignees.join(", ")}</span>
      </Show>
      <Show when={props.issue.milestone}>{(m) => <span>milestone {m()}</span>}</Show>
      <Show when={props.issue.updated}>{(u) => <span title={u()}>updated {timeLabel(u(), new Date())}</span>}</Show>
      <Show when={props.issue.url}>
        {(u) => (
          <a href={u()} target="_blank" rel="noopener noreferrer">
            Open in GitLab
          </a>
        )}
      </Show>
      <span class="mono ed-path" title={props.issue.path}>
        {props.issue.path}
      </span>
      <button class="ctl ed-copy" title="Copy the file's path" onClick={() => void copy(props.issue.path)}>
        Copy
      </button>
    </div>
  );
}

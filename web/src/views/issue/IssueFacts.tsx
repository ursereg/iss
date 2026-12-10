// The read-only facts in one 11 px line (design 2.5; stage 4 Decision 23): assignees, milestone,
// author, updated, link to GitLab, the file's path. Stage 4 Task 17 completes it.
import { Show } from "solid-js";
import type { IssueFull } from "../../api/types";

export function IssueFacts(props: { issue: IssueFull }) {
  return (
    <div class="row ed-facts dim">
      <Show when={props.issue.assignees.length > 0}>
        <span>assignee {props.issue.assignees.join(", ")}</span>
      </Show>
      <Show when={props.issue.milestone}>{(m) => <span>milestone {m()}</span>}</Show>
      <Show when={props.issue.author}>{(a) => <span>by {a()}</span>}</Show>
      <Show when={props.issue.updated}>{(u) => <span>updated {u().replace("T", " ").slice(0, 16)}</span>}</Show>
      <Show when={props.issue.url}>
        {(u) => (
          <a href={u()} target="_blank" rel="noopener noreferrer">
            GitLab
          </a>
        )}
      </Show>
      <span class="mono ed-path" title={props.issue.path}>
        {props.issue.path}
      </span>
    </div>
  );
}

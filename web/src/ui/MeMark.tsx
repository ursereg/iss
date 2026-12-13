// `@me` after a row's title when the issue is assigned to the user (assignees spec); nothing
// otherwise, so rows without it don't move. Its tooltip lists every assignee.
import { Show } from "solid-js";
import type { IssueSummary } from "../api/types";
import { assigneeTip, isMine, type Usernames } from "../lib/assignee";
import "./assignee.css";

export function MeMark(props: { s: Pick<IssueSummary, "remote" | "local" | "assignees">; names: Usernames }) {
  return (
    <Show when={isMine(props.s, props.names)}>
      <span class="me-mark" title={assigneeTip(props.s, props.names)}>
        @me
      </span>
    </Show>
  );
}

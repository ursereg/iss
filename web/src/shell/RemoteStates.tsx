// Per-remote state in the top bar (design 2.4): reachable, down, local, not yet checked.
import { For } from "solid-js";
import type { RemoteStateView } from "../api/types";

function title(r: RemoteStateView): string {
  const where = r.url ?? "local folder";
  const parts = [`${r.name}: ${r.state}`, where];
  if (r.message) parts.push(r.message);
  if (r.readonly) parts.push("read-only");
  if (r.checked) parts.push(`checked ${r.checked}`);
  return parts.join("\n");
}

export function RemoteStates(props: { remotes: RemoteStateView[] }) {
  return (
    <span class="remotes">
      <For each={props.remotes}>
        {(r) => (
          <span class={`remote remote-${r.state}`} title={title(r)}>
            {r.name} {r.state}
          </span>
        )}
      </For>
    </span>
  );
}

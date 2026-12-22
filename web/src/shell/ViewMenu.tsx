// The `+` menu of a tab group: open a view in that group (design 2.4, 2.5). TODO first, then every
// workspace › project › repo as one indented tree (each opens its board), then the rest.
import { DropdownMenu } from "@kobalte/core/dropdown-menu";
import { For, Show } from "solid-js";
import { useConfig } from "../data/queries";
import { openView } from "../lib/layout";
import type { Scope, View } from "../lib/views";
import { layoutStore } from "../state/layoutStore";

const project = (scope: Scope, mode: "board" | "list"): View => ({ kind: "project", scope, mode, closed: "recent" });

export function ViewMenu(props: { groupId: string }) {
  const config = useConfig();
  const workspaces = () => config.data?.workspaces ?? [];

  const open = (v: View) =>
    layoutStore.update((l) => {
      const gi = l.groups.findIndex((g) => g.id === props.groupId);
      return openView(l, v, gi < 0 ? undefined : { group: gi });
    });

  const board = (label: string, level: 0 | 1 | 2, scope: Scope, title: string) => (
    <DropdownMenu.Item
      class="kmenu-item"
      classList={{ [`kmenu-level-${level}`]: level > 0 }}
      title={title}
      onSelect={() => open(project(scope, "board"))}
    >
      {label}
    </DropdownMenu.Item>
  );

  return (
    <DropdownMenu placement="bottom-start" gutter={2}>
      <DropdownMenu.Trigger class="tab-add hit" title="Open a view" aria-label="Open a view">
        +
      </DropdownMenu.Trigger>
      <DropdownMenu.Portal>
        <DropdownMenu.Content class="kmenu">
          <DropdownMenu.Item class="kmenu-item" onSelect={() => open({ kind: "todo" })}>
            TODO
          </DropdownMenu.Item>
          <Show when={workspaces().length > 0}>
            <DropdownMenu.Separator class="kmenu-sep" />
          </Show>
          <For each={workspaces()}>
            {(w) => (
              <>
                {board(w.name, 0, { kind: "workspace", ws: w.name }, `Board of workspace ${w.name}`)}
                <For each={w.projects}>
                  {(p) => (
                    <>
                      {board(p.name, 1, { kind: "project", ws: w.name, project: p.name }, `Board of project ${w.name}/${p.name}`)}
                      <For each={p.repos}>{(r) => board(r.name, 2, { kind: "repo", key: r.key }, `Board of repo ${r.key}`)}</For>
                    </>
                  )}
                </For>
              </>
            )}
          </For>
          <DropdownMenu.Separator class="kmenu-sep" />
          <DropdownMenu.Item class="kmenu-item" onSelect={() => open(project({ kind: "all" }, "list"))}>
            All issues
          </DropdownMenu.Item>
          <DropdownMenu.Item class="kmenu-item" onSelect={() => open({ kind: "config" })}>
            Config files
          </DropdownMenu.Item>
        </DropdownMenu.Content>
      </DropdownMenu.Portal>
    </DropdownMenu>
  );
}

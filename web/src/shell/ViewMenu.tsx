// The `+` menu of a tab group: open a view in that group (design 2.4, 2.5).
import { DropdownMenu } from "@kobalte/core/dropdown-menu";
import { For, Show } from "solid-js";
import { useConfig } from "../data/queries";
import { openView } from "../lib/layout";
import type { Scope, View } from "../lib/views";
import { layoutStore } from "../state/layoutStore";
import { settings } from "../state/settingsStore";

const project = (scope: Scope, mode: "board" | "list"): View => ({ kind: "project", scope, mode, closed: "recent" });

export function ViewMenu(props: { groupId: string }) {
  const config = useConfig();
  // The selected workspace first: it is the default scope of new project views.
  const workspaces = () => {
    const all = config.data?.workspaces ?? [];
    const sel = settings().workspace;
    const first = all.find((w) => w.name === sel);
    return first ? [first, ...all.filter((w) => w !== first)] : all;
  };

  const open = (v: View) =>
    layoutStore.update((l) => {
      const gi = l.groups.findIndex((g) => g.id === props.groupId);
      return openView(l, v, gi < 0 ? undefined : { group: gi });
    });

  return (
    <DropdownMenu placement="bottom-start" gutter={2}>
      <DropdownMenu.Trigger class="tab-add" title="Open a view" aria-label="Open a view">
        +
      </DropdownMenu.Trigger>
      <DropdownMenu.Portal>
        <DropdownMenu.Content class="kmenu">
          <DropdownMenu.Item class="kmenu-item" onSelect={() => open({ kind: "todo" })}>
            TODO
          </DropdownMenu.Item>
          <Show when={workspaces().length > 0}>
            <DropdownMenu.Separator class="kmenu-sep" />
            <For each={workspaces()}>
              {(w) => (
                <DropdownMenu.Item
                  class="kmenu-item"
                  onSelect={() => open(project({ kind: "workspace", ws: w.name }, "board"))}
                >
                  {w.name} board
                </DropdownMenu.Item>
              )}
            </For>
            <DropdownMenu.Separator class="kmenu-sep" />
            <For each={workspaces()}>
              {(w) => (
                <DropdownMenu.Sub overlap gutter={0}>
                  <DropdownMenu.SubTrigger class="kmenu-item kmenu-sub">{w.name} list</DropdownMenu.SubTrigger>
                  <DropdownMenu.Portal>
                    <DropdownMenu.SubContent class="kmenu">
                      <DropdownMenu.Item
                        class="kmenu-item"
                        onSelect={() => open(project({ kind: "workspace", ws: w.name }, "list"))}
                      >
                        all of {w.name}
                      </DropdownMenu.Item>
                      <For each={w.projects}>
                        {(p) => (
                          <>
                            <DropdownMenu.Separator class="kmenu-sep" />
                            <DropdownMenu.Item
                              class="kmenu-item"
                              onSelect={() => open(project({ kind: "project", ws: w.name, project: p.name }, "list"))}
                            >
                              {p.name}
                            </DropdownMenu.Item>
                            <For each={p.repos}>
                              {(r) => (
                                <DropdownMenu.Item
                                  class="kmenu-item kmenu-indent"
                                  title={r.key}
                                  onSelect={() => open(project({ kind: "repo", key: r.key }, "list"))}
                                >
                                  {r.name}
                                </DropdownMenu.Item>
                              )}
                            </For>
                          </>
                        )}
                      </For>
                    </DropdownMenu.SubContent>
                  </DropdownMenu.Portal>
                </DropdownMenu.Sub>
              )}
            </For>
          </Show>
          <DropdownMenu.Separator class="kmenu-sep" />
          <DropdownMenu.Item class="kmenu-item" onSelect={() => open(project({ kind: "all" }, "list"))}>
            All issues
          </DropdownMenu.Item>
        </DropdownMenu.Content>
      </DropdownMenu.Portal>
    </DropdownMenu>
  );
}

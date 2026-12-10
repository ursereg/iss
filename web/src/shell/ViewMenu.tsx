// The `+` menu of a tab group: open a view in that group (design 2.4, 2.5). Its first project
// entries, "board" and "list", open the selected workspace (the top bar's switch): the default
// scope of new project views.
import { DropdownMenu } from "@kobalte/core/dropdown-menu";
import { For, Show } from "solid-js";
import { useConfig } from "../data/queries";
import { openView } from "../lib/layout";
import { newProjectView, selectedWorkspace, type Scope, type View } from "../lib/views";
import { runCommand } from "../state/commands";
import { layoutStore } from "../state/layoutStore";
import { settings } from "../state/settingsStore";

const project = (scope: Scope, mode: "board" | "list"): View => ({ kind: "project", scope, mode, closed: "recent" });

export function ViewMenu(props: { groupId: string }) {
  const config = useConfig();
  const selected = () => selectedWorkspace(config.data, settings().workspace);
  const fresh = (mode: "board" | "list") => newProjectView(config.data, settings().workspace, mode);
  // The selected workspace first, then the others.
  const workspaces = () => {
    const all = config.data?.workspaces ?? [];
    const first = all.find((w) => w.name === selected());
    return first ? [first, ...all.filter((w) => w !== first)] : all;
  };
  const others = () => workspaces().filter((w) => w.name !== selected());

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
          <Show when={selected()}>
            {(ws) => (
              <>
                <DropdownMenu.Separator class="kmenu-sep" />
                <DropdownMenu.Item class="kmenu-item" onSelect={() => open(fresh("board"))}>
                  {ws()} board
                </DropdownMenu.Item>
                <DropdownMenu.Item class="kmenu-item" onSelect={() => open(fresh("list"))}>
                  {ws()} list
                </DropdownMenu.Item>
              </>
            )}
          </Show>
          <Show when={workspaces().length > 0}>
            <Show when={others().length > 0}>
              <DropdownMenu.Separator class="kmenu-sep" />
            </Show>
            <For each={others()}>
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
                  <DropdownMenu.SubTrigger class="kmenu-item kmenu-sub">{w.name} list of…</DropdownMenu.SubTrigger>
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
          <DropdownMenu.Item class="kmenu-item" onSelect={() => runCommand("search")}>
            Search
          </DropdownMenu.Item>
          <DropdownMenu.Item class="kmenu-item" onSelect={() => open({ kind: "config" })}>
            Config files
          </DropdownMenu.Item>
        </DropdownMenu.Content>
      </DropdownMenu.Portal>
    </DropdownMenu>
  );
}

// The one row menu host (usability plan Task 5): a controlled Kobalte dropdown anchored at the
// point the menu was opened at, for whichever tab's row opened it. Items come from the row menu
// model (lib/rowMenu.ts) and run the same commands as their keys, through the tab's handlers.
import { DropdownMenu } from "@kobalte/core/dropdown-menu";
import { createEffect, createMemo, For, Show } from "solid-js";
import { openAside } from "../lib/layout";
import { rowMenuItems, type MenuItem, type MenuSubItem } from "../lib/rowMenu";
import { runCommandIn } from "../state/commands";
import { layoutStore } from "../state/layoutStore";
import { closeRowMenu, focusBeforeMenu, rowMenuSource, rowMenuState } from "../state/rowMenu";
import "./rowMenu.css";

interface Shown {
  tabId: string;
  address: string | null;
  x: number;
  y: number;
  count: number | null;
  items: MenuItem[];
}

export function RowMenu() {
  const shown = createMemo((): Shown | null => {
    const s = rowMenuState();
    if (!s) return null;
    const src = rowMenuSource(s.tabId);
    const f = src?.facts(s.rowId);
    if (!src || !f) return null;
    return {
      tabId: s.tabId,
      address: f.address,
      x: s.x,
      y: s.y,
      count: s.target.mode === "selection" ? s.target.count : null,
      items: rowMenuItems(f, s.target, src.context(s.rowId, s.target)),
    };
  });
  // A menu whose row went away is closed (rowMenuState reads it as closed already).
  createEffect(() => {
    if (shown() === null) closeRowMenu();
  });

  // Close first, then run on the next frame: the menu's focus handling is over by then, so a
  // field the command opens keeps its focus (Review Focus 2).
  const choose = (tabId: string, address: string | null, it: Pick<MenuItem, "command" | "arg" | "local">) => {
    closeRowMenu();
    requestAnimationFrame(() => {
      if (it.local === "openBeside") {
        if (address !== null) layoutStore.update((l) => openAside(l, { kind: "issue", address }));
      } else if (it.command) runCommandIn(tabId, it.command, it.arg);
    });
  };

  const keyOf = (keys: string | undefined) => (
    <Show when={keys}>
      <kbd class="kmenu-key">{keys}</kbd>
    </Show>
  );

  return (
    <DropdownMenu
      open={shown() !== null}
      onOpenChange={(open) => {
        if (!open) closeRowMenu();
      }}
      getAnchorRect={() => {
        const s = shown();
        return s ? { x: s.x, y: s.y, width: 0, height: 0 } : undefined;
      }}
      placement="bottom-start"
      gutter={0}
      modal={false}
    >
      {/* Disabled, so it can't take the focus: Kobalte focuses the trigger on close whatever
          onCloseAutoFocus does, which would end a field an item just opened (Review Focus 2). */}
      <DropdownMenu.Trigger class="row-menu-anchor" tabindex={-1} aria-hidden="true" disabled />
      <DropdownMenu.Portal>
        <DropdownMenu.Content
          class="kmenu row-menu"
          onCloseAutoFocus={(e: Event) => {
            e.preventDefault();
            // Give the focus back to what had it, unless something else (a field) took it.
            const now = document.activeElement;
            if (now && now !== document.body && !(now as HTMLElement).closest?.(".row-menu")) return;
            const before = focusBeforeMenu();
            if (before instanceof HTMLElement && before.isConnected && before !== document.body) before.focus();
            else (now as HTMLElement | null)?.blur?.();
          }}
        >
          <Show when={shown()}>
            {(s) => (
              <>
                <Show when={s().count !== null}>
                  <div class="kmenu-label row-menu-head">{s().count} selected</div>
                  <DropdownMenu.Separator class="kmenu-sep" />
                </Show>
                <For each={s().items}>
                  {(it) => (
                    <>
                      <Show when={it.sepBefore}>
                        <DropdownMenu.Separator class="kmenu-sep" />
                      </Show>
                      <Show
                        when={it.sub}
                        fallback={
                          <DropdownMenu.Item
                            class="kmenu-item"
                            classList={{ "row-menu-danger": !!it.danger }}
                            data-id={it.id}
                            title={it.title}
                            onSelect={() => choose(s().tabId, s().address, it)}
                          >
                            <span class="row-menu-label">{it.label}</span>
                            {keyOf(it.keys)}
                          </DropdownMenu.Item>
                        }
                      >
                        {(sub) => (
                          <DropdownMenu.Sub overlap gutter={0}>
                            <DropdownMenu.SubTrigger class="kmenu-item kmenu-sub" data-id={it.id}>
                              <span class="row-menu-label">{it.label}</span>
                              {keyOf(it.keys)}
                            </DropdownMenu.SubTrigger>
                            <DropdownMenu.Portal>
                              <DropdownMenu.SubContent class="kmenu row-menu">
                                <For each={sub()}>
                                  {(si: MenuSubItem) => (
                                    <DropdownMenu.Item
                                      class="kmenu-item"
                                      onSelect={() => choose(s().tabId, s().address, si)}
                                    >
                                      <span class="row-menu-label">{si.label}</span>
                                      {keyOf(si.hint)}
                                    </DropdownMenu.Item>
                                  )}
                                </For>
                              </DropdownMenu.SubContent>
                            </DropdownMenu.Portal>
                          </DropdownMenu.Sub>
                        )}
                      </Show>
                    </>
                  )}
                </For>
              </>
            )}
          </Show>
        </DropdownMenu.Content>
      </DropdownMenu.Portal>
    </DropdownMenu>
  );
}

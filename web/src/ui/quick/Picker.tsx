// The list popover behind HeadingPicker, ColumnPicker and RepoPicker: a Kobalte Popover anchored
// where it is rendered (in the row), with a type-ahead box or, for short lists, digit keys.
// ↑/↓ move, Enter picks, Escape closes. Keys never reach the app's key dispatch while it is open.
import { Popover } from "@kobalte/core/popover";
import { For, Show, createEffect, createMemo, createSignal, on, untrack } from "solid-js";
import { TagPill } from "../TagPill";
import "./quick.css";

export interface PickItem {
  key: string;
  label: string;
  hint?: string;
  /** A tag: the label shows as its pill, coloured as most repos give it (no repo). */
  tag?: string;
  /** A dim, non-selectable header row is shown above the first item of each group. */
  group?: string;
}

export function Picker(props: {
  items: PickItem[];
  open: boolean;
  /** Where the thing is now: marked, active on open, and picking it changes nothing (closes). */
  current?: string;
  /** Active on open without `current`'s meaning (a default such as the last-used heading):
   *  picking it is an ordinary pick. */
  initial?: string;
  /** A text box that filters the list (label, key and hint). Without it, letters jump to an item. */
  typeahead?: boolean;
  /** 1–9 pick the n-th item. */
  digits?: boolean;
  placeholder?: string;
  empty?: string;
  /** With `typeahead`: an extra item after the matches for what is typed (e.g. "New heading…"),
   *  or null for none. */
  create?: (query: string) => PickItem | null;
  /** Extra class on the popover (e.g. to sit above a dialog). */
  class?: string;
  /** Where the popover is mounted (default: the body). Inside a modal dialog, pass the dialog's
   *  content: mounted outside it, the dialog marks the popover aria-hidden and its focus trap
   *  takes the focus back from the popover's input. */
  mount?: Node;
  /** Opens to the right of where it is rendered instead of under it. */
  beside?: boolean;
  onPick(key: string): void;
  onClose(): void;
}) {
  const [query, setQuery] = createSignal("");
  const [active, setActive] = createSignal(0);
  let input: HTMLInputElement | undefined;
  let list: HTMLDivElement | undefined;

  const shown = createMemo(() => {
    const q = query().trim().toLowerCase();
    const found = q ? props.items.filter((i) => `${i.label} ${i.key} ${i.hint ?? ""}`.toLowerCase().includes(q)) : props.items;
    const extra = props.typeahead && props.create ? props.create(query()) : null;
    return extra ? [...found, extra] : found;
  });

  // Reset only when it opens, not when the list refreshes underneath.
  createEffect(
    on(
      () => props.open,
      (open) => {
        if (!open) return;
        setQuery("");
        const cur = untrack(() => {
          const at = props.current ?? props.initial;
          return props.items.findIndex((i) => i.key === at);
        });
        setActive(cur < 0 ? 0 : cur);
      },
    ),
  );

  const pick = (i: PickItem | undefined) => {
    if (!i) return;
    if (i.key === props.current) props.onClose();
    else props.onPick(i.key);
  };

  const onKeyDown = (e: KeyboardEvent) => {
    e.stopPropagation();
    if (e.isComposing) return;
    const n = shown().length;
    if (e.key === "Escape") props.onClose();
    else if (e.key === "ArrowDown") setActive((a) => (n ? (a + 1) % n : 0));
    else if (e.key === "ArrowUp") setActive((a) => (n ? (a - 1 + n) % n : 0));
    else if (e.key === "Enter") pick(shown()[active()]);
    else if (props.digits && !e.ctrlKey && !e.altKey && /^[1-9]$/.test(e.key)) pick(shown()[Number(e.key) - 1]);
    else if (!props.typeahead && e.key.length === 1 && !e.ctrlKey && !e.altKey && !e.metaKey) {
      const k = e.key.toLowerCase();
      const i = shown().findIndex((it) => it.label.toLowerCase().startsWith(k));
      if (i >= 0) setActive(i);
      else return;
    } else return;
    e.preventDefault();
  };

  return (
    <Popover
      open={props.open}
      onOpenChange={(o) => !o && props.onClose()}
      placement={props.beside ? "right-start" : "bottom-start"}
      gutter={props.beside ? 4 : 0}
    >
      <Popover.Anchor as="span" class={props.beside ? "quick-anchor beside" : "quick-anchor"} />
      <Popover.Portal mount={props.mount}>
        <Popover.Content
          class={props.class ? `quick-pop ${props.class}` : "quick-pop"}
          onKeyDown={onKeyDown}
          onOpenAutoFocus={(e: Event) => {
            e.preventDefault();
            (input ?? list)?.focus();
          }}
        >
          <Show when={props.typeahead}>
            <input
              ref={input}
              class="ctl"
              placeholder={props.placeholder}
              value={query()}
              onInput={(e) => {
                setQuery(e.currentTarget.value);
                setActive(0);
              }}
            />
          </Show>
          <div ref={list} tabIndex={-1} role="listbox" style={{ outline: "none" }}>
            <For each={shown()} fallback={<div class="quick-empty">{props.empty ?? "nothing to pick"}</div>}>
              {(item, i) => (
                <>
                  <Show when={item.group !== undefined && (i() === 0 || shown()[i() - 1].group !== item.group)}>
                    <div role="presentation" class="quick-empty quick-group">
                      {item.group}
                    </div>
                  </Show>
                  <div
                    role="option"
                    aria-selected={i() === active()}
                    class="quick-item"
                    classList={{ active: i() === active(), current: item.key === props.current }}
                    onMouseMove={() => setActive(i())}
                    onClick={() => pick(item)}
                  >
                    <Show when={props.digits && i() < 9}>
                      <span class="dim">{i() + 1}</span>
                    </Show>
                    <Show when={item.tag} fallback={<span>{item.label}</span>}>
                      {(t) => <TagPill tag={t()} repo={null} />}
                    </Show>
                    <Show when={item.hint}>
                      <span class="hint">{item.hint}</span>
                    </Show>
                  </div>
                </>
              )}
            </For>
          </div>
        </Popover.Content>
      </Popover.Portal>
    </Popover>
  );
}

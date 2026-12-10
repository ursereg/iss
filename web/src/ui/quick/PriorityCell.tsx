// Priority `!`..`!!!` in --warn; click (or the parent's `open`) opens `—`, `!`, `!!`, `!!!`.
// Keys 0–3 set it directly in the views; picking the current value sends nothing.
import { DropdownMenu } from "@kobalte/core/dropdown-menu";
import { For, createSignal } from "solid-js";
import { priorityText } from "../../lib/todo";
import "./quick.css";

const CHOICES = [0, 1, 2, 3];

export function PriorityCell(props: { value: number; open?: boolean; onOpen?(): void; onClose?(): void; onPick(p: number): void }) {
  const [local, setLocal] = createSignal(false);
  const setOpen = (o: boolean) => {
    setLocal(o);
    if (o) props.onOpen?.();
    else props.onClose?.();
  };
  return (
    <DropdownMenu open={local() || !!props.open} onOpenChange={setOpen} placement="bottom-start" gutter={2} modal={false}>
      {/* data-p: a narrow card shows the level as one glyph (CSS) */}
      <DropdownMenu.Trigger class="quick-prio prio" title="priority" data-p={props.value}>
        <span class="prio-text">{priorityText(props.value)}</span>
      </DropdownMenu.Trigger>
      <DropdownMenu.Portal>
        <DropdownMenu.Content
          class="quick-pop"
          style={{ "min-width": "60px" }}
          onKeyDown={(e: KeyboardEvent) => {
            e.stopPropagation();
            if (e.key === "Escape") setOpen(false);
            else if (/^[0-3]$/.test(e.key)) {
              const p = Number(e.key);
              setOpen(false);
              if (p !== props.value) props.onPick(p);
            }
          }}
        >
          <For each={CHOICES}>
            {(p) => (
              <DropdownMenu.Item
                class="quick-item prio"
                classList={{ current: p === props.value }}
                onSelect={() => p !== props.value && props.onPick(p)}
              >
                <span class="dim">{p}</span>
                <span>{priorityText(p) || "—"}</span>
              </DropdownMenu.Item>
            )}
          </For>
        </DropdownMenu.Content>
      </DropdownMenu.Portal>
    </DropdownMenu>
  );
}

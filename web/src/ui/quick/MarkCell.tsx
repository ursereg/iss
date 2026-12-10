// The 11 px mark square; click (or the parent's `open`, key `m`) opens a menu of marks labelled by
// the workspace's column names. Picking the current mark sends nothing.
import { DropdownMenu } from "@kobalte/core/dropdown-menu";
import { For, createSignal } from "solid-js";
import "./quick.css";

export function MarkCell(props: {
  mark: string;
  marks: { mark: string; label: string }[];
  open?: boolean;
  onOpen?(): void;
  onClose?(): void;
  onPick(mark: string): void;
}) {
  const [local, setLocal] = createSignal(false);
  const setOpen = (o: boolean) => {
    setLocal(o);
    if (o) props.onOpen?.();
    else props.onClose?.();
  };
  return (
    <DropdownMenu open={local() || !!props.open} onOpenChange={setOpen} placement="bottom-start" gutter={2} modal={false}>
      <DropdownMenu.Trigger class="mark" title={props.marks.find((m) => m.mark === props.mark)?.label ?? `[${props.mark}]`}>
        {props.mark.trim()}
      </DropdownMenu.Trigger>
      <DropdownMenu.Portal>
        <DropdownMenu.Content
          class="quick-pop"
          onKeyDown={(e: KeyboardEvent) => {
            e.stopPropagation();
            if (e.key === "Escape") setOpen(false);
          }}
        >
          <For each={props.marks}>
            {(m) => (
              <DropdownMenu.Item
                class="quick-item"
                classList={{ current: m.mark === props.mark }}
                onSelect={() => m.mark !== props.mark && props.onPick(m.mark)}
              >
                <span class="mark">{m.mark.trim()}</span>
                <span>{m.label}</span>
              </DropdownMenu.Item>
            )}
          </For>
        </DropdownMenu.Content>
      </DropdownMenu.Portal>
    </DropdownMenu>
  );
}

// The 11 px mark square; click (or the parent's `open`, key `m`) opens a menu of marks labelled by
// the workspace's column names, beside the square so the rows below stay readable. Picking the current
// one sends nothing.
import { DropdownMenu } from "@kobalte/core/dropdown-menu";
import { For, createSignal } from "solid-js";
import { tip } from "../../lib/actions";
import type { MarkChoice } from "../../lib/views";
import "./quick.css";

export function MarkCell(props: {
  mark: string;
  marks: MarkChoice[];
  /** The issue's column; absent for a plain task, which has only its mark. */
  column?: string;
  /** Drawn dashed: the issue's column shares its mark with another (lib/views.ts dashedColumn). */
  dashed?: boolean;
  open?: boolean;
  onOpen?(): void;
  onClose?(): void;
  onPick(choice: MarkChoice): void;
}) {
  const [local, setLocal] = createSignal(false);
  const setOpen = (o: boolean) => {
    setLocal(o);
    if (o) props.onOpen?.();
    else props.onClose?.();
  };
  const current = (m: MarkChoice) => (props.column === undefined ? m.mark === props.mark : m.column === props.column);
  const title = () => {
    const now = props.column ?? props.marks.find(current)?.label;
    return tip(`${now ? `${now}: ` : ""}${props.column === undefined ? "mark" : "move to column"}`, "move");
  };
  return (
    <DropdownMenu open={local() || !!props.open} onOpenChange={setOpen} placement="right-start" gutter={4} modal={false}>
      <DropdownMenu.Trigger class="mark hit" classList={{ dashed: !!props.dashed }} title={title()}>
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
                classList={{ current: current(m) }}
                onSelect={() => !current(m) && props.onPick(m)}
              >
                <span class="mark" classList={{ dashed: !!m.dashed }}>
                  {m.mark.trim()}
                </span>
                <span>{m.label}</span>
              </DropdownMenu.Item>
            )}
          </For>
        </DropdownMenu.Content>
      </DropdownMenu.Portal>
    </DropdownMenu>
  );
}

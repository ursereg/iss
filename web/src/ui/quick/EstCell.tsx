// Estimate in place: shown `est:3h`, edited as text the server parses (`2h`, `1d 4h`); empty clears.
import { createSignal } from "solid-js";
import { InlineEdit } from "./InlineEdit";

export function EstCell(props: { value: string | null; open?: boolean; draft?: string; onOpen?(): void; onDraft?(v: string): void; onClose?(): void; onCommit(v: string): void }) {
  const [local, setLocal] = createSignal(false);
  const end = () => {
    setLocal(false);
    props.onClose?.();
  };
  return (
    <InlineEdit
      class="quick-est"
      value={props.value ?? ""}
      display={props.value ? `est:${props.value}` : undefined}
      textClass="dim"
      placeholder="2h"
      editing={local() || !!props.open}
      initial={props.draft}
      onStart={() => {
        setLocal(true);
        props.onOpen?.();
      }}
      onInput={props.onDraft}
      onCommit={(v) => {
        end();
        props.onCommit(v);
      }}
      onCancel={end}
    />
  );
}

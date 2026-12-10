// Estimate in place: shown `est:3h`, edited as text the server parses (`2h`, `1d 4h`); empty clears.
import { createSignal } from "solid-js";
import { InlineEdit } from "./InlineEdit";

export function EstCell(props: { value: string | null; open?: boolean; onClose?(): void; onCommit(v: string): void }) {
  const [local, setLocal] = createSignal(false);
  const end = () => {
    setLocal(false);
    props.onClose?.();
  };
  return (
    <InlineEdit
      value={props.value ?? ""}
      display={props.value ? `est:${props.value}` : undefined}
      textClass="dim"
      placeholder="2h"
      editing={local() || !!props.open}
      onStart={() => setLocal(true)}
      onCommit={(v) => {
        end();
        props.onCommit(v);
      }}
      onCancel={end}
    />
  );
}

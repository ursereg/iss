// Due date in place: shown `[YYYY-MM-DD]` dim, in --warn once past; edited as YYYY-MM-DD, empty clears.
import { createSignal } from "solid-js";
import { InlineEdit } from "./InlineEdit";

function today(): string {
  const d = new Date();
  const p = (n: number) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`;
}

export function DueCell(props: { value: string | null; open?: boolean; onClose?(): void; onCommit(v: string): void }) {
  const [local, setLocal] = createSignal(false);
  const end = () => {
    setLocal(false);
    props.onClose?.();
  };
  const past = () => !!props.value && props.value < today();
  return (
    <InlineEdit
      value={props.value ?? ""}
      display={props.value ? `[${props.value}]` : undefined}
      textClass={past() ? "prio" : "dim"}
      placeholder="YYYY-MM-DD"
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

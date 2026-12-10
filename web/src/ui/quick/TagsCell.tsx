// Tags in place: shown `#a #b`, edited as space-separated text (a leading `#` is fine).
import { createSignal } from "solid-js";
import { InlineEdit } from "./InlineEdit";

export function TagsCell(props: { tags: string[]; open?: boolean; onClose?(): void; onCommit(v: string): void }) {
  const [local, setLocal] = createSignal(false);
  const end = () => {
    setLocal(false);
    props.onClose?.();
  };
  return (
    <InlineEdit
      value={props.tags.join(" ")}
      display={props.tags.map((t) => `#${t}`).join(" ")}
      textClass="tag"
      placeholder="tags"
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

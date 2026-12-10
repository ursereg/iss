// Tags in place: shown `#a #b`, edited as space-separated text (a leading `#` is fine).
import { createSignal } from "solid-js";
import { InlineEdit } from "./InlineEdit";

export function TagsCell(props: { tags: string[]; open?: boolean; draft?: string; onOpen?(): void; onDraft?(v: string): void; onClose?(): void; onCommit(v: string): void }) {
  const [local, setLocal] = createSignal(false);
  const end = () => {
    setLocal(false);
    props.onClose?.();
  };
  return (
    <InlineEdit
      class="quick-tags"
      value={props.tags.join(" ")}
      display={props.tags.map((t) => `#${t}`).join(" ")}
      textClass="tag"
      placeholder="tags"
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

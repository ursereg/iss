// Tags in place: shown `#a #b`, edited as space-separated text (a leading `#` is fine).
// Not editing, the tags are coloured pills for `repo` (null: the colour most repos give).
import { For, Show, createSignal } from "solid-js";
import { useTagColor } from "../../state/tagColors";
import { TagPill } from "../TagPill";
import { InlineEdit } from "./InlineEdit";

export function TagsCell(props: { tags: string[]; repo?: string | null; open?: boolean; draft?: string; onOpen?(): void; onDraft?(v: string): void; onClose?(): void; onCommit(v: string): void }) {
  const [local, setLocal] = createSignal(false);
  const colorOf = useTagColor();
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
      view={
        <Show when={props.tags.length > 0}>
          <span class="tag-pills">
            {/* The space keeps the text `#a #b` (copying, text selectors); the flex gap spaces them. */}
            <For each={props.tags}>
              {(t, i) => (
                <>
                  {i() > 0 ? " " : ""}
                  <TagPill tag={t} repo={props.repo ?? null} colorOf={colorOf} />
                </>
              )}
            </For>
          </span>
        </Show>
      }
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

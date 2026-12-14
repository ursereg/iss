// Tags as space-separated text (a leading `#` is fine) with completion: a popup lists the `known`
// tags starting with the token under the caret (↑/↓ move, Tab/Enter accept, Escape closes it).
// With `flag`, tokens not in `known` are underlined in --warn ("not a label in GitLab"; stage 4
// Decision 9) and drawn in the field's text colour, not a pill colour. The text the user typed
// is kept as typed (a trailing space survives a re-render); a new `value` replaces it only when
// it names other tags.
import { For, Show, createEffect, createMemo, createSignal, on } from "solid-js";
import { useTagColor } from "../../state/tagColors";
import { TagPill, tagPillStyle } from "../TagPill";
import "./quick.css";

/** The token around `caret`: its start, end and text (without a leading `#`). */
export function tokenAt(text: string, caret: number): { start: number; end: number; word: string } {
  let start = caret;
  while (start > 0 && !/\s/.test(text[start - 1])) start--;
  let end = caret;
  while (end < text.length && !/\s/.test(text[end])) end++;
  return { start, end, word: text.slice(start, end).replace(/^#+/, "") };
}

function tagsOf(text: string): string[] {
  return text
    .split(/\s+/)
    .map((t) => t.replace(/^#+/, ""))
    .filter((t) => t !== "");
}

function sameTags(a: string, b: string): boolean {
  const x = tagsOf(a);
  const y = new Set(tagsOf(b));
  return x.length === y.size && x.every((t) => y.has(t));
}

export function TagInput(props: {
  id?: string;
  value: string;
  known: string[];
  flag: boolean;
  /** The issue's repo, for the tags' colours (null: the colour most repos give). */
  repo?: string | null;
  onInput(v: string): void;
  onCommit(): void;
}) {
  let input!: HTMLInputElement;
  const colorOf = useTagColor();
  const [text, setText] = createSignal(props.value);
  const [caret, setCaret] = createSignal(0);
  const [focused, setFocused] = createSignal(false);
  const [active, setActive] = createSignal(0);
  const [closed, setClosed] = createSignal(false);
  const [scroll, setScroll] = createSignal(0);

  createEffect(
    on(
      () => props.value,
      (v) => {
        if (!sameTags(v, input?.value ?? text())) {
          setText(v);
          if (input) input.value = v;
        }
      },
    ),
  );

  const known = createMemo(() => new Set(props.known));
  const token = createMemo(() => tokenAt(text(), caret()));
  const choices = createMemo(() => {
    const w = token().word.toLowerCase();
    if (!focused() || closed() || w === "") return [];
    const have = new Set(tagsOf(text()));
    return props.known
      .filter((k) => k.toLowerCase().startsWith(w) && k !== token().word && !have.has(k))
      .sort()
      .slice(0, 12);
  });
  const parts = createMemo(() => text().split(/(\s+)/));
  const unknown = createMemo(() => (props.flag ? tagsOf(text()).filter((t) => !known().has(t)) : []));

  const sync = () => {
    setText(input.value);
    setCaret(input.selectionStart ?? input.value.length);
    setScroll(input.scrollLeft);
  };

  const accept = (tag: string) => {
    const t = token();
    const v = text();
    const prefix = v.slice(t.start, t.end).match(/^#*/)?.[0] ?? "";
    const rest = v.slice(t.end).replace(/^\s*/, "");
    const next = `${v.slice(0, t.start)}${prefix}${tag} ${rest}`;
    const at = t.start + prefix.length + tag.length + 1;
    input.value = next;
    input.setSelectionRange(at, at);
    sync();
    props.onInput(next);
  };

  const onKeyDown = (e: KeyboardEvent) => {
    if (e.isComposing) return;
    const list = choices();
    if (list.length > 0) {
      if (e.key === "ArrowDown" || e.key === "ArrowUp") {
        const n = list.length;
        setActive((a) => (e.key === "ArrowDown" ? (a + 1) % n : (a - 1 + n) % n));
      } else if (e.key === "Tab" || e.key === "Enter") accept(list[Math.min(active(), list.length - 1)]);
      else if (e.key === "Escape") setClosed(true);
      else return;
      e.preventDefault();
      e.stopPropagation();
      return;
    }
    if (e.key === "Enter") {
      e.preventDefault();
      props.onCommit();
    }
  };

  return (
    <span class="tag-input">
      {/* Tag tokens carry their pill's colours here, without padding, so the caret stays aligned;
          the input's own text is transparent over them. */}
      <span class="tag-mirror" aria-hidden="true" style={{ "text-indent": `${-scroll()}px` }}>
        <For each={parts()}>
          {(p) => {
            const tag = () => p.replace(/^#+/, "");
            const isTag = () => p.trim() !== "" && tag() !== "";
            // Not a label yet: the field's own text colour, with the --warn underline.
            const isUnknown = () => props.flag && isTag() && unknown().includes(tag());
            return (
              <span
                class={isTag() ? "tag-token" : undefined}
                classList={{ "tag-unknown": isUnknown() }}
                data-tag={isTag() ? tag() : undefined}
                style={isTag() && !isUnknown() ? tagPillStyle(colorOf, tag(), props.repo ?? null) : undefined}
              >
                {p}
              </span>
            );
          }}
        </For>
      </span>
      <input
        ref={input}
        id={props.id}
        class="ctl tag-field"
        value={text()}
        placeholder="tags"
        spellcheck={false}
        autocomplete="off"
        title={unknown().length > 0 ? `not a label in GitLab: ${unknown().join(", ")}` : "tags (space-separated)"}
        onFocus={() => {
          setFocused(true);
          sync();
        }}
        onBlur={() => setFocused(false)}
        onInput={() => {
          sync();
          setClosed(false);
          setActive(0);
          props.onInput(input.value);
        }}
        onKeyUp={sync}
        onClick={sync}
        onScroll={sync}
        onKeyDown={onKeyDown}
      />
      <Show when={choices().length > 0}>
        <div class="quick-pop tag-pop" role="listbox">
          <For each={choices()}>
            {(c, i) => (
              <div
                role="option"
                aria-selected={i() === active()}
                class="quick-item"
                classList={{ active: i() === active() }}
                onMouseDown={(e) => {
                  e.preventDefault();
                  accept(c);
                }}
              >
                <TagPill tag={c} repo={props.repo ?? null} colorOf={colorOf} />
              </div>
            )}
          </For>
        </div>
      </Show>
    </span>
  );
}

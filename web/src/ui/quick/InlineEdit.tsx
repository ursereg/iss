// A text field in place of the text it edits. Enter or leaving the field commits, Escape cancels;
// an unchanged value is a cancel, so nothing is sent. No Save button, no modal (design anti-goals).
import { type JSX, Show, createEffect, createSignal } from "solid-js";
import "./quick.css";

export function InlineEdit(props: {
  value: string;
  editing: boolean;
  placeholder?: string;
  class?: string;
  /** Classes of the text when not editing. */
  textClass?: string;
  /** What is shown when not editing (default: the value, or the placeholder dim). */
  display?: string;
  /** Shown instead of `display` when not editing (same span, classes and click). */
  view?: JSX.Element;
  grow?: boolean;
  /** Text the field opens with instead of the value (a draft being re-applied). */
  initial?: string;
  onStart?(e: MouseEvent): void;
  /** Every keystroke's text, so a draft can outlive the field. */
  onInput?(v: string): void;
  onCommit(v: string): void;
  onCancel(): void;
}) {
  return (
    <Show
      when={props.editing}
      fallback={
        <span
          class={`quick-cell ${props.class ?? ""} ${props.textClass ?? ""}`}
          classList={{ empty: !props.value && !props.display }}
          onClick={(e) => props.onStart?.(e)}
        >
          {props.view ?? props.display ?? (props.value || "")}
        </span>
      }
    >
      <Field {...props} />
    </Show>
  );
}

function Field(props: {
  value: string;
  placeholder?: string;
  class?: string;
  grow?: boolean;
  initial?: string;
  onInput?(v: string): void;
  onCommit(v: string): void;
  onCancel(): void;
}) {
  const [text, setText] = createSignal(props.initial ?? props.value);
  let done = false;
  let el: HTMLInputElement | undefined;

  const finish = (commit: boolean) => {
    if (done) return;
    done = true;
    const v = text();
    if (commit && v !== props.value) props.onCommit(v);
    else props.onCancel();
  };

  createEffect(() => {
    el?.focus();
    el?.select();
  });

  return (
    <input
      ref={el}
      class={`ctl quick-input ${props.class ?? ""}`}
      classList={{ grow: !!props.grow }}
      value={text()}
      placeholder={props.placeholder}
      size={Math.max(4, text().length + 1)}
      onInput={(e) => {
        setText(e.currentTarget.value);
        props.onInput?.(e.currentTarget.value);
      }}
      onClick={(e) => e.stopPropagation()}
      onKeyDown={(e) => {
        if (e.isComposing) return;
        if (e.key === "Enter" || e.key === "Escape") {
          // Handled here: the app's Escape would blur, and blur commits.
          e.preventDefault();
          e.stopPropagation();
          finish(e.key === "Enter");
        }
      }}
      onBlur={() => finish(true)}
    />
  );
}

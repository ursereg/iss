// Pick a TODO heading (send to TODO, move a line to a heading). Type-ahead over the headings; a
// typed name no heading has is offered as `+ New heading "<name>"` and picked as that name — the
// caller makes the heading (data/actions ensureHeading) before writing under it.
import { newHeadingName } from "../../lib/todo";
import { Picker, type PickItem } from "./Picker";

/** The key of the `none` item: not a heading name (a heading is one line of visible text). */
const NONE = "\u0000none";

export function HeadingPicker(props: {
  headings: string[];
  open: boolean;
  /** The heading the line is under now: picking it changes nothing. */
  current?: string;
  /** The heading active on open (the last-used one); picking it sends there like any other. */
  initial?: string;
  /** A first item that picks no heading (`onNone`), labelled so. */
  none?: string;
  class?: string;
  /** Where the popover is mounted: see Picker. */
  mount?: Node;
  onPick(h: string): void;
  onNone?(): void;
  onClose(): void;
}) {
  const items = (): PickItem[] => [
    ...(props.none !== undefined ? [{ key: NONE, label: props.none }] : []),
    ...props.headings.map((h) => ({ key: h, label: h })),
  ];
  const create = (q: string): PickItem | null => {
    const name = newHeadingName(props.headings, q);
    return name === null ? null : { key: name, label: `+ New heading "${name}"` };
  };
  return (
    <Picker
      items={items()}
      open={props.open}
      current={props.current}
      initial={props.initial}
      typeahead
      placeholder="heading, or a new one"
      empty="no heading"
      create={create}
      class={props.class}
      mount={props.mount}
      onPick={(k) => (k === NONE ? props.onNone?.() : props.onPick(k))}
      onClose={props.onClose}
    />
  );
}

// Pick a TODO heading (send to TODO, move a line to a heading). Type-ahead over the headings.
import { Picker } from "./Picker";

export function HeadingPicker(props: {
  headings: string[];
  open: boolean;
  current?: string;
  onPick(h: string): void;
  onClose(): void;
}) {
  return (
    <Picker
      items={props.headings.map((h) => ({ key: h, label: h }))}
      open={props.open}
      current={props.current}
      typeahead
      placeholder="heading"
      empty="no heading"
      onPick={props.onPick}
      onClose={props.onClose}
    />
  );
}

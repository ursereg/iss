// Pick a board column (`m` in board and list) by its name, mark as the hint. Digits 1–9 pick,
// letters jump.
import type { ColumnView } from "../../api/types";
import { columnChoices } from "../../lib/views";
import { Picker } from "./Picker";

export function ColumnPicker(props: {
  columns: ColumnView[];
  current: string;
  open: boolean;
  onPick(c: string): void;
  onClose(): void;
}) {
  return (
    <Picker
      items={columnChoices(props.columns)}
      open={props.open}
      current={props.current}
      digits
      onPick={props.onPick}
      onClose={props.onClose}
    />
  );
}

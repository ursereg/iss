// Pick a board column (`m` in board and list). Digits 1–9 pick, letters jump.
import type { ColumnView } from "../../api/types";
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
      items={props.columns.map((c) => ({ key: c.name, label: c.label ?? c.name, hint: `[${c.mark}]` }))}
      open={props.open}
      current={props.current}
      digits
      onPick={props.onPick}
      onClose={props.onClose}
    />
  );
}

// Move a local issue to another local repo (row menu and editor): the local repos by
// workspace/project, the column change as the hint (Call 1).
import { createMemo } from "solid-js";
import type { ConfigView, IssueSummary } from "../../api/types";
import { moveChoices } from "../../lib/moveTarget";
import { Picker } from "./Picker";

export function MoveRepoPicker(props: {
  config: ConfigView;
  from: IssueSummary;
  open: boolean;
  onPick(key: string): void;
  onClose(): void;
}) {
  const items = createMemo(() => moveChoices(props.config, props.from));
  return (
    <Picker
      items={items()}
      open={props.open}
      typeahead
      placeholder="move to repo"
      empty="no other local repo"
      onPick={props.onPick}
      onClose={props.onClose}
    />
  );
}

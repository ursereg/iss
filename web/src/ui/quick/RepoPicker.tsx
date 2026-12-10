// Pick a repo (task into a local issue). Type-ahead over name and key.
import type { RepoView } from "../../api/types";
import { Picker } from "./Picker";

export function RepoPicker(props: { repos: RepoView[]; open: boolean; onPick(key: string): void; onClose(): void }) {
  return (
    <Picker
      items={props.repos.map((r) => ({ key: r.key, label: r.name, hint: r.key }))}
      open={props.open}
      typeahead
      placeholder="repo"
      empty="no repo"
      onPick={props.onPick}
      onClose={props.onClose}
    />
  );
}

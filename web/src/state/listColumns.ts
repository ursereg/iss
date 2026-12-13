// The List's optional columns, off by default, each remembered in its own localStorage key (`"1"`
// when shown, absent when hidden): the checklist column (checklists spec, Decision 12) and the
// assignee column (assignees spec).
import { createSignal, type Accessor } from "solid-js";

function optionalColumn(key: string): [Accessor<boolean>, (v: boolean) => void] {
  const load = (): boolean => {
    try {
      return typeof window !== "undefined" && window.localStorage.getItem(key) === "1";
    } catch {
      return false; // localStorage can throw when blocked
    }
  };
  const [shown, setShown] = createSignal(load());
  const set = (v: boolean): void => {
    setShown(v);
    try {
      if (typeof window === "undefined") return;
      if (v) window.localStorage.setItem(key, "1");
      else window.localStorage.removeItem(key);
    } catch {
      // not remembered; the signal still holds it for this page
    }
  };
  return [shown, set];
}

export const [showChecklistColumn, setShowChecklistColumn] = optionalColumn("iss.list.checklist.v1");
export const [showAssigneeColumn, setShowAssigneeColumn] = optionalColumn("iss.list.assignee.v1");

// Ctrl+Z (Decision 12): undo the newest own operation. "Own" is origin `app`, not an undo and not
// already undone. If that one can't be undone the user is told why and nothing older is touched
// (Review Focus 5): falling back would undo something the user didn't mean.
import type { QueryClient } from "@tanstack/query-core";
import * as api from "../api/client";
import type { LogEntryView } from "../api/types";
import { undoEntry } from "./mutations";
import { notify } from "./notices";

const WINDOW = 200;
const NONE = `Nothing of yours to undo in the last ${WINDOW} operations`;

/** `entries` newest first. The picked entry is returned even when it is not undoable. */
export function pickUndo(entries: LogEntryView[]): { entry: LogEntryView } | { none: string } {
  const undone = new Set(entries.flatMap((e) => (e.undoes ? [e.undoes] : [])));
  const entry = entries.find(
    (e) => e.origin === "app" && e.kind !== "undo" && !undone.has(e.id) && e.undo_refusal !== "already undone",
  );
  return entry ? { entry } : { none: NONE };
}

export async function undoLast(qc: QueryClient): Promise<void> {
  let entries: LogEntryView[];
  try {
    entries = (await api.getLog({ filter: "all", limit: WINDOW })).entries;
  } catch (e) {
    notify(e instanceof Error ? e.message : String(e), "error");
    return;
  }
  const pick = pickUndo(entries);
  if ("none" in pick) {
    notify(pick.none);
    return;
  }
  if (pick.entry.undoable === false) {
    notify("Can't undo: " + (pick.entry.undo_refusal ?? "not undoable"), "error");
    return;
  }
  await undoEntry(qc, pick.entry.id);
}

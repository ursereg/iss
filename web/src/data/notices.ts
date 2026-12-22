// Notices (the slot at the right of the top bar): short messages that expire after 8 s, some with
// an action (Undo).
import { createSignal } from "solid-js";

export interface Notice {
  id: number;
  text: string;
  kind: "info" | "error";
  action?: NoticeAction;
}

export interface NoticeAction {
  label: string;
  run(): void;
}

const TTL_MS = 8000;
const [list, setList] = createSignal<Notice[]>([]);
let nextId = 1;

export const notices = list;

/** `action` runs at most once and takes its notice away. */
export function notify(text: string, kind: "info" | "error" = "info", action?: NoticeAction): void {
  const id = nextId++;
  let done = false;
  const once = action && {
    label: action.label,
    run: () => {
      if (done) return;
      done = true;
      dismiss(id);
      action.run();
    },
  };
  setList((l) => [...l, { id, text, kind, ...(once ? { action: once } : {}) }]);
  setTimeout(() => dismiss(id), TTL_MS);
}

export function dismiss(id: number): void {
  setList((l) => l.filter((n) => n.id !== id));
}

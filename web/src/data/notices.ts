// Status-line notices: short messages that expire after 8 s.
import { createSignal } from "solid-js";

export interface Notice {
  id: number;
  text: string;
  kind: "info" | "error";
}

const TTL_MS = 8000;
const [list, setList] = createSignal<Notice[]>([]);
let nextId = 1;

export const notices = list;

export function notify(text: string, kind: "info" | "error" = "info"): void {
  const id = nextId++;
  setList((l) => [...l, { id, text, kind }]);
  setTimeout(() => dismiss(id), TTL_MS);
}

export function dismiss(id: number): void {
  setList((l) => l.filter((n) => n.id !== id));
}

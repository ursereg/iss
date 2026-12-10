// Typed drag data over pragmatic-drag-and-drop (Decision 1).
export type DragData = { type: "tab"; tabId: string } | { type: "issue"; address: string } | { type: "todo-line"; index: number };

const KEY = "iss-drag";

export function dragData(d: DragData): Record<string, unknown> {
  return { [KEY]: d };
}

export function readDrag(source: { data: Record<string | symbol, unknown> }): DragData | null {
  const d = source.data[KEY] as Record<string, unknown> | undefined;
  if (typeof d !== "object" || d === null) return null;
  if (d.type === "tab" && typeof d.tabId === "string") return { type: "tab", tabId: d.tabId };
  if (d.type === "issue" && typeof d.address === "string") return { type: "issue", address: d.address };
  if (d.type === "todo-line" && typeof d.index === "number") return { type: "todo-line", index: d.index };
  return null;
}

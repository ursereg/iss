// Selection set helpers for List mode and the TODO (design 2.5 checkboxes).

export function toggle(sel: ReadonlySet<string>, id: string): Set<string> {
  const out = new Set(sel);
  if (out.has(id)) out.delete(id);
  else out.add(id);
  return out;
}

/** Adds every id between `anchor` and `to` (both included) in `order`; without a usable anchor adds `to` alone. */
export function range(sel: ReadonlySet<string>, order: string[], anchor: string | null, to: string): Set<string> {
  const out = new Set(sel);
  const a = anchor === null ? -1 : order.indexOf(anchor);
  const b = order.indexOf(to);
  if (a < 0 || b < 0) {
    out.add(to);
    return out;
  }
  for (let i = Math.min(a, b); i <= Math.max(a, b); i++) out.add(order[i]);
  return out;
}

export function all(order: string[]): Set<string> {
  return new Set(order);
}

/** The ids with renamed addresses replaced (`renamed` events); others are kept as they are. */
export function renameIds(ids: ReadonlySet<string>, map: Record<string, string>): Set<string> {
  const out = new Set<string>();
  for (const id of ids) out.add(Object.hasOwn(map, id) ? map[id] : id);
  return out;
}

// The app's tag colour resolver (usability Task 13): `buildTagColors` over the config's repos, in
// config order (workspaces → projects → repos, first occurrence of a key), rebuilt when the
// config is refetched (a sync that changes label colours raises a `config` event).
import { createMemo } from "solid-js";
import type { ConfigView } from "../api/types";
import { useConfig } from "../data/queries";
import { type RepoColors, type TagColor, type TagColorIndex, buildTagColors, resolveTagColor } from "../lib/tagColor";

// One index per config answer, shared by every caller.
const built = new WeakMap<ConfigView, TagColorIndex>();
const EMPTY = buildTagColors([]);

export function tagColorIndex(config: ConfigView | undefined): TagColorIndex {
  if (!config) return EMPTY;
  let ix = built.get(config);
  if (!ix) {
    const seen = new Set<string>();
    const repos: RepoColors[] = [];
    for (const w of config.workspaces)
      for (const p of w.projects)
        for (const r of p.repos) {
          if (seen.has(r.key)) continue;
          seen.add(r.key);
          repos.push(r);
        }
    ix = buildTagColors(repos);
    built.set(config, ix);
  }
  return ix;
}

export type TagColorOf = (tag: string, repo: string | null) => TagColor;

export function useTagColor(): TagColorOf {
  const config = useConfig();
  const ix = createMemo(() => tagColorIndex(config.data));
  return (tag, repo) => resolveTagColor(ix(), tag, repo);
}

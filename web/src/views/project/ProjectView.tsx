// Project view (design 2.5): header with scope, Board/List, closed recent/all and the count; the
// issues in scope, closed ones only when recent (unless "all"), narrowed by the tab's filter.
// Scope "all" is also the search view (design 2.6, stage 4 Decision 19): with search text the
// candidates are the server's hits (closed ones included), List mode only, snippets as notes.
import { createMemo, For, Show } from "solid-js";
import { useConfig, useIssueMap, useIssues, useSearch } from "../../data/queries";
import { usernamesOf } from "../../lib/assignee";
import { parseFilter, matches, subjectOfSummary } from "../../lib/filter";
import { closeTab, replaceView, type Tab } from "../../lib/layout";
import { boardColumns, inScope, scopeExists, viewTitle, type View } from "../../lib/views";
import { layoutStore } from "../../state/layoutStore";
import { hitNote, searchText, setSearchText } from "../../state/searchStore";
import { FilterBox, FilterProblems } from "../FilterBox";
import { BoardMode } from "./BoardMode";
import { ListMode } from "./ListMode";

type ProjectViewT = Extract<View, { kind: "project" }>;

export function ProjectView(props: { tab: Tab; focused: boolean }) {
  const config = useConfig();
  const issues = useIssues();
  const issueMap = useIssueMap();

  const view = () => props.tab.view as ProjectViewT;
  const columns = createMemo(() => (config.data ? boardColumns(view().scope, config.data) : null));
  const isAll = () => view().scope.kind === "all";
  const query = () => (isAll() ? searchText(props.tab.id).trim() : "");
  const searching = () => query() !== "";
  const search = useSearch(query);
  const hits = createMemo(() => (searching() ? search.data : undefined));
  const notes = createMemo(() => new Map((hits()?.hits ?? []).map((h) => [h.address, hitNote(h)])));
  const board = () => view().mode === "board" && columns() !== null && !searching();
  const title = createMemo(() => {
    if (!config.data) return "";
    const t = viewTitle(view(), config.data, issueMap());
    const suffix = ` ${view().mode}`;
    return t.endsWith(suffix) ? t.slice(0, -suffix.length) : t;
  });

  const candidates = createMemo(() => {
    if (searching()) {
      const n = notes();
      return (issues.data?.issues ?? []).filter((s) => n.has(s.address));
    }
    const all = view().closed === "all";
    const scope = view().scope;
    return (issues.data?.issues ?? []).filter((s) => inScope(s, scope) && (all || s.recent));
  });
  const filter = createMemo(() => parseFilter(props.tab.filter));
  const shown = createMemo(() => {
    const f = filter();
    if (f.terms.length === 0) return candidates();
    const names = usernamesOf(config.data);
    return candidates().filter((s) => matches(f, subjectOfSummary(s, names)));
  });

  const set = (patch: Partial<ProjectViewT>) =>
    layoutStore.update((l) => replaceView(l, props.tab.id, { ...view(), ...patch }));

  // A scope the config lacks may be a transient gap (a file mid-save): the tab stays, says so, and
  // the user closes it.
  const missing = () => !!config.data && !config.data.error && !scopeExists(view().scope, config.data);

  return (
    <Show
      when={!missing()}
      fallback={
        <div class="view project-view">
          <div class="view-empty dim scope-missing">
            {title() || "This view"}: scope not found in config.{" "}
            <button class="ctl" onClick={() => layoutStore.update((l) => closeTab(l, props.tab.id))}>
              Close tab
            </button>
          </div>
        </div>
      }
    >
    <div class="view project-view">
      <div class="view-head">
        <span class="view-title">{title()}</span>
        <span class="seg">
          <button
            class="ctl"
            aria-pressed={board()}
            disabled={searching() || (config.data !== undefined && columns() === null)}
            title={
              searching()
                ? "Search results: List mode only"
                : columns() === null
                  ? "These workspaces have different board columns: List mode only"
                  : "Board (columns)"
            }
            onClick={() => set({ mode: "board" })}
          >
            Board
          </button>
          <button class="ctl" aria-pressed={!board()} title="List" onClick={() => set({ mode: "list" })}>
            List
          </button>
        </span>
        <Show
          when={!searching()}
          fallback={
            <span class="search-shown">
              search: <b>{query()}</b>{" "}
              <span class="dim search-hits">
                <Show when={hits()} fallback={search.isFetching ? "searching…" : ""}>
                  {(r) => `${r().truncated ? "first " : ""}${r().hits.length} hits`}
                </Show>
              </span>
              <button
                class="ctl"
                title="Clear the search: show all issues"
                aria-label="Clear the search"
                onClick={() => setSearchText(props.tab.id, "")}
              >
                ×
              </button>
            </span>
          }
        >
          <span class="closed-choice" role="group" aria-label="Closed issues shown">
            <span class="dim">show closed:</span>{" "}
            <span class="seg">
              <For each={["recent", "all"] as const}>
                {(c) => (
                  <button
                    class="ctl"
                    aria-pressed={view().closed === c}
                    title={c === "recent" ? "Closed issues: only the recently closed" : "Closed issues: all"}
                    onClick={() => set({ closed: c })}
                  >
                    {c}
                  </button>
                )}
              </For>
            </span>
          </span>
        </Show>
        <FilterBox tab={props.tab} />
        <span class="dim count">
          {shown().length} of {candidates().length}
        </span>
      </div>
      <FilterProblems tab={props.tab} />
      <div class="view-body">
        <Show
          when={board()}
          fallback={
            <ListMode
              tab={props.tab}
              focused={props.focused}
              issues={shown()}
              note={searching() ? (a) => notes().get(a) : undefined}
            />
          }
        >
          <BoardMode tab={props.tab} focused={props.focused} issues={shown()} columns={columns() ?? []} />
        </Show>
      </div>
    </div>
    </Show>
  );
}

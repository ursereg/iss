// Project view (design 2.5): header with scope, Board/List, closed recent/all and the count; the
// issues in scope, closed ones only when recent (unless "all"), narrowed by the tab's filter.
import { createMemo, Show } from "solid-js";
import { useConfig, useIssueMap, useIssues } from "../../data/queries";
import { parseFilter, matches, subjectOfSummary } from "../../lib/filter";
import { closeTab, replaceView, type Tab } from "../../lib/layout";
import { boardColumns, inScope, scopeExists, viewTitle, type View } from "../../lib/views";
import { layoutStore } from "../../state/layoutStore";
import { BoardMode } from "./BoardMode";
import { ListMode } from "./ListMode";

type ProjectViewT = Extract<View, { kind: "project" }>;

export function ProjectView(props: { tab: Tab; focused: boolean }) {
  const config = useConfig();
  const issues = useIssues();
  const issueMap = useIssueMap();

  const view = () => props.tab.view as ProjectViewT;
  const columns = createMemo(() => (config.data ? boardColumns(view().scope, config.data) : null));
  const board = () => view().mode === "board" && columns() !== null;
  const title = createMemo(() => {
    if (!config.data) return "";
    const t = viewTitle(view(), config.data, issueMap());
    const suffix = ` ${view().mode}`;
    return t.endsWith(suffix) ? t.slice(0, -suffix.length) : t;
  });

  const candidates = createMemo(() => {
    const all = view().closed === "all";
    const scope = view().scope;
    return (issues.data?.issues ?? []).filter((s) => inScope(s, scope) && (all || s.recent));
  });
  const filter = createMemo(() => parseFilter(props.tab.filter));
  const shown = createMemo(() => {
    const f = filter();
    if (f.terms.length === 0) return candidates();
    return candidates().filter((s) => matches(f, subjectOfSummary(s)));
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
            disabled={config.data !== undefined && columns() === null}
            title={columns() === null ? "These workspaces have different board columns: List mode only" : "Board (columns)"}
            onClick={() => set({ mode: "board" })}
          >
            Board
          </button>
          <button class="ctl" aria-pressed={!board()} title="List" onClick={() => set({ mode: "list" })}>
            List
          </button>
        </span>
        <button
          class="ctl"
          title="Closed issues: recently closed only, or all"
          onClick={() => set({ closed: view().closed === "all" ? "recent" : "all" })}
        >
          closed: {view().closed}
        </button>
        <span class="dim count">
          {shown().length} of {candidates().length}
        </span>
      </div>
      <div class="view-body">
        <Show
          when={board()}
          fallback={<ListMode tab={props.tab} focused={props.focused} issues={shown()} />}
        >
          <BoardMode tab={props.tab} focused={props.focused} issues={shown()} columns={columns() ?? []} />
        </Show>
      </div>
    </div>
    </Show>
  );
}

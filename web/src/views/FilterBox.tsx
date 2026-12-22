// A view's filter (key `/`): the input in the view's header, beside the count, and under it what is
// wrong with the tokens it can't read. The text is kept per tab, in the layout.
import { createMemo, For, Show } from "solid-js";
import { FILTER_HELP, parseFilter } from "../lib/filter";
import { setFilter, type Tab } from "../lib/layout";
import { layoutStore } from "../state/layoutStore";

export const filterId = (tabId: string): string => `filter-${tabId}`;

export function FilterBox(props: { tab: Tab }) {
  const bad = createMemo(() => parseFilter(props.tab.filter).bad.length > 0);
  return (
    <input
      id={filterId(props.tab.id)}
      class="ctl filter"
      classList={{ bad: bad() }}
      type="search"
      placeholder="filter…  (/)"
      autocomplete="off"
      spellcheck={false}
      aria-label="Filter this view"
      aria-invalid={bad()}
      aria-describedby={bad() ? `${filterId(props.tab.id)}-bad` : undefined}
      title={FILTER_HELP}
      value={props.tab.filter}
      onInput={(e) => {
        const text = e.currentTarget.value;
        layoutStore.update((l) => setFilter(l, props.tab.id, text));
      }}
    />
  );
}

export function FilterProblems(props: { tab: Tab }) {
  const bad = createMemo(() => parseFilter(props.tab.filter).bad);
  return (
    <Show when={bad().length > 0}>
      <div id={`${filterId(props.tab.id)}-bad`} class="filter-problems" role="status">
        <For each={bad()}>
          {(b) => (
            <span>
              <b>{b.token}</b>: {b.reason}
            </span>
          )}
        </For>
      </div>
    </Show>
  );
}

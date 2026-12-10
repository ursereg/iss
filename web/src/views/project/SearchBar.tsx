// The search box of the all-issues list (design 2.6, stage 4 Decision 19): full-text search over
// titles, descriptions and comments, done by the server. Typing reaches the store after 250 ms.
import { onCleanup, Show } from "solid-js";
import type { SearchResponse } from "../../api/types";
import { debounce } from "../../lib/editorDraft";
import { searchText, setSearchText } from "../../state/searchStore";

export function SearchBar(props: { tabId: string; result?: SearchResponse; loading?: boolean }) {
  let input!: HTMLInputElement;
  const push = debounce(250, () => setSearchText(props.tabId, input.value));
  onCleanup(() => push.flush());

  return (
    <>
      <input
        ref={input}
        id={`search-${props.tabId}`}
        class="ctl search-box"
        type="search"
        placeholder="search titles, descriptions, comments"
        aria-label="Search"
        value={searchText(props.tabId)}
        style={{ width: "260px" }}
        onInput={() => push.call()}
        onKeyDown={(e) => {
          if (e.key === "Enter") push.flush();
        }}
      />
      <Show when={searchText(props.tabId).trim() !== ""}>
        <span class="dim search-hits">
          <Show when={props.result} fallback={props.loading ? "searching…" : ""}>
            {(r) => (
              <>
                {r().hits.length} hits
                <Show when={r().truncated}>, first {r().hits.length}</Show>
              </>
            )}
          </Show>
        </span>
      </Show>
    </>
  );
}

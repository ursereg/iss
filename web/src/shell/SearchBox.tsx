// The top bar's one find box (keys `g` and `F`): full-text search over titles, descriptions and
// comments, done by the server, with the results listed live under the box. An exact short ref,
// address, file path or GitLab URL opens its issue on Enter; other text opens all its hits as the
// all-issues list, where they can be filtered, sorted and edited in bulk. ↑/↓ pick a result.
import { useQueryClient } from "@tanstack/solid-query";
import { createMemo, createSignal, For, onCleanup, Show } from "solid-js";
import * as api from "../api/client";
import { notify } from "../data/notices";
import { qk, useIssueMap, useIssues, useSearch } from "../data/queries";
import { debounce } from "../lib/editorDraft";
import { looksLikeRef, refMatches } from "../lib/find";
import { tip } from "../lib/actions";
import { focusedTab, openView, setFilter } from "../lib/layout";
import type { View } from "../lib/views";
import { layoutStore } from "../state/layoutStore";
import { hitNote, setSearchText } from "../state/searchStore";

const ALL_ISSUES: View = { kind: "project", scope: { kind: "all" }, mode: "list", closed: "recent" };
const MAX_REFS = 5;
const MAX_HITS = 8;

type Item = { kind: "issue"; address: string; ref: string; title: string; note?: string } | { kind: "all"; label: string };

export function SearchBox() {
  const qc = useQueryClient();
  const issues = useIssues();
  const issueMap = useIssueMap();
  const [text, setText] = createSignal("");
  const [query, setQuery] = createSignal("");
  const [open, setOpen] = createSignal(false);
  const [active, setActive] = createSignal(-1);
  /** Several issues fit the ref that was entered. */
  const [candidates, setCandidates] = createSignal<string[]>([]);
  /** What Enter found out: nothing fits. */
  const [none, setNone] = createSignal<string | null>(null);
  let input!: HTMLInputElement;

  const push = debounce(250, () => setQuery(input.value.trim()));
  onCleanup(() => push.cancel());
  const result = useSearch(() => (open() ? query() : ""));

  const issueItem = (address: string, note?: string): Item => {
    const s = issueMap().get(address);
    return { kind: "issue", address, ref: s?.short_ref ?? address, title: s?.title ?? "", note };
  };
  const items = createMemo<Item[]>(() => {
    if (candidates().length > 0) return candidates().map((a) => ({ ...(issueItem(a) as Item & { kind: "issue" }), ref: a }));
    const refs = refMatches(text().trim(), issues.data?.issues ?? [], MAX_REFS).map((s) => s.address);
    const hits = query() === text().trim() ? (result.data?.hits ?? []) : [];
    const found = hits.filter((h) => !refs.includes(h.address)).slice(0, MAX_HITS);
    const out = [...refs.map((a) => issueItem(a)), ...found.map((h) => issueItem(h.address, hitNote(h)))];
    if (hits.length > 0) {
      const n = `${hits.length}${result.data?.truncated ? "+" : ""}`;
      out.push({ kind: "all", label: `List all ${n} ${hits.length === 1 ? "result" : "results"}` });
    }
    return out;
  });
  const message = () => {
    if (none() !== null) return none();
    if (items().length > 0) return null;
    if (query() !== text().trim() || result.isFetching) return "searching…";
    return result.isError ? `The search failed: ${result.error?.message ?? "no answer"}` : `No issue matches “${text().trim()}”`;
  };
  const shown = () => open() && text().trim() !== "";

  const reset = () => {
    push.cancel();
    setText("");
    setQuery("");
    setOpen(false);
    setActive(-1);
    setCandidates([]);
    setNone(null);
  };
  const leave = () => {
    reset();
    input.blur();
  };
  const openIssue = (address: string) => {
    leave();
    layoutStore.update((l) => openView(l, { kind: "issue", address }));
  };
  const listAll = (q: string) => {
    leave();
    layoutStore.update((l) => openView(l, ALL_ISSUES));
    const t = focusedTab(layoutStore.layout());
    if (!t) return;
    // An all-issues tab already open may still be filtered: "all" the hits means all.
    layoutStore.update((l) => setFilter(l, t.id, ""));
    setSearchText(t.id, q);
  };
  const choose = (it: Item) => (it.kind === "issue" ? openIssue(it.address) : listAll(text().trim()));

  // Only the last Enter counts, and only while the box is in use: typing on, leaving the box or
  // another Enter makes an answer still on its way stale.
  let asked = 0;
  const forget = () => void asked++;
  const enter = async () => {
    const picked = items()[active()];
    if (picked) return choose(picked);
    const q = text().trim();
    if (q === "") return;
    const mine = ++asked;
    const stale = () => asked !== mine;
    try {
      if (looksLikeRef(q)) {
        const r = await api.resolve(q).catch((e: unknown) => {
          if (e instanceof api.ApiError && e.status === 404) return null;
          throw e;
        });
        if (stale()) return;
        if (r?.address) return openIssue(r.address);
        if (r?.candidates.length === 1) return openIssue(r.candidates[0]);
        if (r && r.candidates.length > 1) return void setCandidates(r.candidates);
      }
      const found = await qc.fetchQuery({ queryKey: qk.search(q), queryFn: () => api.search(q) });
      if (stale()) return;
      if (found.hits.length > 0) listAll(q);
      else setNone(looksLikeRef(q) ? `No issue ${q}` : `No issue matches “${q}”`);
    } catch (e) {
      if (!stale()) notify(e instanceof Error ? e.message : String(e), "error");
    }
  };

  const onKeyDown = (e: KeyboardEvent) => {
    if (e.isComposing) return;
    const n = items().length;
    if (e.key === "Enter" && !e.ctrlKey && !e.altKey) void enter();
    else if (e.key === "Escape") leave();
    else if (e.key === "ArrowDown") setActive((a) => (n ? (a + 1) % n : -1));
    else if (e.key === "ArrowUp") setActive((a) => (n ? (a <= 0 ? n - 1 : a - 1) : -1));
    else return;
    e.preventDefault();
  };

  return (
    <span
      class="find"
      onFocusOut={() => {
        setOpen(false);
        // Switching to another window is not leaving the box: it stays the page's active element.
        if (document.activeElement !== input) forget();
      }}
    >
      <input
        ref={input}
        id="search"
        class="ctl"
        type="search"
        placeholder="find: text, api#12, URL  (g)"
        autocomplete="off"
        spellcheck={false}
        role="combobox"
        aria-expanded={shown()}
        aria-controls="search-results"
        aria-activedescendant={active() >= 0 ? `search-item-${active()}` : undefined}
        aria-label="Find an issue"
        title={tip("Find an issue: text in titles, descriptions and comments, or a ref, address or GitLab URL", "search")}
        value={text()}
        onFocus={() => setOpen(true)}
        onInput={(e) => {
          forget();
          setText(e.currentTarget.value);
          setOpen(true);
          setActive(-1);
          setCandidates([]);
          setNone(null);
          push.call();
        }}
        onKeyDown={onKeyDown}
      />
      <Show when={shown()}>
        {/* The box keeps the focus while the mouse picks. */}
        <div id="search-results" class="kmenu find-results" role="listbox" aria-label="Results" onMouseDown={(e) => e.preventDefault()}>
          <Show when={message()}>
            {(m) => (
              <div class="kmenu-label find-message" role="status">
                {m()}
              </div>
            )}
          </Show>
          <For each={items()}>
            {(it, i) => (
              <div
                id={`search-item-${i()}`}
                class="kmenu-item"
                classList={{ active: active() === i(), "find-all": it.kind === "all" }}
                role="option"
                aria-selected={active() === i()}
                onClick={() => choose(it)}
              >
                {it.kind === "all" ? (
                  it.label
                ) : (
                  <>
                    <span class="ref">{it.ref}</span>
                    <span class="find-title">{it.title}</span>
                    <Show when={it.note}>
                      <span class="dim find-note">{it.note}</span>
                    </Show>
                  </>
                )}
              </div>
            )}
          </For>
        </div>
      </Show>
    </span>
  );
}

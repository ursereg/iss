// The editor of one issue tab (design 2.5 Issue editor; stage 4 Decisions 3–5). The state is the
// pure `editorDraft` machine, kept per tab in `editorStore`; this hook feeds it the issue query
// and runs every write through one `SaveQueue`. Each job builds its request when it runs, so it
// carries the revision of the previous response (Review Focus 3). While a write is in flight the
// query's data is not applied (the write's own answer would read as an outside change and drop
// the typed text); it is applied after the answer.
import { useQueryClient } from "@tanstack/solid-query";
import { createEffect, createSignal, on, onCleanup, untrack } from "solid-js";
import type { EditRequest, IssueFull, IssueResponse } from "../../api/types";
import { editIssue, notifyUndoable, type Result } from "../../data/mutations";
import { useIssue, useIssueMap } from "../../data/queries";
import {
  DESCRIPTION_PAUSE_MS,
  SaveQueue,
  choose as chooseDraft,
  debounce,
  edit as editDraft,
  incoming,
  initEditor,
  leave as leaveDraft,
  refused,
  renamed,
  revertRequest,
  saveRequest,
  saved,
  valueOf,
  type Clash,
  type EditField,
  type EditorState,
  type Value,
} from "../../lib/editorDraft";
import type { Tab } from "../../lib/layout";
import { getEditor, setEditor } from "../../state/editorStore";

export interface Editor {
  tabId: string;
  address(): string;
  issue(): IssueFull | undefined;
  value(f: EditField): Value;
  clash(f: EditField): Clash | undefined;
  edit(f: EditField, v: Value): void;
  leave(f: EditField): void;
  commit(f: EditField, v: Value): void;
  choose(f: EditField, pick: "mine" | "theirs"): void;
  toggleClosed(): void;
  revert(field: string): void;
  comment(text: string): Promise<boolean>;
  busy(): boolean;
}

/** The issue query's state, for the tab's loading and "no longer exists" states. */
export interface EditorQuery {
  loading(): boolean;
  gone(): boolean;
}

function currentOf409(r: Result<IssueResponse>): IssueFull | null {
  if (r.ok || r.error.status !== 409) return null;
  const b = r.error.body;
  return b && "issue" in b ? (b.issue ?? null) : null;
}

export function useEditor(tab: () => Tab): Editor & EditorQuery {
  const qc = useQueryClient();
  const tabId = untrack(tab).id;
  const address = () => {
    const v = tab().view;
    return v.kind === "issue" ? v.address : "";
  };
  const query = useIssue(() => address() || null);
  const map = useIssueMap();
  const state = () => getEditor(tabId);
  const set = (s: EditorState) => setEditor(tabId, s);

  const queue = new SaveQueue();
  const [inflight, setInflight] = createSignal(0);

  /** Applies the query's data unless a write is in flight. */
  const follow = () => {
    if (untrack(inflight) > 0) return;
    const data = untrack(() => query.data);
    if (!data || data.address !== untrack(address)) return;
    const s = untrack(state);
    if (!s) return set(initEditor(data));
    const at = s.address !== data.address ? renamed(s, data.address) : s;
    if (data.revision !== at.revision) return set(incoming(at, data));
    // A write answered without the issue: the revision moved on, the issue follows here.
    if (at.issue.revision !== data.revision) return set({ ...at, issue: data });
    if (at !== s) set(at);
  };

  createEffect(on(() => query.data, follow));

  // The address follows the tab (`renamed` while the editor lives).
  createEffect(
    on(address, (a) => {
      const s = untrack(state);
      if (a && s && s.address !== a) set(renamed(s, a));
    }),
  );

  // The full issue is refetched by `issues` events; this catches a summary that moved on anyway.
  createEffect(
    on(
      () => map().get(address())?.revision,
      (rev) => {
        if (rev && query.data && query.data.revision !== rev && !query.isFetching) void query.refetch();
      },
    ),
  );

  /** One queued write: `build` runs when the job runs; `apply` folds the answer in. */
  const write = (
    field: EditField | null,
    build: (s: EditorState) => EditRequest | null,
    apply: (s: EditorState, res: IssueResponse) => EditorState,
    retryWhen?: (s: EditorState) => boolean,
  ): Promise<boolean> =>
    queue.run(async () => {
      setInflight((n) => n + 1);
      try {
        for (let attempt = 0; attempt < 2; attempt++) {
          const s = state();
          if (!s) return false;
          const req = build(s);
          if (!req) return true;
          const r = await editIssue(qc, req);
          const cur = state() ?? s;
          if (r.ok) {
            const next = apply(cur, r.value);
            set(r.value.issue ? renamed(next, r.value.issue.address) : next);
            return true;
          }
          const current = currentOf409(r);
          if (!current) return false; // the draft stays; the notice is shown
          const after = field ? refused(cur, field, current) : incoming(cur, current);
          set(after);
          // Decision 4: sent once more only when the field itself didn't move on disk.
          if (!retryWhen?.(after)) return false;
        }
        return false;
      } finally {
        setInflight((n) => n - 1);
        follow();
      }
    });

  const save = (f: EditField) => {
    let sent: Value = null; // the text the request carried, for `saved`
    return write(
      f,
      (s) => {
        sent = s.drafts[f]?.text ?? null;
        return saveRequest(s, f);
      },
      (s, res) => saved(s, f, res, sent),
      (s) => !s.clashes[f],
    );
  };

  /** Writes `f` and then drops its draft if the file now holds it. */
  const saveAndLeave = (f: EditField) =>
    void save(f).then(() => {
      const s = state();
      if (s) set(leaveDraft(s, f));
    });

  const answer = (s: EditorState, res: IssueResponse): EditorState =>
    res.issue ? incoming(s, res.issue) : { ...s, revision: res.revision };

  const pause = debounce(DESCRIPTION_PAUSE_MS, () => void save("description"));
  // Closing the tab (or switching away: inactive tabs unmount) writes every field still typed,
  // not only the description: a closed tab's input may never see its blur.
  onCleanup(() => {
    pause.cancel();
    for (const f of Object.keys(untrack(state)?.drafts ?? {}) as EditField[]) saveAndLeave(f);
  });

  const ed: Editor & EditorQuery = {
    tabId,
    address: () => state()?.address ?? address(),
    issue: () => state()?.issue,
    value(f) {
      const s = state();
      if (!s) return null;
      const d = s.drafts[f];
      return d ? d.text : valueOf(s.issue, f);
    },
    clash: (f) => state()?.clashes[f],
    edit(f, v) {
      const s = state();
      if (!s) return;
      set(editDraft(s, f, v));
      if (f === "description") pause.call();
    },
    leave(f) {
      if (f === "description") pause.cancel();
      saveAndLeave(f);
    },
    commit(f, v) {
      ed.edit(f, v);
      ed.leave(f);
    },
    choose(f, pick) {
      const s = state();
      if (!s) return;
      set(chooseDraft(s, f, pick));
      if (pick === "mine") void save(f);
    },
    toggleClosed() {
      void write(
        null,
        (s) => ({
          address: s.address,
          revision: s.revision,
          changes: { closed: !s.issue.closed },
          add_tags: [],
          remove_tags: [],
        }),
        (s, res) => {
          if (res.issue) notifyUndoable(qc, `${res.issue.closed ? "closed" : "reopened"} ${res.issue.short_ref}`, res.entry_id);
          return answer(s, res);
        },
      );
    },
    revert(field) {
      void write(null, (s) => ({ ...revertRequest(s.issue, field), address: s.address, revision: s.revision }), answer);
    },
    comment(text) {
      return write(
        null,
        (s) => ({ address: s.address, revision: s.revision, changes: {}, new_comment: text, add_tags: [], remove_tags: [] }),
        answer,
      );
    },
    busy: () => inflight() > 0,
    loading: () => !state() && !ed.gone(),
    gone: () =>
      query.isError && (query.error as { status?: number } | null)?.status === 404 && !map().has(address()),
  };
  return ed;
}

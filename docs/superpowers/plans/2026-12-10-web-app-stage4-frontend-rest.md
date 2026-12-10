# Web app stage 4: frontend rest (issue editor, bulk edit, Log and undo, Sync, Conflicts, Labels, new issue, search) Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** The rest of design Part 2 in `web/`: 2.5's Issue editor (every bullet), Dock: Log, Dock: Sync, Dock: Conflicts, Dock: Labels and the New issue dialog; 2.6's search view; 2.7 bulk edit on List-mode and TODO selections; the rest of 2.8's keys (`n`, `Ctrl+Z`, the keys of the new parts); the read-only config files view; editor tabs that follow `renamed`; and the browser test of design Testing's full main loop, with screenshots.

**Architecture:** Same as stage 3. Pure modules in `web/src/lib/` carry the logic and the unit tests (a line diff, the editor's draft/clash state machine, bulk requests, log formatting, the new-issue default repo); `web/src/data/` gains one client function per stage 2 endpoint not used yet, their query hooks and writes, and the Ctrl+Z picker; components go into `web/src/views/issue/` (editor), `web/src/dock/` (Log, Sync, Conflicts, Labels panels), `web/src/ui/` (bulk bar, new-issue dialog, tag input) and `web/src/views/config/`. Every write is still one `POST` to the stage 2 API carrying the revision the user saw; the cache is set from responses and server-sent events, never guessed.

**Tech Stack:** As installed in stage 3 (`web/package.json`): `solid-js@^1.9`, `@kobalte/core@^0.13` (dropdown-menu, popover, dialog), `@tanstack/solid-query`/`query-core@^5.90`, `@tanstack/solid-table@^8.21`, `@tanstack/solid-virtual@^3.13`, `@tanstack/solid-router@^1.170`, `@atlaskit/pragmatic-drag-and-drop@^4`, `markdown-it@^15`; dev `vitest@^5.1`, `typescript@~5.9`, `@playwright/test@1.65.2`. **No new dependency** (Decision 2).

**Spec:** `docs/superpowers/specs/2026-12-10-web-app-design.md` — 2.5 Issue editor, Dock: Log / Sync / Conflicts / Labels, New issue; 2.6 search view; 2.7; 2.8; Non-goals (config files read-only); Testing (browser test of the main loop). **(call)** lines are decided. Earlier stages: `docs/superpowers/plans/2026-12-10-web-app-decisions.md` (API specifics: write queue, 409 with `issue`, `renamed` events and response field, `/api/resolve`, `X-Iss: 1`, bulk with `todo_lines`, undo rules) and the stage 3 plan `docs/superpowers/plans/2026-12-10-web-app-stage3-frontend-shell.md` (its "Deferred to stage 4" list). The API contract is `src/iss/server/models.py` (`/openapi.json`, already generated into `web/src/api/schema.d.ts`; every model this stage needs is in it).

## Global Constraints

- All code in `web/`. **No Python change** in this stage (Decision 1); `src/iss/` is untouched, so no `npm run gen:api`. The decisions file is the only file outside `web/` that changes (Task 19).
- Builds, tests and `node_modules` stay in `web/` (`/tmp` is `noexec`). Never run npm from `/tmp`.
- Offline: no CDN, no remote font, no runtime fetch outside the server's own origin; the e2e network guard (every context aborts and records URLs not starting with the base URL) applies to every new spec.
- Every API request sends `X-Iss: 1` (the client already does); addresses go in query strings and JSON bodies, never in paths.
- Tokens, sizes and density from stage 3 (`web/src/styles/tokens.css`): row `var(--row)`, type 12 px, status line 11 px, editor title 14 px (`--fs-title`), controls `var(--ctl-h)` high with `var(--radius)`, 1 px lines. No cards, no padding beyond what separates things; **no Save button** for fields; **no modal for one-field edits** (design Anti-goals).
- Single-letter keys are off while a text field has focus; `Ctrl+Z` inside a text field stays the field's own undo (`TEXT_NATIVE` in `lib/keys.ts`).
- Issue edits carry the issue `revision` the edit was based on; TODO-touching writes carry the TODO `revision`. A 409 refetches and says why; nothing is retried blindly (stage 3 Decision 16; the one re-send of Decision 4 is a fresh decision on current data).
- Issue text reaches `innerHTML` only through `renderMarkdown` (`web/src/lib/markdown.ts`). Diffs, conflict values, snippets and log values are rendered as text nodes.
- Checks for every task, in `web/`: `npm run typecheck`, `npm test`, `npm run build`; tasks marked **UI** also `npm run e2e` (it builds first). Expected: all pass; the e2e count grows by the task's new tests.
- Commit only the task's files (`git add <files>`), run pre-commit on staged files only, don't switch branches (`web-app`), messages as given ending with the session's attribution line.

## Review Focus

1. **Typing while the file changes underneath** (an editor save, `iss sync`, the CLI): fields the user is not typing in follow the file; the field being typed keeps its text and offers both versions; neither side is overwritten silently. → Task 3 `incoming: untouched fields follow`, `incoming: typed field moved on disk → clash keeps mine`, `incoming: disk reached what I typed → draft dropped`; Task 7 e2e `untouched fields reload and the typed field offers both versions`.
2. **The server normalises what was typed** (`norm_text` trims the description, the title is stripped): an autosave in a pause must not eat a trailing newline or space the user just typed, move the caret, or read the trimmed answer as an outside change. → Task 3 `server-normalised save keeps the typed text and raises no clash`; Task 16 e2e `a trailing newline survives a pause save`.
3. **Saves in quick succession** (title left, description pause, a priority key) must chain revisions instead of 409-ing on their own, and a pending pause save must still be written when the user switches tabs or closes the tab. → Task 3 `save queue runs jobs in order`, `saveRequest uses the revision of the latest response`, `debounce flush runs the pending call`; Task 16 e2e `switching tab right after typing still saves`.
4. **Bulk over a TODO selection after TODO.md changed**: task-line indices may be stale; the request must carry `todo_revision`, a 409 refetches and writes nothing, headings and other lines are never sent. → Task 4 `headings, other lines and vanished lines are not sent and are reported`, `todo_revision is sent with task lines and with TODO actions`; Task 1 `bulk 409 refetches todo and issues, no retry`.
5. **Ctrl+Z undoing the wrong thing**: it must take the newest own (`app`) operation that is not an undo and not undone; if that one can't be undone it says why and stops — it never falls back to an older one. → Task 1 `undo.test.ts`: `picks the newest own entry`, `skips undo entries and undone entries`, `refused newest own entry is reported, nothing older is undone`, `cli and sync entries are not own`.

---

## File structure (all under `web/`)

| file | responsibility | task |
|---|---|---|
| `src/api/client.ts`, `src/api/types.ts` | stage 4 endpoints; aliases incl. log target shapes | 1 |
| `src/data/queryClient.ts`, `src/data/queries.ts`, `src/data/events.ts`, `src/data/mutations.ts` | query keys, hooks, event invalidation, writes | 1 |
| `src/data/undo.ts` | Ctrl+Z: pick the entry, undo it | 1 |
| `src/lib/diff.ts` | line diff, log hunks to lines, collapsing | 2 |
| `src/lib/editorDraft.ts` | editor drafts, clashes, save requests, not-pushed rows, save queue, debounce | 3 |
| `src/lib/bulk.ts` | bulk actions → `BulkRequest`, outcome, pickers' choices | 4 |
| `src/lib/log.ts` | log entry text, field values, durations, report entries, times | 5 |
| `src/lib/keys.ts`, `src/shell/keyboard.ts`, `src/state/commands.ts` | new commands and hints, global handlers | 6 |
| `src/shell/Dock.tsx`, `src/dock/{Log,Sync,Conflicts,Labels}Panel.tsx` (stubs), `src/state/dockFocus.ts`, `src/state/dialogs.ts`, `src/ui/NewIssueDialog.tsx` (stub), `src/App.tsx` | dock wiring, dialog host, `n` and `Ctrl+Z` globals | 6 |
| `src/lib/views.ts`, `src/lib/layout.ts`, `src/router.ts`, `src/views/registry.tsx`, `src/views/config/ConfigFilesView.tsx` (stub), `src/shell/ViewMenu.tsx` | config view kind, Search and Config files menu items | 6 |
| `src/lib/selection.ts`, `src/state/selectionStore.ts`, `src/main.tsx` | selections follow `renamed` | 6 |
| `src/views/project/ListMode.tsx` | `note` prop (search snippets) | 6 (then 8) |
| `e2e/helpers.ts` | shared e2e helpers and the network guard | 6 |
| `src/state/editorStore.ts`, `src/views/issue/IssueTab.tsx`, `useEditor.ts`, `EditorFields.tsx`, `BothVersions.tsx`, `editor.css`, `src/ui/quick/TagInput.tsx` | the editor core | 7 |
| `src/views/issue/DescriptionPane.tsx`, `NotPushedStrip.tsx`, `description.css` | description editing, not-pushed strip | 7 stub, 16 |
| `src/views/issue/CommentsPane.tsx`, `IssueFacts.tsx`, `EditorActions.tsx`, `comments.css` | comments, read-only fields, delete | 7 stub, 17 |
| `src/ui/BulkBar.tsx`, `src/ui/bulk.css`, `src/views/project/ListMode.tsx`, `src/views/todo/TodoView.tsx` | bulk bar on both selections | 8 |
| `src/dock/LogPanel.tsx`, `log.css` | Dock: Log | 9 |
| `src/dock/SyncPanel.tsx`, `sync.css`, `src/shell/TopBar.tsx` | Dock: Sync; top bar progress becomes a link | 10 |
| `src/dock/ConflictsPanel.tsx`, `conflicts.css` | Dock: Conflicts | 11 |
| `src/dock/LabelsPanel.tsx` | Dock: Labels | 12 |
| `src/ui/NewIssueDialog.tsx`, `src/ui/dialog.css`, `src/lib/newIssue.ts` | New issue | 13 |
| `src/views/project/ProjectView.tsx`, `SearchBar.tsx`, `src/state/searchStore.ts` | search view | 14 |
| `src/views/config/ConfigFilesView.tsx` | config files, read-only | 15 |
| `e2e/stage4-*.spec.ts`, `e2e/shell.spec.ts` (screenshot test moves out) | browser tests | 7–18 |

## Parallel work

| wave | tasks | after |
|---|---|---|
| 0 | 1 | — |
| 1 | 2, 3, 4, 5, 6 (disjoint) | 1 |
| 2 | 7, 8, 9, 10, 11, 12, 13, 14, 15 (disjoint) | 6, and: 7←3; 8←4; 9←2,5; 10←5; 11←2 |
| 3 | 16, 17 (disjoint) | 7 (16 also 2, 5) |
| 4 | 18 | all before |
| 5 | 19 | 18 |

Task 6 creates every stub that wave 2 fills (`dock/*Panel.tsx`, `ui/NewIssueDialog.tsx`, `views/config/ConfigFilesView.tsx`) and the `note` prop of `ListMode.tsx`; Task 7 creates the stubs Tasks 16 and 17 fill. Each UI task writes its own `e2e/stage4-<name>.spec.ts` (Decision 22), so no two parallel tasks edit one spec file. No task changes `package.json`.

**E2E issue assignments** (fixture `web/e2e/serve-fixture.mjs`, unchanged; numbers are creation order: api#1–3 named, api#4–#20 the api filler in order, web#1 named, web#2–#14 the web filler, mgmt#1 named, mgmt#2–#5 the mgmt filler). Specs run after `shell.spec.ts` (alphabetical, one worker) and each touches only its own issues, so their order doesn't matter:

| spec | task | issues and lines it may change |
|---|---|---|
| `stage4-bulk.spec.ts` | 8 | api#11, api#12, api#14, api#20, web#14; TODO lines `pick up parcel #errand`, `learn to sharpen knives` |
| `stage4-config.spec.ts` | 15 | none |
| `stage4-dock-conflicts.spec.ts` | 11 | none (mocked) |
| `stage4-dock-labels.spec.ts` | 12 | none |
| `stage4-dock-log.spec.ts` | 9 | api#15 |
| `stage4-dock-sync.spec.ts` | 10 | none (dry run) |
| `stage4-editor.spec.ts` | 7 | api#9; a hand-made `home/misc/mgmt/new-draft.md` |
| `stage4-editor-comments.spec.ts` | 17 | mgmt#4, api#16, api#17 (mocked) |
| `stage4-editor-text.spec.ts` | 16 | api#10, api#18 |
| `stage4-loop.spec.ts` | 18 | web#3, web#5, web#6, web#8; a new web issue; screenshots |
| `stage4-new.spec.ts` | 13 | new mgmt and web issues |
| `stage4-search.spec.ts` | 14 | none |

---

### Task 1: Data layer for the stage 4 endpoints, Ctrl+Z picker

**Files:**
- Modify: `web/src/api/types.ts`, `web/src/api/client.ts`, `web/src/data/queryClient.ts`, `web/src/data/queries.ts`, `web/src/data/events.ts`, `web/src/data/mutations.ts`, `web/src/shell/TopBar.tsx` (the two `startSync` calls only)
- Create: `web/src/data/undo.ts`
- Test: `web/src/api/client.test.ts`, `web/src/data/mutations.test.ts`, `web/src/data/undo.test.ts` (new), `web/src/data/events.test.ts` (new)

**Interfaces:**
- Consumes: the stage 2 routes (`src/iss/server/routes/{issues,log,read,remote}.py`).
- Produces:
  - `types.ts` aliases: `NewRequest`, `AddressRequest`, `BulkRequest`, `ChangeSetModel`, `BulkResponse`, `PartResultView`, `LogPage`, `LogEntryView`, `UndoRequest`, `ConflictView`, `ConflictFieldView`, `ResolveRequest`, `SearchResponse`, `SearchHit`, `LabelsView`, `RepoLabelsView`, `CreateGroupRequest`, `ConfigFile`, `SyncOutcomeView`, `SyncProgressView`. Hand-written (the API types them as `dict`): `type LogFilter = "all" | "unpushed" | "sync" | "issue"`; `interface Hunk { start: number; old: string[]; new: string[] }`; `type FieldChange = { old: unknown; new: unknown } | { diff: Hunk[]; old_hash: string; new_hash: string }`; `interface LogTarget { address: string; key: string; repo: string; fields: Record<string, FieldChange>; content?: string | null; revision?: string | null; comment_filed?: boolean }` (from `iss.oplog.Target`); `interface ReportDict { where: string; msg: string; kind: string; address: string | null }` (from `Entry.as_dict`).
  - `client.ts`: the `Query` type also takes `string[]` (each value appended under the same key). New functions: `newIssue(req: NewRequest)` → `POST /api/issue/new` → `IssueResponse`; `deleteIssue(req: AddressRequest)` → `POST /api/issue/delete` → `OpResponse`; `bulkEdit(req: BulkRequest)` → `POST /api/issues/bulk` → `BulkResponse`; `getLog(q: {filter: LogFilter; address?: string; before?: string; limit?: number})` → `GET /api/log` → `LogPage`; `undo(req: UndoRequest)` → `POST /api/undo` → `OpResponse`; `getConflicts()` → `GET /api/conflicts` → `ConflictView[]`; `resolveConflict(req: ResolveRequest)` → `POST /api/issue/resolve` → `IssueResponse`; `search(q: string, limit = 500)` → `GET /api/search` → `SearchResponse`; `getLabels(q: {workspace?: string[]; remote?: string[]})` → `GET /api/labels` → `LabelsView`; `labelsCreateGroup(req: CreateGroupRequest)` → `POST /api/labels/create-group` → `LabelsView`; `getConfigFiles()` → `GET /api/config/files` → `ConfigFile[]`.
  - `queryClient.ts` `qk` adds: `log: (filter: LogFilter, address: string | null) => ["log", filter, address] as const`, `conflicts: ["conflicts"]`, `search: (q: string) => ["search", q] as const`, `configFiles: ["config-files"]`.
  - `queries.ts`: `useLog(filter: () => LogFilter, address: () => string | null)` (first page, `limit: 100`; disabled when `filter() === "issue"` and no address), `useConflicts()`, `useSearch(q: () => string)` (enabled when `q().trim() !== ""`), `useConfigFiles()` — all through the existing `createQuery`.
  - `events.ts` `applyEvent`: `issues` also invalidates `qk.conflicts` and `["search"]`; `config` also invalidates `qk.configFiles`. (`log` already invalidates `["log"]`.)
  - `mutations.ts` (same `run`/`Result` pattern, notices on error):
    - `startSync(qc, req: SyncStartRequest)` (was `{push}`); `TopBar.tsx` passes `{push, dry_run: false, all_closed: false}`.
    - `newIssue(qc, req: NewRequest): Promise<Result<IssueResponse>>` — upserts `res.issue` into `qk.issues`, sets `qk.issue(res.address)`.
    - `deleteIssue(qc, address: string): Promise<Result<OpResponse>>` — removes the address from `qk.issues`, removes `qk.issue(address)`, invalidates `qk.todo`.
    - `bulkEdit(qc, req: BulkRequest): Promise<Result<BulkResponse>>` — ok: invalidates `qk.todo` (summaries arrive as `issues` events); 409: invalidates `qk.todo` and `qk.issues`, notice `"Nothing changed: " + message`.
    - `undoEntry(qc, entryId: string): Promise<Result<OpResponse>>` — ok: notice `"Undone: " + report messages joined by "; "` (or `"Undone"`), invalidates `["log"]`, `qk.todo`; 409: notice `"Can't undo: " + message`.
    - `resolveConflict(qc, req: ResolveRequest): Promise<Result<IssueResponse>>` — ok: sets issue caches like `editIssue`, invalidates `qk.conflicts`; 409: invalidates `qk.conflicts`, notice.
    - `createGroupLabels(remote: string): Promise<Result<LabelsView>>`.
  - `undo.ts`:
    - `pickUndo(entries: LogEntryView[]): { entry: LogEntryView } | { none: string }` — newest first input; the first entry with `origin === "app"`, `kind !== "undo"`, not the target of an `undoes` in `entries` and `undo_refusal !== "already undone"`. That entry is returned whether or not it is undoable (the caller reports its refusal; Review Focus 5). None: `{none: "Nothing of yours to undo in the last 200 operations"}`.
    - `undoLast(qc: QueryClient): Promise<void>` — `getLog({filter: "all", limit: 200})`, `pickUndo`; `none` → notice; `undoable === false` → notice `"Can't undo: " + undo_refusal`; else `undoEntry`.

- [ ] **Step 1: Failing tests.**
  - `client.test.ts`: `stage 4 endpoints use their paths and methods` (table: each function → expected method and URL, e.g. `getLog({filter: "issue", address: "me:api#1"})` → `GET /api/log?filter=issue&address=me%3Aapi%231`; `search("a b")` → `/api/search?q=a+b&limit=500`); `labels repeats list params and sends X-Iss` (`getLabels({remote: ["work", "oss"]})` → `/api/labels?remote=work&remote=oss`, header `X-Iss: 1`).
  - `mutations.test.ts`: `bulk 409 refetches todo and issues, no retry` (fetch called once; both keys invalidated; notice starts "Nothing changed"); `delete removes the issue from the list`; `new issue is upserted`; `undo refused reports the reason` (409 `{error: "a: title has changed since"}` → notice `Can't undo: a: title has changed since`); `resolve 409 refetches conflicts`; `startSync sends the whole request`.
  - `undo.test.ts`: `picks the newest own entry`; `skips undo entries and undone entries` (an `undo` entry with `undoes: "e2"` hides `e2`); `refused newest own entry is reported, nothing older is undone` (newest own `undoable: false` → `undoLast` posts nothing, notice has the refusal); `cli and sync entries are not own`; `none gives the message`.
  - `events.test.ts`: `issues event invalidates conflicts and search`; `config event invalidates config files`.
- [ ] **Step 2:** `npm test` → FAIL.
- [ ] **Step 3:** Implement.
- [ ] **Step 4:** Checks pass (`npm run typecheck && npm test && npm run build`).
- [ ] **Step 5:** Commit `web: client, hooks and writes for the stage 4 endpoints; Ctrl+Z picker`.

---

### Task 2: Line diff (parallel, wave 1)

**Files:**
- Create: `web/src/lib/diff.ts`
- Test: `web/src/lib/diff.test.ts`

**Interfaces:**
- Consumes: `Hunk` (Task 1).
- Produces:
  - `interface DiffLine { op: "same" | "del" | "add"; text: string; a: number | null; b: number | null }` (`a`/`b`: 1-based line numbers in old/new; `text` without line end).
  - `lineDiff(a: string, b: string): DiffLine[]` — longest common subsequence over lines (`\r\n` read as `\n`); when `lines(a) × lines(b) > 4_000_000`, every old line `del` then every new line `add`.
  - `hunkLines(hunks: Hunk[]): DiffLine[]` — each hunk's `old`/`new` diffed with `lineDiff`, numbers offset by `start`; between hunks a `{op: "same", text: "…", a: null, b: null}` separator.
  - `diffStats(lines: DiffLine[]): { added: number; removed: number }`.
  - `type Shown = DiffLine | { skip: number }`; `collapse(lines: DiffLine[], context = 2): Shown[]` — runs of `same` longer than `2 × context + 1` keep `context` lines each side and a `{skip}` for the rest.

- [ ] **Step 1: Failing tests:** `equal texts are all same`; `insert and delete in the middle` (`"a\nb\nc"` → `"a\nx\nc"`: same a, del b, add x, same c, numbers right); `crlf equals lf`; `empty to text is all add`; `large input falls back to replace` (2001 × 2001 distinct lines → 2001 del then 2001 add, under 1 s); `hunks keep their start` (hunk `{start: 10, old: ["a\n","b\n"], new: ["a\n","c\n"]}` → `a` numbered 11); `stats count adds and dels`; `collapse keeps context and counts the skipped`.
- [ ] **Step 2:** → FAIL. **Step 3:** Implement. **Step 4:** Checks pass.
- [ ] **Step 5:** Commit `web: line diff for descriptions, log hunks and conflicts`.

---

### Task 3: Editor state machine (parallel, wave 1)

**Files:**
- Create: `web/src/lib/editorDraft.ts`
- Test: `web/src/lib/editorDraft.test.ts`

**Interfaces:**
- Consumes: `IssueFull`, `IssueResponse`, `EditRequest` (types).
- Produces:
  - `type EditField = "title" | "column" | "tags" | "priority" | "due" | "estimate" | "description"`; `type Value = string | number | string[] | null`.
  - `interface Draft { base: Value; text: Value }` (`base`: the file's value the typing started from); `interface Clash { mine: Value; theirs: Value }`.
  - `interface EditorState { address: string; revision: string; issue: IssueFull; drafts: Partial<Record<EditField, Draft>>; clashes: Partial<Record<EditField, Clash>> }`.
  - `const DESCRIPTION_PAUSE_MS = 1000`.
  - `valueOf(issue: IssueFull, f: EditField): Value` — `estimate` → `estimate_text ?? ""`, `due` → `due ?? ""`, `tags` → the list, others as is.
  - `sameValue(f: EditField, a: Value, b: Value): boolean` — `title`/`description`: equal after `\r\n`→`\n` and trim (the server's `norm_text`/strip); `tags`: same set; others `===`.
  - `initEditor(issue: IssueFull): EditorState`.
  - `edit(s, f, text: Value): EditorState` — creates the draft (`base = valueOf(s.issue, f)`) if missing, sets `text`.
  - `leave(s, f): EditorState` — drops the draft when it has no clash and `sameValue(text, valueOf(issue))`.
  - `incoming(s, issue: IssueFull): EditorState` — same revision: unchanged. Else, per draft field: the file's new value `sameValue` as `base` → draft kept; `sameValue` as `text` → draft dropped; otherwise `clashes[f] = {mine: text, theirs: new value}`. Then `issue`, `revision` replaced. Fields without a draft follow by construction.
  - `saveRequest(s, f): EditRequest | null` — null when no draft, a clash is open, or `sameValue(text, valueOf(issue))`; else `{address, revision: s.revision, changes: {[f]: wire(f, text)}}` with `wire`: `estimate` `""` → `0`, else the text; `due` `""` → `null`; others as typed.
  - `saved(s, f, res: IssueResponse): EditorState` — `incoming(res.issue)` for the other fields, then the draft of `f` (if any) gets `base = valueOf(res.issue, f)` and keeps its `text` (Review Focus 2: the typed text stays in the field until it is left).
  - `refused(s, f, current: IssueFull | null): EditorState` — `current` → `incoming(current)` (which raises the clash on `f` only if the file's `f` moved); null → `s`.
  - `choose(s, f, pick: "mine" | "theirs"): EditorState` — theirs: draft and clash dropped; mine: clash dropped, draft `base = theirs`, text = mine (the next `saveRequest` sends it with the current revision).
  - `renamed(s, address: string): EditorState` — address replaced, drafts and clashes kept.
  - `interface NotPushedRow { field: string; old: unknown; now: unknown }`; `notPushedRows(issue: IssueFull): NotPushedRow[]` — `[]` when `local` or `new_issue`; else one row per `unpushed` field present in `base`, in `FIELDS` order (`title, description, column, closed, tags, priority, due, estimate`), `now` from the issue (estimate in seconds, as `base` holds it).
  - `revertRequest(issue: IssueFull, field: string): EditRequest` — `{address, revision: issue.revision, changes: {[field]: issue.base[field]}}`.
  - `class SaveQueue { run<T>(job: () => Promise<T>): Promise<T> }` — one job at a time, in call order; a failed job doesn't stop the next.
  - `debounce(ms: number, fn: () => void): { call(): void; flush(): void; cancel(): void; pending(): boolean }`.

- [ ] **Step 1: Failing tests** (an `issue(overrides)` helper):
  - `incoming: untouched fields follow` (no drafts → `valueOf(state.issue, "priority")` is the new one);
  - `incoming: typed field moved on disk → clash keeps mine` (draft title `"A typed"` on base `"A"`, incoming title `"B"` → clash `{mine: "A typed", theirs: "B"}`, draft text unchanged);
  - `incoming: disk reached what I typed → draft dropped`;
  - `incoming: other field changed, typed field kept without clash`;
  - `server-normalised save keeps the typed text and raises no clash` (description draft `"x\n"`, `saved` with `description: "x"` → draft text still `"x\n"`, no clash, `saveRequest` null);
  - `saveRequest uses the revision of the latest response` (save title → `saved` with revision `r2` → description `saveRequest.revision === "r2"`);
  - `wire values` (estimate `""` → `0`, `"2h"` stays; due `""` → `null`);
  - `refused with current: clash only when the field moved` (two cases);
  - `choose mine re-bases, choose theirs drops`;
  - `renamed keeps drafts`;
  - `not-pushed rows: none for local and new issues, base order for GitLab`;
  - `revert sends the base value with the current revision`;
  - `save queue runs jobs in order` (second job starts only after the first resolves; a rejected first still runs the second);
  - `debounce flush runs the pending call` (fake timers: `call` twice, `flush` → fn once; `cancel` → never).
- [ ] **Step 2:** → FAIL. **Step 3:** Implement. **Step 4:** Checks pass.
- [ ] **Step 5:** Commit `web: issue editor drafts, clashes and saves as pure state`.

---

### Task 4: Bulk requests (parallel, wave 1)

**Files:**
- Create: `web/src/lib/bulk.ts`
- Test: `web/src/lib/bulk.test.ts`

**Interfaces:**
- Consumes: `BulkRequest`, `ChangeSetModel`, `BulkResponse`, `PartResultView`, `TodoView`, `IssueSummary`, `ConfigView`; `findLine`, `LineRef` (`lib/todo.ts`); TODO selection ids are an address or `"line:" + JSON.stringify(LineRef)` (`state/selectionStore.ts` `cursorRef`).
- Produces:
  - `type BulkAction = {kind: "column"; column: string} | {kind: "addTag"; tag: string} | {kind: "removeTag"; tag: string} | {kind: "priority"; value: 0 | 1 | 2 | 3} | {kind: "due"; value: string} | {kind: "estimate"; value: string} | {kind: "close"} | {kind: "reopen"} | {kind: "toTodo"; heading: string} | {kind: "removeFromTodo"} | {kind: "delete"}`.
  - `changeSet(a: BulkAction): ChangeSetModel` — column → `fields.column`; tags → `add_tags`/`remove_tags` (leading `#` dropped); priority; due (`""` → `null`); estimate (`""` → `0`); close/reopen → `fields.closed`; `todo_heading`; `todo_remove`; `delete`.
  - `bulkRequest(ids: ReadonlySet<string>, a: BulkAction, todo: TodoView | undefined): { req: BulkRequest; ignored: string[] }` — addresses → `addresses`; line ids → `findLine` in `todo`; a `task` line → `todo_lines`; a heading, other line, unparsable id or line not found → `ignored` (the line's text, or the id). `todo_revision = todo.revision` whenever `todo_lines` is non-empty or the action is `toTodo`/`removeFromTodo` and `todo` is given.
  - `bulkOutcome(res: BulkResponse, labelOf: (p: PartResultView) => string): { changed: number; skipped: { label: string; reason: string }[] }`.
  - `closeOrReopen(ids: ReadonlySet<string>, issues: Map<string, IssueSummary>, todo: TodoView | undefined): "close" | "reopen"` — `close` if any selected issue is open or any selected task is not struck.
  - `columnChoicesFor(ids: ReadonlySet<string>, issues: Map<string, IssueSummary>, config: ConfigView): { name: string; mark: string }[]` — the union of the selected issues' workspaces' columns, first workspace's order first, by name.
  - `tagsInSelection(ids, issues, todo): string[]` — sorted union of tags of selected issues and tasks.

- [ ] **Step 1: Failing tests:** `each action maps to its change set` (table over all eleven kinds); `addresses and task lines split` (2 addresses + 1 task id → `addresses` 2, `todo_lines` [index]); `headings, other lines and vanished lines are not sent and are reported`; `todo_revision is sent with task lines and with TODO actions` (and not for a column change on addresses only); `outcome counts and lists skipped`; `close or reopen` (all closed → reopen); `column choices union across workspaces`.
- [ ] **Step 2:** → FAIL. **Step 3:** Implement. **Step 4:** Checks pass.
- [ ] **Step 5:** Commit `web: bulk edit requests from List and TODO selections`.

---

### Task 5: Log formatting (parallel, wave 1)

**Files:**
- Create: `web/src/lib/log.ts`
- Test: `web/src/lib/log.test.ts`

**Interfaces:**
- Consumes: `LogEntryView`, `LogTarget`, `FieldChange`, `ReportDict`, `Hunk` (Task 1).
- Produces:
  - `targetsOf(e: LogEntryView): LogTarget[]`; `reportOf(list: unknown[]): ReportDict[]` (missing `address` → null).
  - `fmtDur(sec: number | null | undefined): string` — as `iss.util.fmt_dur`: `""` for 0/null, `3h`, `1h30m`, `45m`.
  - `fmtValue(field: string, v: unknown): string` — `estimate` seconds → `fmtDur` (`"—"` if empty); `tags` → `#a #b` (`"—"` if none); `priority` 0 → `"none"`, else `!`×n; `closed` → `closed`/`open`; `due` null → `"—"`; strings as is.
  - `type ChangeLine = { address: string; field: string; old: string; new: string } | { address: string; field: "description"; added: number; removed: number; hunks: Hunk[] }`; `changeLines(e: LogEntryView): ChangeLine[]` (description counts from the hunks: lines in `new` not in `old` and the reverse, by multiset).
  - `entrySummary(e: LogEntryView, refOf: (address: string) => string): string` — `edit api#1: title, priority`; `bulk 7 issues: priority` (fields union); `new mgmt#6`; `delete api#3`; `todo: TODO.md`; `undo: <summary of the undone kind if in page, else "an operation">`; `sync-push 3 issues`; `sync-pull 2 issues`; `conflict api#2`; `skipped api#2: <first report msg>`. `comment_filed` adds `, comment`.
  - `undoneIds(entries: LogEntryView[]): Set<string>` (all `undoes` values).
  - `resolvableAddresses(e: LogEntryView, inConflict: (address: string) => boolean): string[]` — for `kind === "conflict"`, its addresses; plus report entries with `kind === "conflict"` and an address; only those `inConflict`.
  - `timeLabel(iso: string, now: Date): string` — local `HH:MM` today, `Mon D HH:MM` otherwise (`en` month abbreviations).

- [ ] **Step 1: Failing tests:** `fmtDur matches fmt_dur` (0, 60, 3600, 5400, 10800); `values by field`; `change lines of an edit and a description diff`; `summaries per kind` (one case each kind listed); `undone ids`; `resolvable only while in conflict`; `time today and earlier`.
- [ ] **Step 2:** → FAIL. **Step 3:** Implement. **Step 4:** Checks pass.
- [ ] **Step 5:** Commit `web: log entry text, values and durations`.

---

### Task 6: Shell wiring — keys, dock panels, dialog host, config view kind, renamed selections, e2e helpers (parallel, wave 1)

**Files:**
- Modify: `web/src/lib/keys.ts`, `web/src/shell/keyboard.ts`, `web/src/state/commands.ts`, `web/src/shell/Dock.tsx`, `web/src/App.tsx`, `web/src/lib/views.ts`, `web/src/lib/layout.ts` (`readView`), `web/src/router.ts`, `web/src/views/registry.tsx`, `web/src/shell/ViewMenu.tsx`, `web/src/lib/selection.ts`, `web/src/state/selectionStore.ts`, `web/src/main.tsx`, `web/src/views/project/ListMode.tsx` (`note` prop only)
- Create: `web/src/dock/LogPanel.tsx`, `SyncPanel.tsx`, `ConflictsPanel.tsx`, `LabelsPanel.tsx` (stubs: `<div class="view-empty dim">Log</div>` etc.), `web/src/state/dockFocus.ts`, `web/src/state/dialogs.ts`, `web/src/ui/NewIssueDialog.tsx` (stub returning `null`), `web/src/views/config/ConfigFilesView.tsx` (stub), `web/e2e/helpers.ts`
- Delete: `web/src/dock/Placeholder.tsx`
- Test: `web/src/lib/keys.test.ts`, `web/src/lib/views.test.ts`, `web/src/lib/layout.test.ts`, `web/src/lib/selection.test.ts`

**Interfaces:**
- Consumes: `undoLast` (Task 1).
- Produces:
  - `keys.ts`: `Command` adds `"selectAll" | "search" | "dockPreview" | "dockLog" | "dockSync" | "dockConflicts" | "dockLabels"`. `PLAIN` adds `X: "selectAll"`, `F: "search"`, `P: "dockPreview"`, `L: "dockLog"`, `S: "dockSync"`, `C: "dockConflicts"`, `B: "dockLabels"` (Decision 21). Hints: `GLOBAL` = `/` filter, `g` go to, `n` new, `F` search, `Ctrl+Z` undo, `Ctrl+1..3` group, `Ctrl+J` dock, `P L S C B` dock tab; `todo` and `list` add `X` all and `Esc` clear; `n` removed from the per-view lists (now global).
  - `keyboard.ts` GLOBALS: the five dock commands → `setDock(l, {tab, open: true})`; `search` → open or focus the view `{kind: "project", scope: {kind: "all"}, mode: "list", closed: "recent"}` in the focused group, then (next frame) focus `#search-<tabId>`. `escape` unchanged.
  - `commands.ts`: `NOT_BUILT` keeps only `open`.
  - `dockFocus.ts`: `conflictFocus(): string | null`; `showConflict(address: string): void` (sets it, opens Dock: Conflicts); `showDock(tab: DockTab): void`.
  - `dialogs.ts`: `newIssueOpen(): boolean`, `openNewIssue(): void`, `closeNewIssue(): void`.
  - `Dock.tsx`: renders `LogPanel`, `SyncPanel`, `ConflictsPanel`, `LabelsPanel` (no props) for their tabs; the Sync tab label shows `●` while `state.sync.running`.
  - `App.tsx`: mounts `<NewIssueDialog />`; registers globals `new` → `openNewIssue`, `undo` → `undoLast(qc)` (with `useQueryClient()`), unregistered on cleanup; the config-error banner gets a `config files` button opening `{kind: "config"}`.
  - `views.ts`: `View` adds `{kind: "config"}`; `viewKey` `"config"`; `viewToLocation` `{to: "/config", search: {}}` (`ViewLocation.to` widened); `viewFromLocation("/config")`; `viewTitle` `"config files"`. `layout.ts` `readView` accepts it; `router.ts` adds `/config`; `registry.tsx` maps it to `ConfigFilesView` (`(props: {tab: Tab; focused: boolean})`).
  - `ViewMenu.tsx`: items `Search` (runs command `search`) and `Config files` (opens `{kind: "config"}`) at the end.
  - `selection.ts`: `renameIds(ids: ReadonlySet<string>, map: Record<string, string>): Set<string>`; `selectionStore.ts`: `renameInSelections(map)` applies it to every tab's selection, cursor and anchor; `main.tsx`'s `followRenames` calls it after `renameAddresses`.
  - `ListMode.tsx`: optional prop `note?: (address: string) => string | undefined`, shown as `<span class="dim list-note">` after the title inside the title cell (ellipsis, title attribute = full note).
  - `e2e/helpers.ts`: `test` (Playwright `test.extend` whose `page`/`context` fixture installs the outside-request guard and asserts it is empty after each test, as `shell.spec.ts` does), `expect`, `base`, `root()`, `file(rel)`, `read(rel)`, `write(rel, text)`, `sameOutside(before, after, changed)`, `under(todo, heading)`, `start(page)`, `todoView`, `todoRow`, `tab`, `viewOf`, `boardRow`, `openWorkBoard`, `openView(page, groupIndex, menuItem)`, `listRow(view, text)`, `dockTab(page, name)`, `issuePath(rel)` — the stage 3 helpers copied (`shell.spec.ts` is left as is).

- [ ] **Step 1: Failing tests:** `keys.test.ts`: `stage 4 keys resolve` (`X`, `F`, `P`, `L`, `S`, `C`, `B`; `n` → `new`; `Ctrl+z` → `undo`); `shift letters are off in text fields`; `ctrl z in a text field stays the field's` (already true; kept as a regression line); `hints list n and Ctrl+Z for every view`. `views.test.ts`: `config view round-trips its URL and key`. `layout.test.ts`: `config view survives normalize`. `selection.test.ts`: `renameIds replaces renamed ids only`.
- [ ] **Step 2:** → FAIL. **Step 3:** Implement.
- [ ] **Step 4:** Checks pass; `npm run e2e` (UI): the existing 15 tests pass (`screenshots` skipped) (the stage 3 "not built yet" for `n` is gone; no stage 3 test relies on it — check with `grep -n "not built" e2e/shell.spec.ts`).
- [ ] **Step 5:** Commit `web: stage 4 keys, dock panels and dialog host wired, config view route, selections follow renames`.

---

### Task 7: Issue editor core (UI, parallel, wave 2)

**Files:**
- Create: `web/src/state/editorStore.ts`, `web/src/views/issue/useEditor.ts`, `EditorFields.tsx`, `BothVersions.tsx`, `editor.css`, stubs with their final props `DescriptionPane.tsx`, `NotPushedStrip.tsx`, `CommentsPane.tsx`, `IssueFacts.tsx`, `EditorActions.tsx`; `web/src/ui/quick/TagInput.tsx`; `web/e2e/stage4-editor.spec.ts`
- Modify (replace): `web/src/views/issue/IssueTab.tsx`

**Interfaces:**
- Consumes: Task 3 (`EditorState` and functions, `SaveQueue`, `debounce`, `DESCRIPTION_PAUSE_MS`), `editIssue` (mutations), `useIssue`, `useIssueMap`, `useConfig`, `useTodo`, `sendToTodo`/`todoHeadingFor` (`data/actions.ts`), `ColumnPicker`, `PriorityCell`, `HeadingPicker`, `registerCommands`, `lineDiff` (Task 2) in `BothVersions`.
- Produces:
  - `editorStore.ts`: `getEditor(tabId: string): EditorState | undefined`, `setEditor(tabId: string, s: EditorState): void`, `pruneEditors(liveTabIds: ReadonlySet<string>): void` (one signal per tab; state survives tab switches and renames, Decision 3).
  - `useEditor.ts`: `useEditor(tab: () => Tab): Editor` with
    ```ts
    interface Editor {
      tabId: string;
      address(): string;
      issue(): IssueFull | undefined;            // state.issue
      value(f: EditField): Value;                // draft text, else the file's value
      clash(f: EditField): Clash | undefined;
      edit(f: EditField, v: Value): void;        // description: (re)starts the pause timer
      leave(f: EditField): void;                 // save if changed, then `leave`
      commit(f: EditField, v: Value): void;      // pickers: edit + save at once
      choose(f: EditField, pick: "mine" | "theirs"): void;  // mine → saves
      toggleClosed(): void;
      revert(field: string): void;               // revertRequest through the queue
      comment(text: string): Promise<boolean>;   // EditRequest {new_comment} through the queue
      busy(): boolean;
    }
    ```
    All writes go through one `SaveQueue`; each builds its request when it runs (so it carries the latest revision). On ok: `saved`. On 409 with `body.issue`: `refused`; if `f` then has no clash, the save runs once more (Decision 4). Other errors: the draft stays, the notice is shown. The issue query's data feeds `incoming` (init on first data). The address follows the tab (`renamed` when it changes). On cleanup the pause timer is flushed (Review Focus 3).
  - `IssueTab.tsx`: prunes `editorStore` on mount; layout `EditorFields` → `NotPushedStrip` → body (`DescriptionPane` | `CommentsPane`, side by side when the tab is ≥ 1100 px wide via a container query, else stacked; Decision 23) → `IssueFacts`; loading: empty shell; issue gone (404): "This issue no longer exists" with Close tab. Commands (`registerCommands(tab.id, …)`): `editTitle` focus title, `close` toggleClosed, `move` open column picker, `prio0`–`prio3` commit priority, `due`/`estimate`/`tags` focus those inputs, `todo`/`todoPick` send to TODO (as the Preview does), `open` focus the description.
  - Stub props (final): `DescriptionPane(props: {ed: Editor})`, `NotPushedStrip(props: {ed: Editor})`, `CommentsPane(props: {ed: Editor})`, `IssueFacts(props: {issue: IssueFull})`, `EditorActions(props: {ed: Editor})`.
  - `EditorFields.tsx` (props `{ed: Editor}`): title `<input id="title-<tabId>">` at `--fs-title`; column button + `ColumnPicker`; `TagInput`; `PriorityCell`; due and estimate `<input>`s (`id="due-<tabId>"`, `est-<tabId>`); Close/Reopen button; `EditorActions`. Single-line inputs save on blur and on Enter (Enter also blurs); Escape restores the file's value (draft dropped) and blurs. A field with a clash renders `BothVersions` under the row.
  - `BothVersions.tsx` (props `{field: EditField; clash: Clash; onChoose(pick: "mine" | "theirs"): void}`): "Changed on disk while you typed" + both values (description: `lineDiff(theirs, mine)` as text lines); buttons `Keep mine`, `Take the file's`.
  - `TagInput.tsx` (props `{id?: string; value: string; known: string[]; flag: boolean; onInput(v: string): void; onCommit(): void}`): space-separated tags; a popup lists `known` tags starting with the token under the caret (`↑/↓`, `Tab`/`Enter` accept); with `flag`, tokens not in `known` get `--warn` underline and the title "not a label in GitLab". The editor passes `known` = the repo's `RepoView.labels` ∪ tags used by that repo's issues, `flag` = `!local && labels !== null` (Decision 9); `unknown_tags` from the summary are flagged after a save either way.

- [ ] **Step 1: Failing e2e** `stage4-editor.spec.ts` (helpers from `e2e/helpers.ts`; issue api#9 `Upgrade ORM to 3.x`, file `work/example/api/9-upgrade-orm-to-3-x.md` — find it by `iid: 9` with a glob if the slug differs):
  - `the editor shows the issue's fields` (open `/issue?address=me%3Aapi%239`: title input value `Upgrade ORM to 3.x`, column `backlog`, priority `!!!`);
  - `a field is written when it is left` (title → `Upgrade ORM to 3.2`, `Tab` → file `title: Upgrade ORM to 3.2`; `sameOutside` allows only `title:`/`updated:`);
  - `untouched fields reload and the typed field offers both versions` (focus title, type ` later` without leaving; Node rewrites the file's `priority:` to `1` and `title:` to `ORM upgrade (outside)` → within 5 s the priority shows `!` and `BothVersions` shows both titles; `Keep mine` → file title `Upgrade ORM to 3.2 later`; second round with `Take the file's` → input shows the file's title, file unchanged);
  - `c closes and reopens, m picks a column` (focus outside inputs; `c` → `closed: true` in the file; `c` again → false; `m`, pick `todo` → `column: todo`);
  - `a hand-made local issue keeps its editor tab when it is numbered` (write `home/misc/mgmt/new-draft.md` as a copy of `1-plan-offsite.md` without its `iid:` line and with `title: Draft idea`; open `/issue?address=me%3Amgmt%23new-draft`; click the top bar's Apply (list edits waiting) → URL matches `address=me%3Amgmt%23\d+`, the tab still shows `Draft idea`, only one tab for it).
- [ ] **Step 2:** `npm run e2e` → the new tests FAIL.
- [ ] **Step 3:** Implement.
- [ ] **Step 4:** Checks pass, incl. `npm run e2e`.
- [ ] **Step 5:** Commit `web: issue editor — fields saved on leaving, reload and both versions, follows renames`.

---

### Task 8: Bulk bar on List and TODO selections (UI, parallel, wave 2)

**Files:**
- Create: `web/src/ui/BulkBar.tsx`, `web/src/ui/bulk.css`, `web/e2e/stage4-bulk.spec.ts`
- Modify: `web/src/views/project/ListMode.tsx` (replace the `list-selbar`), `web/src/views/todo/TodoView.tsx` (the "n selected" span becomes the bar)

**Interfaces:**
- Consumes: Task 4, `bulkEdit`/`undoEntry` (Task 1), `ColumnPicker`, `HeadingPicker`, `PriorityCell`, `useIssueMap`, `useTodo`, `useConfig`, selection store, `registerCommands`.
- Produces:
  - `BulkBar(props: {tabId: string; context: "list" | "todo"; ids: ReadonlySet<string>; onClear(): void; ref?(h: BulkBarHandle): void})` with `interface BulkBarHandle { open(what: "column" | "addTag" | "due" | "estimate" | "heading"): void; run(a: BulkAction): void }`. One row (`var(--row)` high): `N selected`; Column ▾; `+tag`; `−tag` ▾ (`tagsInSelection`); Priority ▾ (none, !, !!, !!!); Due (input, empty clears); Estimate (input, empty clears); Close; Reopen; To TODO ▾ (list only); Remove from TODO; `Delete…`; `×` clear. TODO context hides Column and To TODO (issue lines there take them, but the TODO is about order; Decision 10 keeps the TODO bar to what tasks share).
  - `Delete…` shows an inline confirm in the bar: `Delete N issues? Only local and not-yet-pushed ones; others are skipped.` `Delete` / `Cancel` (Decision 7).
  - After a response: a result line under the bar — `6 changed · 2 skipped` (+ `ignored` count from `bulkRequest`), a `Skipped` disclosure listing `label: reason`, and `Undo` (calls `undoEntry(entry_id)`); it stays until the next bulk action or `×`. Selection is kept after an action (Decision 10).
  - Keys while the selection is non-empty (registered after the view's own handlers so they win): `m`, `#`, `d`, `s`, `T`/`t` (list) open the bar's picker/input; `0`–`3` run priority; `c` runs `closeOrReopen`; `Delete` in the TODO runs remove-from-TODO (as for one line), in List it opens the delete confirm; `X` selects all shown / clears; `Escape` clears the selection.

- [ ] **Step 1: Failing e2e** `stage4-bulk.spec.ts`:
  - `bulk priority on several list rows is one request and one undo` (open the `work list`; select api#11, api#12, api#14 by checkbox; Priority → `!!!`; one `POST /api/issues/bulk` seen; the three files have `priority: 3`; result line `3 changed`; `Undo` → the three files back to their earlier priorities byte for byte);
  - `skipped issues are listed with the reason` (select api#1 (on the TODO) and api#11; To TODO → `Later`: result `1 changed · 1 skipped`, the skipped list names `api#1`; TODO.md gains the api#11 line under `## Later` only);
  - `bulk on the TODO takes plain tasks` (in the TODO, `x` on `pick up parcel #errand` and `learn to sharpen knives`; `c` → both lines struck in TODO.md; `Ctrl+Z` (focus outside fields) → both lines back byte for byte);
  - `bulk delete is behind a confirmation` (select api#20 and web#14; `Delete…` → confirm text visible; `Cancel` → files still there; `Delete…` → `Delete` → both files gone; `Undo` → both back with the same numbers);
  - `X selects all shown and Escape clears` (List with filter `#a11y`: `X` → `N selected` equals the shown count; `Escape` → bar gone).
- [ ] **Step 2:** → FAIL. **Step 3:** Implement. **Step 4:** Checks pass, incl. `npm run e2e`.
- [ ] **Step 5:** Commit `web: bulk edit bar on List and TODO selections, skipped listed, one undo`.

---

### Task 9: Dock: Log (UI, parallel, wave 2)

**Files:**
- Modify (fill): `web/src/dock/LogPanel.tsx`
- Create: `web/src/dock/log.css`, `web/e2e/stage4-dock-log.spec.ts`

**Interfaces:**
- Consumes: `useLog`, `getLog`, `undoEntry` (Task 1); Task 5 (`entrySummary`, `changeLines`, `undoneIds`, `resolvableAddresses`, `timeLabel`, `fmtValue`); Task 2 (`hunkLines`, `collapse`); `showConflict` (Task 6); `useIssueMap`, `focusedTab`, selection `cursor`, `openView`.
- Produces: `LogPanel()`:
  - Header: segmented filter `All | Not pushed | Sync | This issue` (`LogFilter`); "This issue" uses the focused tab's issue (issue tab address, else the cursor's address; Decision 14), disabled with a title when there is none.
  - Rows (newest first, one `var(--row)` line each): time (`timeLabel`), origin, kind, short refs (links: open the issue tab), `entrySummary`, and on the right: `undone` (dim) when in `undoneIds`; `Undo` button when `undoable`, disabled with `title = undo_refusal` when not and the entry is `app`/`cli`; `Resolve` per `resolvableAddresses` (calls `showConflict(address)`).
  - Click a row: expands its `changeLines` (field `old → new` via `fmtValue`; description: `+a −r` with the hunks as diff text lines, collapsed) and its report entries.
  - Paging: the first 100 from `useLog`; `More` loads `getLog({…, before: next_before})` and appends; a `log` event refetches the first page and drops loaded extra pages (Decision 13).
  - Empty: "Nothing logged yet" / "No edits waiting to be pushed" (Not pushed).

- [ ] **Step 1: Failing e2e** `stage4-dock-log.spec.ts`:
  - `an edit shows in the log and can be undone there` (select api#15 on the work board; Preview priority → `!!!`; `L` → Dock: Log; the newest row reads `edit api#15: priority`; expand → `priority ! → !!!`-style line (`fmtValue` of old and new); `Undo` → the file's `priority:` back to its earlier value; that row shows `undone` and a new `undo` row is on top);
  - `filters narrow the log` (`This issue` with the cursor on api#15 → only rows naming api#15; `Sync` → no rows or only sync kinds; `Not pushed` → "No edits waiting to be pushed" (local remotes never count));
  - `an undo row has no Undo button` (its button absent or disabled with title `an undo can't be undone`).
- [ ] **Step 2:** → FAIL. **Step 3:** Implement. **Step 4:** Checks pass, incl. `npm run e2e`.
- [ ] **Step 5:** Commit `web: Dock Log — filters, details, Undo where allowed, Resolve on conflicts`.

---

### Task 10: Dock: Sync (UI, parallel, wave 2)

**Files:**
- Modify (fill): `web/src/dock/SyncPanel.tsx`; `web/src/shell/TopBar.tsx` (progress text)
- Create: `web/src/dock/sync.css`, `web/e2e/stage4-dock-sync.spec.ts`

**Interfaces:**
- Consumes: `startSync` (Task 1), `useServerState` (`state.sync`), `useConfig`, `reportOf`, `timeLabel` (Task 5), `openView`, `showDock` (Task 6).
- Produces:
  - `SyncPanel()`: a form row — Scope select (`all`, `workspace: <name>` per workspace, `remote: <name>` per remote, local ones marked `local`); `Dry run` checkbox; `With closed` checkbox (`all_closed`); Label mode select (`as configured` → `null`, `refuse`, `project`, `group`; Decision 15); buttons `Pull` (`push: false`) and `Sync` (`push: true`), disabled while `running`. Request: `{push, dry_run, all_closed, new_labels, workspaces: [ws] | null, remotes: [r] | null}`.
  - Progress while running: phase, remote, repo, `done/total` and a 2 px bar (`--accent`).
  - Last report (`state.sync.last`): started–finished times, `dry run` badge from `params.dry_run`, ok or `error`; entries grouped by `where`, each `msg` with its address as a link opening the issue tab (kind `conflict` in `--special`, `refused`/`warning` in `--warn`); renames as `old → new` links; empty report → "Nothing to do".
  - `TopBar.tsx`: while running, the progress text becomes a button `syncing <done>/<total>` that calls `showDock("sync")`; the full progress lives in the dock (stage 3 decisions: "Moves to Dock: Sync in stage 4").

- [ ] **Step 1: Failing e2e** `stage4-dock-sync.spec.ts`:
  - `a dry run on a local-only folder reports and changes nothing` (snapshot TODO.md and `work/example/api/1-fix-login-timeout.md`; `S` → Dock: Sync; scope `all`, `Dry run` on; `Sync` → the `POST /api/sync` body equals `{push: true, dry_run: true, all_closed: false, new_labels: null, workspaces: null, remotes: null}`; within 10 s the last report shows `dry run` and `Nothing to do` (or its entries) and ok; both files byte for byte unchanged);
  - `scope options list workspaces and remotes` (`home`, `work`, `me (local)`, `side (local)`); choosing `remote: me` + Pull → body `{push: false, remotes: ["me"], workspaces: null, …}`.
- [ ] **Step 2:** → FAIL. **Step 3:** Implement. **Step 4:** Checks pass, incl. `npm run e2e`.
- [ ] **Step 5:** Commit `web: Dock Sync — scope, dry run, closed, label mode, live progress, last report`.

---

### Task 11: Dock: Conflicts (UI, parallel, wave 2)

**Files:**
- Modify (fill): `web/src/dock/ConflictsPanel.tsx`
- Create: `web/src/dock/conflicts.css`, `web/e2e/stage4-dock-conflicts.spec.ts`

**Interfaces:**
- Consumes: `useConflicts`, `resolveConflict` (Task 1), `conflictFocus` (Task 6), `lineDiff` (Task 2), `fmtValue` (Task 5), `useIssueMap`, `openView`.
- Produces: `ConflictsPanel()`: one block per `ConflictView` (short ref link, title from the summary); per `ConflictFieldView` one row: field, `note` (dim), `Mine: <fmtValue>`, `GitLab's: <fmtValue>` (description: both collapsed into a `lineDiff(theirs, mine)`), buttons `Mine`, `GitLab's`, `Edit…` (inline input, textarea for description, prefilled with mine; `Save` sends `take: "value"`). Each choice is one `resolveConflict({address, field, take, value?, revision})` with the view's `revision`; after it the list refetches (the next field of the same issue gets the new revision). `conflictFocus()` scrolls to and outlines that issue's block. Empty: "No conflicts".

- [ ] **Step 1: Failing e2e** `stage4-dock-conflicts.spec.ts` (the fixture has no GitLab, so `GET /api/conflicts` is fulfilled by `page.route` with one conflict for `me:api#17` — fields `title` (mine `Rotate signing keys`, theirs `Rotate keys yearly`) and `description` — and `POST /api/issue/resolve` is fulfilled with a canned `IssueResponse` while the request body is recorded):
  - `conflicts list per field with both values` (`C` → both values visible; the description diff shows `-`/`+` lines);
  - `choosing GitLab's sends one resolve with the revision` (click `GitLab's` on title → body `{address: "me:api#17", field: "title", take: "theirs", revision: <mocked>}`);
  - `an edited value is sent as value` (`Edit…`, type `Rotate keys`, `Save` → `take: "value", value: "Rotate keys"`);
  - `no conflicts says so` (route unrouted → "No conflicts").
- [ ] **Step 2:** → FAIL. **Step 3:** Implement. **Step 4:** Checks pass, incl. `npm run e2e`.
- [ ] **Step 5:** Commit `web: Dock Conflicts — mine, GitLab's or an edited value per field`.

---

### Task 12: Dock: Labels (UI, parallel, wave 2)

**Files:**
- Modify (fill): `web/src/dock/LabelsPanel.tsx`
- Create: `web/e2e/stage4-dock-labels.spec.ts`

**Interfaces:**
- Consumes: `getLabels`, `createGroupLabels` (Task 1), `useConfig`, `reportOf` (Task 5).
- Produces: `LabelsPanel()`: `Check labels` button (runs `getLabels({})` on demand only, since it calls GitLab; Decision 16); result: per repo `missing` (`--warn`), `project_only`, `created`; report entries; per **GitLab** remote (`!local`) a `Create missing as group labels` button with an inline confirm `Create the missing labels as group labels on <remote>?` `Create` / `Cancel` → `createGroupLabels(remote)` and the result replaces the shown one. With no GitLab remote: "Only local remotes: tags are free there, nothing to check." (the button stays). Errors (a remote down) show the message.

- [ ] **Step 1: Failing e2e** `stage4-dock-labels.spec.ts`:
  - `local-only folder says labels are free` (`B` → the message; no create button);
  - `checking labels sends X-Iss and shows the result` (`Check labels` → the `GET /api/labels` request has header `x-iss: 1`; the panel shows an empty result without error);
  - `create-group per GitLab remote` (`GET /api/config` fulfilled by `page.route` with an extra remote `work` `local: false`; `POST /api/labels/create-group` fulfilled and recorded → button visible for `work` only; confirm → body `{remote: "work"}`).
- [ ] **Step 2:** → FAIL. **Step 3:** Implement. **Step 4:** Checks pass, incl. `npm run e2e`.
- [ ] **Step 5:** Commit `web: Dock Labels — iss labels report, create group labels per remote`.

---

### Task 13: New issue dialog (UI, parallel, wave 2)

**Files:**
- Modify (fill): `web/src/ui/NewIssueDialog.tsx`
- Create: `web/src/ui/dialog.css`, `web/src/lib/newIssue.ts`, `web/e2e/stage4-new.spec.ts`
- Test: `web/src/lib/newIssue.test.ts`

**Interfaces:**
- Consumes: `newIssue` (Task 1), `newIssueOpen`/`closeNewIssue` (Task 6), `useConfig`, `useIssueMap`, `focusedTab`, `cursor`, `openView`, `@kobalte/core/dialog`.
- Produces:
  - `newIssue.ts`: `const LAST_REPO_KEY = "iss.newIssue.repo.v1"`; `defaultRepo(ctx: {view: View | null; cursorIssue: IssueSummary | undefined; last: string | null}, config: ConfigView): string | null` — issue view or a cursor issue → its repo, when the view's scope contains it; project view with repo scope → that key; project scope → `last` if in that project, else its first repo; workspace scope → `last` if in it, else its first repo; TODO / all → the cursor issue's repo, else `last` if it still exists, else the first repo of the config. Repo keys are `RepoView.key` (`workspace/project/name`), which `POST /api/issue/new` takes as `where`.
  - `NewIssueDialog()`: Kobalte `Dialog` (Decision 18) titled `New issue`: repo `<select>` grouped by workspace/project (local repos marked), the one-line input (placeholder `Title #tag !! [2026-12-20] est:2h`, autofocused), optional description `<textarea class="mono">`. `Enter` in the line or `Ctrl+Enter` anywhere creates; the button `Create and open` (key `Alt+Enter`) also opens the issue tab. On success: notice `created <short_ref>`, the repo saved under `LAST_REPO_KEY`, dialog closed and cleared. A refusal keeps the dialog and shows the message inside it. `Escape` closes (text kept until the next open of the same session).

- [ ] **Step 1: Failing tests** `newIssue.test.ts`: `repo scope wins`; `issue view uses its repo`; `workspace scope prefers last when inside`; `todo uses the cursor issue`; `falls back to the first repo`; `a last repo that no longer exists is ignored`.
- [ ] **Step 2: Failing e2e** `stage4-new.spec.ts`:
  - `n on the home board creates in mgmt by default` (open `home board` via the `+` menu; `n` → repo shows `home/misc/mgmt`; line `Call plumber #todo !! est:1h`, description `Kitchen sink leaks`; `Enter` → a file `home/misc/mgmt/*-call-plumber.md` has `priority: 2`, `estimate: 1h`, `column: todo` and the body `Kitchen sink leaks`; the board shows `Call plumber` under `todo`);
  - `default repo follows the cursor in a list` (work list, cursor on web#2, `n` → `work/example/web`);
  - `create and open opens the editor tab` (`Create and open` → a tab with the new title focused);
  - `a refusal stays in the dialog` (empty line → message shown, dialog still open).
- [ ] **Step 3:** → FAIL. **Step 4:** Implement. **Step 5:** Checks pass, incl. `npm run e2e`.
- [ ] **Step 6:** Commit `web: new issue dialog (n) with the iss new line syntax and default repo`.

---

### Task 14: Search view (UI, parallel, wave 2)

**Files:**
- Modify: `web/src/views/project/ProjectView.tsx`
- Create: `web/src/views/project/SearchBar.tsx`, `web/src/state/searchStore.ts`, `web/e2e/stage4-search.spec.ts`

**Interfaces:**
- Consumes: `useSearch` (Task 1), ListMode's `note` prop (Task 6), the `#search-<tabId>` id the `search` command focuses (Task 6).
- Produces:
  - `searchStore.ts`: `searchText(tabId): string`, `setSearchText(tabId, text): void` (per tab, not persisted; Decision 19).
  - `SearchBar(props: {tabId: string})`: `<input id="search-<tabId>" class="ctl" placeholder="search titles, descriptions, comments">` in the view head of a project view whose scope is `all`; debounced 250 ms into the store; shows `N hits` and `first 500` when `truncated`.
  - `ProjectView.tsx`: for scope `all` with search text: candidates = every issue among the hits (closed ones included while searching, Decision 19), then the tab's filter as before; List mode forced while searching (Board button disabled with a title); `note` = the hit's snippet with the matched fields (`description: …`). Without search text, unchanged.

- [ ] **Step 1: Failing e2e** `stage4-search.spec.ts`:
  - `F opens the search view with the box focused` (`F` → a tab `all list`, focus in `#search-…`);
  - `text in a description is found by the server` (type `pasted instruction` → exactly one row, `mgmt#1`, its note contains `pasted instruction`; one `GET /api/search?q=pasted+instruction…` seen);
  - `the filter narrows the hits` (filter `-is:local` → no rows; clear → one);
  - `clearing the search shows all issues again` (row count back to the pre-search count).
- [ ] **Step 2:** → FAIL. **Step 3:** Implement. **Step 4:** Checks pass, incl. `npm run e2e`.
- [ ] **Step 5:** Commit `web: search view — server full-text search in the all-issues list`.

---

### Task 15: Config files view (UI, parallel, wave 2)

**Files:**
- Modify (fill): `web/src/views/config/ConfigFilesView.tsx`
- Create: `web/e2e/stage4-config.spec.ts`

**Interfaces:**
- Consumes: `useConfigFiles` (Task 1).
- Produces: `ConfigFilesView(props: {tab: Tab; focused: boolean})`: header `config files` and the dim note `Read-only here; edit them in your editor (the YAML schema helps).`; per `ConfigFile` its `path` (with a Copy button) and the text in a `<pre class="mono">` (no editing control; tokens are already redacted by the server). Refreshes on `config` events (Task 1).

- [ ] **Step 1: Failing e2e** `stage4-config.spec.ts`: `config files open from the + menu, read-only` (`+` → `Config files` → URL `/config`, a block `iss.yaml` containing `local: true`, a block for `work/example/project.yaml`; no `textarea` or `[contenteditable]` inside the view); `the URL opens it` (`/config` → the tab).
- [ ] **Step 2:** → FAIL. **Step 3:** Implement. **Step 4:** Checks pass, incl. `npm run e2e`.
- [ ] **Step 5:** Commit `web: read-only config files view`.

---

### Task 16: Editor description and not-pushed strip (UI, parallel, wave 3)

**Files:**
- Modify (fill): `web/src/views/issue/DescriptionPane.tsx`, `web/src/views/issue/NotPushedStrip.tsx`
- Create: `web/src/views/issue/description.css`, `web/e2e/stage4-editor-text.spec.ts`

**Interfaces:**
- Consumes: `Editor` (Task 7), `notPushedRows` (Task 3), `lineDiff`, `collapse`, `diffStats` (Task 2), `fmtValue` (Task 5), `renderMarkdown`, `BothVersions` (Task 7).
- Produces:
  - `DescriptionPane`: mode switch `Source | Preview | Side` (stored in `localStorage["iss.editor.descMode.v1"]`, default `side`; Decision 24); `<textarea class="mono" id="desc-<tabId>">` bound to `ed.value("description")`, `onInput` → `ed.edit`, `onBlur` → `ed.leave`; the preview is `renderMarkdown(value)`; a clash on the description shows `BothVersions` above the textarea; `saving…`/`saved` hint (dim, 11 px) from `ed.busy()`.
  - `NotPushedStrip`: hidden when `notPushedRows` is empty and the issue is not `new_issue`; `new_issue` → one row `Not in GitLab yet: created on the next sync` (Decision 8); else one row per field: `<field>: <old> → <now>` (`fmtValue`; `closed` as open/closed) and `Revert` (`ed.revert(field)`); description: `description: +a −r lines`, a `Diff` toggle showing `collapse(lineDiff(base, now))` as text lines (`-` in `--warn`, `+` in `--ok`), and `Revert`. `.pending` left border (2 px `--warn`).

- [ ] **Step 1: Failing e2e** `stage4-editor-text.spec.ts`:
  - `the description is written after a pause in typing` (api#10: type `Cache **per role**` in the textarea without leaving it, wait 1.5 s → the file's body has it; the preview shows `<strong>per role</strong>`);
  - `a trailing newline survives a pause save` (type `line one` + `Enter`, wait 1.5 s → the textarea's value ends with `"\n"`, caret at the end (type `line two` → value `…line one\nline two`); the file is saved trimmed);
  - `switching tab right after typing still saves` (type ` now`, immediately click another tab → within 3 s the file has ` now`);
  - `the not-pushed strip shows old values, a diff, and reverts a field` (`page.route` on `GET /api/issue?address=me%3Aapi%2318` returns the real response with `unpushed: ["title", "description"]`, `base: {title: "Slow query", description: "old line\n"}`, and `new_issue: false, local: false`; the strip shows `title: Slow query → Slow query on /orders`; `Diff` shows `-old line` and `+` lines; `Revert` on title → `POST /api/issue/edit` with `changes: {title: "Slow query"}` and the file's title becomes `Slow query`).
- [ ] **Step 2:** → FAIL. **Step 3:** Implement. **Step 4:** Checks pass, incl. `npm run e2e`.
- [ ] **Step 5:** Commit `web: editor description (source, preview, side by side), not-pushed strip with revert and diff`.

---

### Task 17: Editor comments, read-only fields, delete (UI, parallel, wave 3)

**Files:**
- Modify (fill): `web/src/views/issue/CommentsPane.tsx`, `IssueFacts.tsx`, `EditorActions.tsx`
- Create: `web/src/views/issue/comments.css`, `web/e2e/stage4-editor-comments.spec.ts`

**Interfaces:**
- Consumes: `Editor` (Task 7), `deleteIssue` (Task 1), `useTodo`, `closeTabById` (`shell/TabStrip.tsx`), `renderMarkdown`, `timeLabel` (Task 5).
- Produces:
  - `CommentsPane`: comments oldest first (author, `timeLabel(created)`, rendered body), read-only; then the new-comment box: `<textarea>` and `Add comment` (`Ctrl+Enter`) → `ed.comment(text)`; cleared on success (Decision 6). Local repo: hint `Filed at once`. GitLab repo: hint `Posted on the next sync`; when `issue.new_comment` is non-empty it is shown as `Waiting for sync:` with `Edit` (loads it into the box; adding replaces it, as the server does) and `Remove` (`ed.comment("")`).
  - `IssueFacts` (one dim 11 px line): author, assignees, milestone, updated (`timeLabel`), `Open in GitLab` link (`url`, `target="_blank" rel="noopener noreferrer"`, only when set), file path with a Copy button.
  - `EditorActions`: `Delete…` only when `issue.local || issue.new_issue`; inline confirm `Delete <short_ref>? Removes the file and its N TODO line(s). Ctrl+Z undoes.` (`N` = TODO lines with this address) `Delete` / `Cancel`; success → `closeTabById(ed.tabId)` and notice `deleted <short_ref>`.

- [ ] **Step 1: Failing e2e** `stage4-editor-comments.spec.ts`:
  - `a comment on a local issue is filed at once` (mgmt#4: type `Called the accountant`, `Ctrl+Enter` → the comment list shows it with the author; the file has it under `## Comments`; the box is empty);
  - `read-only fields are shown, not editable` (author and path `home/misc/mgmt/4-sort-tax-papers.md` visible; no input for them);
  - `delete a local issue behind a confirmation, Ctrl+Z brings it back` (api#16: `Delete…` → confirm; `Cancel` → file exists; `Delete…` → `Delete` → the file is gone and the tab closed; `Ctrl+Z` → the file is back with the same name);
  - `a GitLab issue has no Delete` (`page.route` on `GET /api/issue?address=me%3Aapi%2317` with `local: false, new_issue: false` → no `Delete…` button).
- [ ] **Step 2:** → FAIL. **Step 3:** Implement. **Step 4:** Checks pass, incl. `npm run e2e`.
- [ ] **Step 5:** Commit `web: editor comments box, read-only fields, delete for local and unpushed issues`.

---

### Task 18: Browser test of the full main loop, screenshots

**Files:**
- Create: `web/e2e/stage4-loop.spec.ts`
- Modify: `web/e2e/shell.spec.ts` (remove its `screenshots` test; it moves here)

**Interfaces:**
- Consumes: everything above; `e2e/helpers.ts`.
- Produces: `stage4-loop.spec.ts` (`test.describe.configure({mode: "serial"})`), design Testing's main loop on web issues only:
  - `open an issue from the board in the editor` (work board, click web#3 `Keyboard shortcuts help`, `Enter` → editor tab with that title);
  - `send it to the TODO` (back on the board, `t` → `Later` (picker if asked) → TODO.md has the `[web#3]` line under `## Later`);
  - `edit it in the editor` (title → `Keyboard shortcuts help page`, `Tab`; description `Shortcut list for **power users**`, wait 1.5 s → file has both; the TODO row shows the new title within 5 s);
  - `bulk edit several` (work list: select web#5, web#6, web#8; Priority `!!` → all three files `priority: 2`; result `3 changed`);
  - `undo with Ctrl+Z` (focus the list, `Ctrl+Z` → the three files back byte for byte; Dock: Log shows the bulk entry as `undone`);
  - `sync dry run on the local-only folder` (`S`, `Dry run`, `Sync` → `Nothing to do`, TODO.md unchanged);
  - `new issue` (`n` with the cursor on web#3 → repo `work/example/web`; `Shortcut cheat sheet #todo !` → file `work/example/web/*-shortcut-cheat-sheet.md`);
  - `search finds the description typed earlier` (`F`, `power users` → one row `web#3`).
  - `screenshots` (only with `E2E_SCREENS`; viewport 1600×1000; for `dark` and `light`: `stage4-main-<theme>.png` (TODO + board + Preview), `stage4-bulk-<theme>.png` (work list with three selected and the bar's result line), `stage4-editor-<theme>.png` (`/issue?address=me%3Amgmt%231` with the description in Side mode), `stage4-log-<theme>.png` (Dock: Log open, dock height 300), `stage4-sync-<theme>.png` (Dock: Sync with the last report), `stage4-new-<theme>.png` (the dialog open), `stage4-search-<theme>.png`; fonts ready before each shot; the screenshot run must not change files — take them on the state the tests left, with selection and dialog undone after).

- [ ] **Step 1:** Write the spec; move the screenshot test.
- [ ] **Step 2:** `npm run e2e` in `web/`. Each failure is a bug in Tasks 6–17: fix it in that task's files and name them in the commit message. Expected: all pass (stage 3's 15 + the stage 4 specs; `screenshots` skipped).
- [ ] **Step 3:** The specs share one fixture, so run the full suite with screenshots: `E2E_SCREENS=<session scratchpad>/screens npm run e2e` → 14 PNGs written; look at each (dark and light; editor, log, bulk bar legible, rows 22 px, no element over another).
- [ ] **Step 4:** `npm run typecheck && npm test && npm run build` pass; `git status --short` shows nothing left by the run outside ignored paths.
- [ ] **Step 5:** Commit `web: browser test of the full main loop (editor, bulk, undo, sync dry run, new issue, search); stage 4 screenshots`.

---

### Task 19: Decisions file

**Files:**
- Modify: `docs/superpowers/plans/2026-12-10-web-app-decisions.md` (append `## Stage 4: frontend rest`: the Decisions below in short, notes from the build, differences from the design, "Existing tests changed:" — the moved screenshot test in `e2e/shell.spec.ts` and any stage 3 unit test whose expectation changed (hints lists in `keys.test.ts`), each with its reason)

- [ ] **Step 1:** Write the section.
- [ ] **Step 2:** In `web/`: `npm run typecheck && npm test && npm run build && npm run e2e`; at the repo root `uv run pytest -q` (no Python changed; the build output must not break the server tests).
- [ ] **Step 3:** Commit `docs: stage 4 decisions`.

---

## Decisions

Places where the design leaves a choice; each picks the reading closest to the design and its purpose (100+ issues from several GitLab servers, the cross-server TODO as the main screen with local tasks beside real issues, far denser than GitLab).

1. **No Python change.** Every endpoint this stage needs exists: `/api/issue/{new,delete,edit,resolve}`, `/api/issues/bulk` (with `todo_lines`), `/api/log` (filters `all/unpushed/sync/issue`, `undoable`, `undo_refusal`), `/api/undo`, `/api/conflicts`, `/api/search`, `/api/labels` + `/create-group`, `/api/sync` (all options), `/api/config/files`, `renamed` in events and responses, `base` in the full issue. Checked against `src/iss/server/routes/` and `models.py`; a local-only `iss sync --dry-run` answers "nothing to do" (checked with the CLI).
2. **Line diff written in TypeScript, no dependency.** The log already carries description hunks (`textpatch.make_patch`), but the not-pushed strip and the conflicts panel compare two whole texts (`base` vs current, mine vs theirs), which the server doesn't diff. An LCS over lines with a size cap is ~60 lines and tested; a diff package would be the only new dependency.
3. **Editor state per tab, in a store.** Inactive tabs unmount (`TabGroups` renders the active tab only), so drafts and an open both-versions choice are kept by tab id, which also survives `renamed` (the tab's address changes, its id doesn't). Pruned when the tab is gone.
4. **Saves are serialized per editor and built when they run**, so each carries the revision of the previous response (Review Focus 3). A 409 with the current issue whose field did *not* move on disk (something else in the file changed) is sent once more with the new revision: the decision is made again on current data, which is what stage 3's "no blind retry" protects. If the field moved, both versions are shown instead.
5. **Autosave moments:** single-line fields on blur and Enter; pickers (column, priority) and Close at once; the description after 1000 ms without typing, on blur and when the editor unmounts. Escape in a single-line field drops the draft. No Save button (design).
6. **The comment box has an `Add comment` button (Ctrl+Enter).** A comment is a message, not a field: autosaving a half-typed comment would file it at once on a local repo, where filed comments can't be undone. The design's "no Save button" is about fields.
7. **Confirmations are inline** (delete in the editor, bulk delete, create group labels): a strip with the consequence and two buttons, not a modal; delete is also undoable from the log or with Ctrl+Z.
8. **Not-pushed strip for an issue not yet in GitLab** shows one line ("created on the next sync"): every field differs and there is no snapshot to show or revert to.
9. **Tag completion** offers the repo's labels from the last sync (`RepoView.labels`) and the tags its issues use; a typed tag is flagged live only on a GitLab repo whose labels are known; after a save the server's `unknown_tags` is the truth. Local repos have free tags (design 1.1), so nothing is flagged there.
10. **Bulk keys act on the selection when there is one** (`m # d s t/T 0–3 c Delete`), so the stage 3 keys keep working at scale; `c` closes when any selected item is open, else reopens; the selection stays after an action so a second change can follow; `Escape` clears; `X` selects all shown (2.7 "select all filtered"). The TODO bar leaves out Column and To TODO, which plain tasks can't take; the server would skip them anyway.
11. **The bulk result stays visible** under the bar (changed/skipped counts, the skipped with reasons, `Undo`) until the next bulk action or dismissal; a status-line notice would expire before a list of skips is read.
12. **Ctrl+Z undoes the newest own operation** — origin `app`, not an undo, not undone — and pressing it again walks further back. If that operation can't be undone, it says why and stops (Review Focus 5). CLI operations are not "own" for Ctrl+Z (a terminal command undone by a key in the browser would surprise); the Log's Undo button covers them.
13. **Log paging:** 100 entries, then `More` (by `next_before`); a `log` event refetches the first page and drops extra pages, so the newest is always right.
14. **Log "This issue"** is the focused tab's issue: the editor tab's address, else the cursor's issue.
15. **Sync scope is one of all / one workspace / one remote** (design wording); label mode defaults to "as configured" (`new_labels: null`, the remote's own setting). The top bar's Pull and Sync keep the defaults; the full progress moves to Dock: Sync and the top bar shows `syncing n/m` as a link to it (stage 3 decisions said it would move).
16. **Labels are checked on demand only:** the check calls every GitLab server, so it runs when the button is pressed, never when the tab opens.
17. **Conflict values are shown with the log's formatting** (`fmtValue`), descriptions as a diff; "edited" starts from mine. One request per field choice; the list is refetched after each, so the next field uses the new revision.
18. **New issue is a Kobalte dialog**, not inline: it has three inputs and is reached from any view; the design calls it a dialog. Enter creates, `Create and open` also opens the tab; the last repo is remembered for TODO and all-issues views.
19. **Search lives in the all-issues list** (design: a project view with scope "all"): a search box in its header, server hits intersected with the local filter, closed issues included while searching (finding old issues is what full-text search is for), snippets in the title cell, `F` to get there. The text is kept per tab, not in the URL or storage.
20. **Config files are a view tab** (`/config`, from the `+` menu and the config-error banner), read-only text as the server serves it (tokens redacted).
21. **Dock tab keys `P L S C B`** (Shift+letter): 2.8 says everything has a key; `Alt+letter` collides with Firefox's menu keys, `Ctrl+Shift` is refused by the key resolver (stage 3).
22. **One e2e spec per feature** (`e2e/stage4-*.spec.ts`, after `shell.spec.ts` alphabetically), each on its own issues (table under Parallel work), so parallel tasks never edit one spec and the order of files doesn't matter. Shared helpers move into `e2e/helpers.ts`. Conflicts, the not-pushed strip, labels creation and a GitLab issue's missing Delete are driven by `page.route` mocks: the fixture has no GitLab and must stay offline.
23. **Editor layout:** fields in one dense row under a 14 px title; description and comments side by side from 1100 px tab width (container query), stacked below that; read-only facts in one 11 px line.
24. **Description mode** defaults to side by side (source left, preview right) and is remembered in the browser.
25. **Renames:** the layout already follows (`renameAddresses`); this stage adds the editor state (Decision 3) and every tab's selection and cursor (`renameInSelections`).

## Coverage

| design bullet (stage 4 part) | task |
|---|---|
| 2.5 Editor: title; column; tags with completion, unknown flagged; priority; due; estimate; close/reopen | 7 (TagInput, Decision 9) |
| 2.5 Editor: description as markdown source, with preview and side-by-side | 16 |
| 2.5 Editor: comments read-only, new-comment box (next sync; local filed at once) | 17 (Decision 6) |
| 2.5 Editor: read-only assignee, milestone, author, updated, link to GitLab, file path | 17 |
| 2.5 Editor: delete for local and not-yet-pushed only, behind a confirmation | 17 (Decision 7) |
| 2.5 Editor: not-pushed strip, old value, Revert per field, description diff | 3, 16, 2 (Decision 8) |
| 2.5 Editor: written when the field is left; description after a pause; no Save button | 3, 7, 16 (Decision 5) |
| 2.5 Editor: file changes underneath → untouched fields reload, typed field shows both versions | 3, 7 (Review Focus 1) |
| 2.5 Editor tabs follow `renamed` | 3, 6, 7 (Decisions 3, 25) |
| 2.5 Dock: Log — newest first; filters all / not pushed / sync / this issue | 1, 5, 9 |
| 2.5 Dock: Log — Undo where allowed; Resolve on conflict lines | 1, 5, 9 |
| 2.5 Dock: Sync — sync or pull; all / workspace / remote; dry run; with closed; label mode | 1, 10 |
| 2.5 Dock: Sync — live progress; last report with links to issues | 10 |
| 2.5 Dock: Conflicts — `conflict:` or merge markers; per field mine / GitLab's / edited; writes and clears | 1, 11 |
| 2.5 Dock: Labels — `iss labels` report; `--create-group` per remote; `X-Iss` sent | 1, 12 |
| 2.5 New issue — dialog from any view (`n`), repo default from focused view, `iss new` line syntax, optional description | 6, 13 |
| 2.6 Search view — project view scope "all" + server full-text search | 1, 6, 14 |
| 2.7 Bulk on List-mode and TODO selections (checkbox, `x`, shift-range, select all filtered) | 6 (`X`), 8 |
| 2.7 Actions: column, add/remove tag, priority, due, estimate, close, reopen, send to TODO under a heading, remove from TODO, delete (local/unpushed; others skipped and listed) | 4, 8 |
| 2.7 Plain tasks in a TODO selection (`todo_lines`) | 4, 8 |
| 2.7 One request, one log entry, one undo; skipped issues listed, the rest go through | 1, 4, 8 (Decision 11) |
| 2.8 `n` new, `Ctrl+Z` undo last own operation, keys of the new parts, hints | 1, 6, 7, 8 (Decisions 10, 12, 21) |
| 2.8 single-letter keys off in text fields; Ctrl+Z in a field is the field's | 6 |
| Non-goals: config files shown read-only (if the API offers it: `/api/config/files`) | 1, 6, 15 |
| Stage 3 deferred: top bar sync progress moves to Dock: Sync | 10 |
| Testing: browser test of the main loop (open, send to TODO, edit, bulk edit, undo) + sync dry run, new issue, search | 18 (+ feature specs 7–17) |
| Testing: screenshots of the main views, dark and light, incl. editor, log, bulk bar | 18 |

# Web app: decisions made during the build

Decisions the design (`docs/superpowers/specs/2026-12-10-web-app-design.md`) did not
settle, places where the result differs from it, and changed existing tests. Each with
its reason. Grouped by stage.

## General

- The design's header says "draft, waiting for approval"; the user's run instructions state
  it is approved. Treated as approved; the header line was left as written.
- The mockup HTML was not copied into the repository. The frontend is built from the
  design's tokens and ASCII layout (section 2.4, 2.9), which the user said is enough.

## Stage 1: core

Plan: `docs/superpowers/plans/2026-12-10-web-app-stage1-core.md`. Its "Decisions" section has
the full text and reasons of 1–20; in short:

- **Modules** `ops.py` (design's name) plus `session.py`, `todo.py`, `remote_ops.py`, `undo.py`,
  so `ops` and `todo` don't import each other and tasks could run in parallel (1).
- **Operations take `root_dir`** and load a fresh `Root` under the lock, so state is never read
  before another writer finished (2).
- **Config:** `url` stays "Field required" for GitLab remotes (existing message and test kept;
  schema no longer requires it). A local remote takes only `local` and `username`; `query:` /
  `watch:` on a local repo are accepted and do nothing, so project-wide `watch: true` keeps
  working in mixed projects (3, 4).
- **Local issues:** `updated` set by every operation that writes one, so BOARD.md's recently
  closed window works; comments get UTC time and `username:` or the OS user (5, 6).
- **Log:** kinds `delete` and `undo` added (the design had none for them); origin `sync` for the
  entries a sync makes on its own, the run itself has the caller's origin; external changes are
  one `edit` entry per writing operation (7, 8).
- **Edits:** revision checked before pending list edits apply; a new comment replaces the waiting
  text on a GitLab issue and is filed at once on a local one (a filed comment can't be undone);
  an `int` estimate is seconds, a `str` goes through `parse_dur` (9, 10, 19).
- **Undo:** description by hash check plus reversed line diff; a new issue refused while TODO.md
  links to it, so no dangling line (11, 12).
- **TODO operations** address lines by index plus an optional TODO.md revision, headings by name;
  `todo_task_to_issue` is in stage 1 because stage 2 only exposes what stage 1 provides (13).
- **Lock:** `fcntl.flock` on `.sync/lock` (the kernel drops it when a process dies), kept out of
  git by `.sync/.gitignore`; reads and dry runs take none, `iss status` does (it writes lists and
  state); a `Refused` operation still refreshes and saves before unlocking (14).
- **CLI:** no `undo`/`log` command (the design gives the CLI only `iss delete`); `iss delete`
  doesn't ask (logged and undoable); `iss check` prints `✓ <name>  local`; `iss new` on a local
  repo prints `created <path> (<address>)` (15–18).

Notes from the build:

- `todo.parse_task` repeats `lists.parse_line`'s rules for `~~` and trailing meta instead of
  sharing code: `lists.py` was off-limits to that task. A candidate for review.
- A bare address of a `remote:path` mapped twice resolves when only one of the copies has that
  issue; candidates are listed only when both do (less friction, still unambiguous).
- Workspace names are checked before external changes are applied (`session(workspaces=)`), the
  order the CLI had, so an unknown workspace writes and logs nothing.
- `iss new` now joins its words and splits them again (the operation takes one line, as the app
  will send it). The title is the same; only a quoted argument holding a space is split into
  words where it used to stay one.
- `iss new` also takes `remote:path` as `where`; if that ref is mapped more than once it stops
  with a `UserError` asking for `workspace/project/repo`.
- Tasks 14 and 16 were committed together (`f892a23`): both edited `cli.py` at the same time.
- The Task 15 commit (`f0b3d23`) alone fails 5 `tests/test_ops.py` tests (pull now logs, the
  tests expected otherwise); the next commit (`d213693`, Task 13) fixes them. Checked by running
  `test_ops.py` on that commit.
- The edit's revision check runs under the lock, through `session(before_external=...)`, so a
  stale edit is refused before any list edit is applied.
- Undo's "pushed": a field equals the base snapshot **and** a later `sync-push`/`sync-pull` log
  entry touched the address (the log, not file times). So an edit back to the synced value stays
  undoable until a sync has run. Undo is refused while the issue has an open conflict, and an
  undo entry can't itself be undone.
- Sync skipping local repos landed in Task 17 (its tests needed it); the plan had it in Task 18.
- `TodoResult` has `OpResult`'s fields but isn't a subclass: `ops` imports `todo`, so `todo`
  can't import `ops` at load time. `todo_edit_task`: `None` leaves a part unchanged, `""` clears
  `due`/`est`. Task to issue: a `#column` tag on the task sets the column, as in `iss new`.
- `iss status` keeps the conflict line for local repos: merge markers can still come from hand
  edits, though local repos never get sync conflicts.
- Bulk edit: each issue is checked fully before anything of it is written; a skipped issue is
  listed with its reason. The whole bulk is refused for an unknown TODO heading, a missing
  TODO.md (send to TODO), or delete combined with other changes. Remove-from-TODO on an issue
  not in TODO.md skips it with "not in TODO.md".

Existing tests changed:

- `tests/test_state.py::test_state_legacy_roundtrip`: the expected dump now has
  `"next_iid": null` in the repo entry (the next local number is kept in the repo's state; the
  test pins the exact dump). The only changed test function, as planned.
- `tests/test_config.py::make_root` (helper, no test function changed): `tmp_path.mkdir(exist_ok=True)`
  so new tests can build two roots in subfolders of one `tmp_path`.
- Moved, not changed: the `env` fixture to `tests/conftest.py` and `run`, `issue_file`,
  `fm_edit`, `set_remote`, `todo_lines`, `section` to `tests/helpers.py`; `tests/test_iss.py`
  imports them. `tests/test_issuefile.py` and `tests/test_config.py` only gained imports and new
  tests. `test_cli.py`, `test_model.py`, `test_schema.py` are unchanged.

Stage 1 review (fresh reviewer against the design; all seven findings fixed in `2eb907e`):

- An app edit is refused when applying pending list edits changed that issue's file ("changed
  outside the app; reload it"); the list edit is kept and logged as `external`. This replaces the
  earlier rule (revision checked only before list edits), which let an app edit overwrite a title
  typed on a BOARD.md line. `test_revision_checked_under_lock_before_list_edits` (a stage 1
  test) was changed to expect the refusal.
- Local issues never count as in conflict, even with merge-marker-like text in the description
  (`lists.in_conflict`); `iss status` drops the marker line for them.
- Local numbering also counts the `<n>-` prefix of every file name, so an unreadable file's
  number is never reused.
- `iss delete <relative path>` resolves against the current directory first.
- Undo's "pushed" also holds when the base snapshot was written after the entry (a sync that
  pushed and stopped before logging). Second granularity: an edit and a sync in the same second
  count as not pushed.
- After any exception (not only `Refused`), a writing operation still refreshes lists and saves
  state if external changes were applied; the failed operation itself is not logged.
- The JSON schema says `url` is required unless `local: true` (if/else); docs/config.md regenerated.

Left as found: the log may grow to 5500 lines before it is trimmed back to 5000 (trim slack).

## Stage 2: server

Plan: `docs/superpowers/plans/2026-12-10-web-app-stage2-server.md`. Its "Decisions" section has
the full text and reasons of 1–23; in short:

- **Layout:** subpackage `iss.server`, the only code that imports FastAPI, uvicorn or watchfiles;
  the CLI works without the `web` extra (1). The dev group repeats the web packages, so
  `uv run pytest -q` runs the server tests (20).
- **API shape:** reads are `GET`, writes `POST /api/<thing>/<verb>` with a JSON body; addresses go
  in query strings or bodies, never in a path (2). Pydantic models for every request and
  response, so `/openapi.json` is the contract for the frontend-only stages 3–4 (3).
- **Index:** every watcher batch and every finished operation runs one scan that stats all issue
  files and reparses changed ones; config or `.sync/state.json` changes reload `Root`. Events only
  for real differences (4). One full issue is read from disk on request, so its revision matches
  what an edit is checked against (22). `recent` is computed with BOARD.md's rule (23).
- **Events:** one `issues` event per scan with all changed summaries, plus `hello` on connect
  (the client refetches; no replay) and `remotes` (5).
- **Flags:** `bubble` (new comments from others) and `comment_waiting` (text under
  `## New comment`) (6).
- **Pending list edits** found by a dry-run `apply_external` on a separate `Root` (7).
- **Conflict resolution** per field in new Python, `ops.resolve_conflict`; "theirs" is the base
  snapshot; logged as `conflict`, which undo refuses (8). **`undo.undo_status`** checks a log page
  at once (9).
- **Stale edit → 409 with the current issue** (10).
- **Remote states** `local`, `ok`, `down`, `unknown` from the start-up check, each sync and
  `POST /api/check`; the design's "skipped" shows as `down` (11).
- **Config files** read-only text with `token:` values redacted; the structured view has no token
  keys (12).
- **Frontend** in `src/iss/static/` (gitignored); missing → `iss serve` says so and still starts,
  `/` answers 503 (13). `--allow-origin` for a loopback dev server (14).
- **One server per folder** via flock on `.sync/serve/lock` (15). **Stopping waits for a running
  sync** (16). **Default port 8765** (17).
- **No `status` endpoint** (it takes the lock and rewrites lists; the summaries carry the same) (18).
  **Labels check is a `GET`** though it calls GitLab; group label creation is a `POST` (19).
- **Server tests** in `tests/server/` on a folder built once per session and copied per test (21).

Notes from the build:

- Test seed: only `iss.yaml`'s GitLab URLs are rewritten to a refused port; the `url:` fields in
  issue files keep the stopped fakes' addresses (rewriting them would change revisions).
- Server tests pass `port=8777` to `create_app` (`tests/server/srv_seed.py`,
  `test_server_security.py`): the port the in-process `TestClient` apps believe they serve on,
  for the Host and Origin checks. Nothing binds it; the live uvicorn tests
  (`test_server_live.py`) pick a free port.
- A client that falls 1000 events behind has its event stream ended; it reconnects, gets `hello`
  and refetches.
- Host and Origin guard: a `Host` without the port gets 403; WebSocket connections are closed with
  code 1008 (none are served).
- Static files: a path with `..` gets 404; with `index.html` missing, files that exist are still
  served and every other path answers 503 with the "frontend not built" page.
- The watcher has a `ready` event, set once watchfiles polls its stop event (its watches are
  registered by then) or the watcher failed. Start-up waits for it (up to 10 s, then logs a
  warning) before the first full scan, so a change made during start-up is seen by the scan or
  reported by the watcher. (Found during the build: `start()` alone returns before watching
  begins.)
- `cli.py` imports `DEFAULT_PORT` from `iss.server` at the top, for the `--port` default and help.
  `iss/server/__init__.py` imports nothing from the web stack, so the CLI still loads no web code;
  `run.py` (uvicorn, FastAPI) is imported inside `cmd_serve`. The plan's constraint said the
  import of `iss.server` itself would be inside `cmd_serve`.
- `server_lock` creates `.sync/.gitignore` (pattern `lock`) if it is missing, so `serve/lock`
  stays out of git also in a folder where no CLI writer has run yet.
- An edit refused for a stale revision gets 409 with `issue`; refused for any other reason, it
  gets 409 without `issue` (the general `Refused` handler).
- Errors are `ErrorBody` JSON (`error`, `config_error`, `issue`): `NotFound` 404, `ConfigBroken`
  503 with `config_error: true`, `Refused` 409, `UserError` 400, request validation 422, other
  HTTP errors with their status, any uncaught exception 500. Two answers outside the handlers have
  only `{"error": ...}`: the Host/Origin guard's 403 and the frontend route's 404 for unknown
  `/api/...` paths and `..`.
- `config_files` (`GET /api/config/files`) serves `iss.yaml`, each `workspace.yaml` and its
  `project.yaml` files, redacting `token:` values (block and flow style, multi-line values) in
  all three; `token_env:` and `token_cmd:` are left. It reads the files directly without loading
  the config, so a broken config can still be shown.
- Wheel check (Task 18): with a placeholder `src/iss/static/index.html`, `uv build --wheel`
  packages it as `iss/static/index.html` with no build-backend change (uv_build includes the
  gitignored file).
- Starlette's `TestClient` warns about a deprecation in its httpx use: third-party, left.

Existing tests changed: none. `tests/test_undo.py` gained `undo_status` in its import line and new
tests; `tests/test_issuefile.py` gained new tests. `tests/test_conflicts.py`,
`tests/test_cli_serve.py` and `tests/server/` are new.

Stage 2 review (fresh reviewer against the design; nine findings, all fixed in `f803c27` and
`1df0d2c`):

- **Writes queue in order.** One in-process FIFO write queue with a single writer thread; write
  routes are async and await their job (shielded, so a client that disconnects doesn't drop a
  queued write). Before, writes waiting behind a sync retried the lock in random order and filled
  FastAPI's thread pool until reads and the event stream hung.
- **Rescans are cheap.** A `.sync/state.json` change refreshes state only (Root rebuilt only when
  group listings or inbox finds change); each changed file is parsed once; the pending-edits dry
  run is skipped unless a list line differs from what was rendered, a local new-*/new-comment file
  changed, or the last run found something.
- **Edit latency** (stage 1 operation; front-matter YAML parse cached by text, fewer path
  resolves; output files identical): 300 issues ~0.96 s → 0.16 s warm; 1500 issues ~5.3 s →
  0.9 s warm. Left: caching resolved file paths (would go stale if a folder symlink changed while
  the server runs).
- **Remote states** reset only for remotes whose `iss.yaml` entry changed.
- **Token redaction** in `/api/config/files` works on the YAML parser's positions; an unparsable
  file has every `token` line and its continuation replaced by a comment.
- **Renames** (sync numbering a new issue, or an operation numbering a hand-made local file) are
  published as a `renamed` event and in the write's response, so an editor tab can follow.
- **Go-to:** `GET /api/resolve?q=` returns `{address}` or `{candidates}`; ambiguous addresses
  elsewhere give 409 with `candidates`.
- **Bulk with plain TODO tasks:** `bulk_edit` takes `todo_lines` + `todo_revision` (strike,
  unstrike, priority, due, estimate, tags, remove from TODO); still one log entry, one
  all-or-none undo (design 2.7).
- **Cross-site guard:** any `/api` request with `Sec-Fetch-Site` other than `same-origin`/`none`
  gets 403; `/api/labels` and `/api/boards` (they call GitLab) also need header `X-Iss: 1`, which
  the frontend sends. The server tests' client sends it too (`tests/server/conftest.py`).
- Left as found: Starlette's TestClient warns that `httpx` should become `httpx2`
  (third-party deprecation, no effect on behaviour).

## Stage 3: frontend shell

Plan: `docs/superpowers/plans/2026-12-10-web-app-stage3-frontend-shell.md`. Its "Decisions"
section has the full text and reasons of 1–23; in short:

- **Libraries:** drag and drop with `@atlaskit/pragmatic-drag-and-drop` (framework-free, native
  HTML5 drag across tab groups and virtualised rows) (1); `markdown-it` with `html: false` and a
  link whitelist, so issue text from GitLab can't run code on a page that writes to the local
  API (2); `@tanstack/solid-table@^8.21`, not 9 (v9 changed the API; only sorting is needed) (22).
- **URLs:** TanStack Router follows the focused tab (`/todo`, `/project?…`, `/issue?address=…`);
  opening a URL opens or focuses that tab; `/` keeps the remembered arrangement. Several views
  are visible at once, so no route owns the page (3). One tab per view (15).
- **API types** generated from `/openapi.json` (`npm run gen:api`, committed), so the frontend
  can't drift from `models.py` silently; `typescript@~5.9` for `openapi-typescript` 7 (4).
- **Filter:** priorities match exactly; `#x` also matches the column; free words match title and
  short ref; unknown `key:value` is a word; bad dates and `is:` values are reported in the box and
  ignored; `is:open`, `is:local` added; TODO issue lines filter on the issue's summary (5).
- **TODO:** `Alt+↑/↓` crosses headings, sent as one stage 2 move (6); `t` uses the last heading,
  `Shift+T` always asks; an issue already on the TODO is not sent again (7); rows show the line as
  in the file with a pending mark, `#column` hidden since the mark shows it (12).
- **Theme** stores an explicit choice ("system" by default, dark when the OS says nothing), applied
  by a pre-paint script so there is no flash (8). **Remote colours:** `--accent`, `--ok`, then added
  `--remote-3`/`--remote-4`, repeating; local remotes `--warn` (9).
- **Keys** beyond those 2.8 names (it says "everything has a key"): `0`–`3`, `d`, `s`, `#`, `m`,
  `h`, `a`/`A`, `Delete`, `i`, `Shift+T` (10); `Alt+1..3` as well as `Ctrl+1..3`, since browsers
  keep `Ctrl+1..8` for their own tabs (11).
- **Board:** order inside a column is priority, due, number (BOARD.md's hand order isn't in the
  API) (13); columns not virtualised, so drag targets stay mounted; List mode is (14).
- **No optimistic updates:** writes answer in ~0.2 s; the cache is set from responses and events;
  a 409 refetches and says why, nothing is retried (16).
- **Stage 4 hooks:** Enter opens an issue tab showing the Preview content full width; `n` and
  `Ctrl+Z` say "not built yet" (17); Log, Sync, Conflicts (with its count), Labels are placeholder
  dock tabs (18); list edits waiting show in the top bar with Apply (19).
- **Fonts** latin + latin-ext, Plex Sans Condensed 400/500/600, Plex Mono 400 (20). **Browser test**
  fixture made with the real CLI on two local remotes, no network; Playwright pinned to 1.65.2 for
  its cached browser (21). **Dev server** proxies `/api` with `--allow-origin`, so the guard stays
  on in development (23).

Environment, found while building:

- `/tmp` (and the scratchpad under it) is `noexec`: Vite's native binaries (rolldown) fail there,
  so all npm work stays in `web/`.
- `@kobalte/core` 2.x requires `solid-js` 2, while the `@tanstack/solid-*` adapters need
  `solid-js` ^1.6: pinned `solid-js@^1.9` and `@kobalte/core@^0.13` (installed 0.13.15). Vite
  installed as 8.4.2; Playwright uses the cached `chrome-headless-shell` in `~/.cache/ms-playwright`.

Notes from the build (checked against `web/` as committed):

- **Non-suspending queries** (`0ac6285`, `web/src/data/queries.ts` `createQuery`): solid-query's
  `useQuery` reads `.data` as a resource, so a freshly mounted component, or a key not yet cached,
  suspended up to the router's root `<Suspense>`; the whole app was unmounted and remounted each
  time the Preview moved to another issue (scroll reset, a click in progress lost; this was the
  "first click in an unfocused group does nothing" bug). `createQuery` drives a query-core
  `QueryObserver` into a plain Solid store: `.data` is just undefined until fetched. Also in that
  commit: the tab body reads its tab through a memo, so focusing a group no longer rebuilds the
  board's rows between pointerdown and click (one click focuses and selects).
- **Workspace switch as default scope** (design 2.4) was missing after the top-bar task; fixed in
  `0ac6285`: the `+` menu's first project entries open the selected workspace (no workspace: all
  issues, List mode).
- **Column picker** showed the GitLab label instead of the column name; fixed in `0ac6285` (name,
  mark as the hint), the same as board and list show.
- **Review fixes** (`cf32c09`):
  - TODO edits are pinned to the line and, for issue lines, the issue revision seen when the edit
    started. Rows are keyed by line (`rowKeys`), not index, so a row and its open editor stay put
    when TODO.md changes above them; a write goes to that line only if `relocate` finds it with
    certainty (same text at the old index, or the only such line), else nowhere. Reason: Review
    Focus 2, an action must never land on a line that moved.
  - What was typed is kept: an open editor survives refetches; if its line changed or went away,
    the text is kept in an alert row with Re-apply (opens the field on the cursor line with that
    text), Copy and Dismiss, instead of being lost or written elsewhere.
  - Board cards: the title wins. It keeps a minimum share; meta shrinks first, and as the card
    narrows tags, then estimate, then due are hidden and priority collapses to `!` (container
    queries). Before, meta squeezed titles to a few characters.
  - TODO meta (tags, priority, due, estimate) sit in fixed-width right-aligned slots so they line
    up down the file; List rows held to exactly one row height.
  - `Backspace` no longer removes a TODO line, only `Delete`: too easy to hit, and removal has no
    undo until stage 4.
  - Project tabs whose scope is missing from the config are kept, showing "scope not found in
    config" with a Close tab button, instead of being closed on config load: the gap may be
    transient (a file mid-save). This reverses the plan's "prunes project tabs whose scope
    vanished" (Review Focus 4); the test now says "keeps project tabs whose scope is missing".
  - Key hints: `c` cross out added to the TODO hints; the global hint shows `Ctrl+1..3` (the
    design's key) though `Alt+1..3` stays bound.
  - Browser test extended: Enter opens the issue tab, edit lands on its own line when TODO.md
    changes above it, typing kept and re-applied, board titles readable, list row height, TODO
    columns aligned, missing-scope tab.

Differences from the design (2.3–2.9, stage 3 parts):

- **Sync progress** shows in the top bar beside Pull/Sync (`sync: <phase> n/m`); the status line
  only says "syncing…" and the last sync time. Plan Decision 18 said status line; the top bar is
  next to the buttons that start it. Moves to Dock: Sync in stage 4.
- **`Alt+1..3`** focus groups as well as `Ctrl+1..3` (browsers swallow `Ctrl+1..8`).
- **Keys beyond 2.8:** plan Decision 10's quick-field keys, `Alt+↑/↓`, and `←`/`→` across board
  columns; the latter are handled in `BoardMode.tsx`, not in `lib/keys.ts`, since they only mean
  something on a board.
- **Kobalte** is used for menus and popovers; the tab strip is custom so tabs can be dragged
  between groups (design 2.3 lists tabs under Kobalte).
- **Filter** has `is:open` and `is:local` beyond 2.6's list.
- **Tokens:** two colours added to 2.9 (`--remote-3`, `--remote-4`) for a third and fourth
  GitLab remote; 2.9 names only two remote colours.
- **List mode** has the selection checkboxes but no bulk bar actions (stage 4).

Existing tests changed: none (outside `web/`, only README changed).

Deferred to stage 4 (hooks in place): issue editor (`IssueTab.tsx` route; Enter and go-to
already open it); description editing, comments, revert, delete, reload-on-change; bulk edit
actions (selection and "n selected" exist in List mode and the TODO); Dock: Log and undo
(`Ctrl+Z` resolves to `undo`); Dock: Sync (Pull/Sync and progress exist); Dock: Conflicts (count
shown); Dock: Labels; new-issue dialog (`n` resolves to `new`); search view (server full-text
search); config files view; the browser test's bulk-edit and undo steps.

## Stage 4: frontend rest

Plan: `docs/superpowers/plans/2026-12-10-web-app-stage4-frontend-rest.md`. Its "Decisions"
section has the full text and reasons of 1–25; in short:

- **No Python change** (1): every endpoint needed already existed (checked against
  `src/iss/server/routes/` and `models.py`). **Line diff in TypeScript**, no dependency (2): the
  not-pushed strip and conflicts compare whole texts the server doesn't diff; an LCS with a size
  cap is short and tested.
- **Editor:** state per tab id in a store, so drafts survive unmounting and `renamed` (3, 25);
  saves serialized and built when they run, a 409 resent once only if the field itself didn't
  move on disk, else both versions shown (4); autosave on blur/Enter, pickers at once, description
  after 1000 ms (5); the comment box has `Add comment` (Ctrl+Enter), since a half-typed comment
  must not be filed (6); inline confirmations, not modals (7); a not-yet-pushed issue's strip is
  one line (8); tag completion from synced labels and used tags, local repos never flagged (9);
  dense one-row fields, side by side from 1100 px (23); description side by side by default,
  remembered (24).
- **Bulk:** stage 3 keys act on the selection when there is one, selection kept after an action,
  `X` selects all shown (10); the result (counts, skips with reasons, Undo) stays under the bar,
  since a notice would expire before skips are read (11).
- **Undo/Log:** Ctrl+Z walks back the newest own (`app`) operations and stops with the reason if
  one can't be undone; CLI operations only via the Log's Undo (12); Log pages of 100 with `More`,
  a `log` event refetches the first page (13); "This issue" is the focused tab's issue (14).
- **Sync** scope all / workspace / remote, label mode "as configured"; full progress in Dock: Sync
  (15). **Labels** checked only on demand, since it calls every GitLab server (16). **Conflicts**
  use the log's value formatting, descriptions as a diff, one request per field (17).
- **New issue** is a Kobalte dialog reachable from any view, last repo remembered (18). **Search**
  lives in the all-issues list, intersected with the local filter, text kept per tab (19).
  **Config files** a read-only view tab, tokens redacted (20). **Dock keys** `P L S C B` with
  Shift (21): Alt collides with Firefox, Ctrl+Shift is refused by the resolver.
- **e2e:** one `stage4-*.spec.ts` per feature on its own issues, so parallel tasks never share a
  spec; GitLab-only states are `page.route` mocks, the fixture stays offline (22).

Notes from the build (where the implementation differs from the plan):

- **`saved()` re-bases the saved field before `incoming`** (`web/src/lib/editorDraft.ts`), so a
  value the server normalised (e.g. a trailing newline kept) isn't read as an outside change.
- **Diff size cap** applies after stripping the common prefix and suffix (`web/src/lib/diff.ts`):
  typical edits of long descriptions stay diffable instead of hitting the cap.
- **Log summaries** name close vs reopen (from the `closed` change), and `summary` takes a `find()`
  argument to describe what an undo undid (`web/src/lib/log.ts`).
- **`todo_lines` are file line indexes** (what `/api/issues/bulk` expects), not row positions.
- **Sync progress in the top bar** became a link to Dock: Sync (`syncing n/m`), as Decision 15
  says, rather than a second progress display.
- **Renames** in the sync report show the old address as plain text (new one a link): the old
  address no longer exists, so a link would lead nowhere.
- **Copy in the config view** copies the file path, the useful thing to paste into an editor; the
  text itself is selectable.
- **Search:** the closed filter shows as disabled ("all") while searching, since closed issues are
  included then (Decision 19); each hit's note after the title gives the matched fields and the
  snippet (none for a title-only hit), so it's clear why a row matched.
- **Labels panel** shows per-repo lines once: the report's entries already shown as repo rows are
  dropped (problems `✗ …` kept, `web/src/dock/labels.ts` `extraReport`), so nothing appears twice.
- **Extra helper modules** (`web/src/lib/{bulk,conflict,newIssue}.ts`, `web/src/dock/labels.ts`,
  `web/src/views/issue/{description,issueExtras}.ts`, `web/src/data/undo.ts`): logic pulled out of
  components so Vitest can test it without a DOM.
- **New-issue dialog** has a plain `Create` beside `Create and open`, and a `×` close button, so
  both outcomes and leaving are a click away.
- **e2e fixture folder per port** (`web/e2e/.root-<port>`, `25580ad`): parallel Playwright runs on
  different ports no longer overwrite each other's fixture path.
- **Screenshot test** moved from `shell.spec.ts` to `e2e/stage4-loop.spec.ts`, with the full main
  loop, so the screenshots show the stage 4 views.

Review findings and fixes (`ea91f5a`):

- **Server-reformatted field values are adopted after a save** (e.g. an estimate `1d` stored as `8h`), so
  the field shows what is in the file and isn't flagged as changed.
- **Column on TODO selections:** issue lines take it, plain tasks are skipped and listed with the
  reason. Reverses plan Decision 10 for issue lines: moving several TODO issues across columns is
  a main use, and the skip list explains the rest.
- **All field drafts flushed when an editor closes**, not only the focused one, so nothing typed is
  lost on closing a tab.
- **Unknown tags flagged per `lists.warn_unknown_tags`** (`issueExtras.ts`), the same rule as the
  CLI, so the app and `iss` agree on what is unknown.
- **Bulk result counts unchanged items** separately, so changed + skipped + unchanged adds up to
  the selection.
- **Selection re-keyed after bulk TODO writes**, so it follows its lines when the write shifts
  them (Review Focus 2).
- **Fast double Ctrl+Z guarded**: a press while an undo is in flight is ignored, and entries this client undid are skipped, so it can't pick the
  same operation twice.
- **Flaky TODO e2e** fixed by writing TODO.md through the `writeTodo` helper and restoring it,
  instead of depending on earlier steps' state.

Known limits:

- **Undo re-stamps `updated:`** on local issues (stage 1 rule: every write stamps it), so undo is
  not byte-identical for that line.
- **The not-pushed strip in the screenshots is mocked**: the fixture is local-only, and the strip
  only appears for GitLab issues.
- **Tag completion offers repo tags** (those its issues use) when no labels have been synced.

Existing tests changed:

- `web/src/data/cache.test.ts`: expected refetched keys gain `qk.conflicts` and `["search"]`,
  since an issue change now also refreshes the conflicts list and search hits.
- `web/e2e/shell.spec.ts`: selectors for the issue tab now target the editor (`.editor
  [data-address] input.ed-title`) instead of the stage 3 preview, and the screenshot test moved to
  `stage4-loop.spec.ts`. Other stage 3 unit tests (`keys.test.ts` included) only gained cases.
- No Python test changed: Python is untouched in stage 4 (`git diff --stat a320b35..HEAD -- src
  tests` is empty).

## After stage 4

- **Python: no warnings allowed.** The test client used `httpx`, which Starlette deprecates in
  favour of `httpx2`; the dev group and `tests/server/test_server_live.py` now use `httpx2`.
  `pyproject.toml` sets pytest `filterwarnings = ["error"]` (Starlette's warning is a
  `UserWarning`, so a deprecations-only filter would miss it). That exposed an unclosed listening
  socket in `tests/fake_gitlab.py` (`stop()` never called `server_close()`), now fixed; test
  support only, no behaviour change. 531 tests pass with no warnings (`c251bd3`).
- **Frontend stays on Solid 1.9 for now** (agreed with the user, 2026-12-11). Solid 2 is stable
  (2.0.0 on 2026-11-17) and Kobalte 2.1 needs it, but for Solid 2 `@tanstack/solid-query` (6.0
  rc) and `@tanstack/solid-router` (2.0 rc) are only release candidates, `vite-plugin-solid` 3 is
  a prerelease, and `@tanstack/solid-virtual` has no Solid 2 version at all. Nothing in use is
  deprecated. Move everything (Kobalte 2, TanStack, the build plugin) in one step once TanStack
  Query and Router ship stable Solid 2 releases and Virtual supports it.

## Usability: mouse paths and tag colours

Plan: `docs/superpowers/plans/2026-12-13-web-usability.md`; spec:
`docs/superpowers/specs/2026-12-13-web-usability-design.md`. The plan's "Decisions" section has
the full text and reasons of 1–15; in short:

- **One action table** (`web/src/lib/actions.ts`) owns `Command`; keys, hints, menu, bulk bar
  hints, tooltips and the overlay read it, and a test pins the key maps to the old ones (1), so
  nothing drifts and no key changed. **Menu items run commands** through the tab's handlers (bulk
  bar handlers win on a selection), so an item does what its key does (2). **One menu host** for
  the three views, not one per virtualised row (3).
- **Board gets the bulk bar** (4): the spec has Board handle `X`/Esc and menu-on-selection, and a
  board selection had no actions. **Move to heading on a TODO selection** moves lines one request
  each, in file order, stopping at the first refusal (5): the bulk endpoint can't move TODO lines
  and Python stays limited to colours.
- **The ref is a real link**: click opens, Ctrl/Meta/middle-click opens beside (6, 7), so the
  browser's "open in new tab" works too. **Editor `t`/`T`** with a To TODO… button (8): the hints
  listed keys that did nothing.
- **Colours:** `RepoView.label_colors` per repo on `/api/config`, already loaded and refetched on
  `config` events (9); **tinted pills** with text pushed to 4.5:1 in both themes (10); pills
  wherever tags show (11); 12 hashed base colours mirrored in `tokens.css` and pinned by a test
  (12).
- **Overlay scope** tracks the last pointer-down/focus in the dock vs the groups (13); **Undo**
  uses `aria-disabled` so hover keeps refreshing its reason (14); **Split aside** gets a button,
  **Delete…** reuses the bulk bar's confirmation (15).

The spec's six Calls, as built:

1. **Double-click opens and wins over the title edit**: the double-click handler (`openByMouse`
   in `TodoView.tsx`, `IssueRow.tsx`, `ListMode.tsx`) ends the field the second click opened
   without writing, then runs `open`. A single click still edits at once, no delay added. Checked
   by the e2e `double-click opens the issue and writes nothing` (files byte-identical).
2. **Menu on a selection** (`menuTarget` in `web/src/lib/rowMenu.ts`): a row inside the selection
   gets the selection menu ("n selected", bulk set + To TODO + Move to heading, no single-row
   items); any other row clears the selection and acts alone, as file managers do.
3. **No row menu in Dock Preview**: only TODO, Board and List rows register with the host;
   Preview only gained pills. It already has clickable cells and Open.
4. **Colour without one repo** = the majority among non-local repos, ties by config order
   (`tagColor.ts`); rows and the editor use the issue's own repo. Hence colours per repo in the
   API.
5. **Overlay scope** = focused group's active tab, or dock + global keys when the last
   pointer-down/focus was in the dock (`web/src/state/focusArea.ts`, `overlay.ts`); it follows
   focus while open. The app had no notion of "focus in the dock" before.
6. **Undo tooltip** filled on hover by one log fetch (`previewUndo`, `UndoButton` in
   `TopBar.tsx`), latest hover wins; no server field added.

Notes from the build (where the implementation differs from the plan):

- **Menu item order** follows the spec's grouping (open, TODO, fields, state, danger last), the
  one order the spec leaves to the builder.
- **Remove from TODO shows `Del`** in the menu and its tooltip: it is the key that does it, so
  the one-source rule shows it.
- **`RepoView.label_colors` defaults to `None`**, so the generated TS type is optional; the app
  treats a missing field as "no colours" (older servers, repos never synced).
- **Kobalte's dropdown refocuses its trigger on close**, which took focus back from a field a
  "…" item had opened. The host's trigger is hidden and now disabled (`web/src/ui/RowMenu.tsx`,
  `d97f069`), so the opened field keeps the focus (Review Focus 2).
- **Delete… on an unselected row** (Board, List) selects that row and opens the bulk bar's
  confirmation, the app's one confirmation for list deletes (Decision 15); after Cancel the row
  stays selected, since the confirmation acts on the selection and Cancel only closes it.
- **Tooltips read "(Esc)", "(Del)"**: key names from the table, in the same form as the other
  tooltips.
- **Board cards under 340 px hide tags**: pills would push the title out of a narrow card
  (density anti-goal).
- **Editor tag field:** the typed text is drawn in a coloured layer behind a transparent input,
  so tags show as pills while the input stays a plain text field (caret, selection, completion
  unchanged).
- **Overlay lists the dock keys `P L S C B` separately**, as their own group, so they read as one
  set rather than scattered among the view's keys.
- **Editor `t`/`T` moved from `EditorFields` to `EditorActions`**, next to the To TODO… button
  they belong with.

Differences from the spec:

- **Filter suggestions** don't exist in the app, so none are coloured and none were added
  (Decision 11).
- **Move to heading on a TODO selection** has no key (`h` acts on the cursor line only) and is one
  log entry per line (Decision 5).
- **GitLab `text_color`** is stored and sent but unused: pills are tinted, and `text_color` is
  made for the full-strength colour (Decision 10).

Known limits:

- **Labels created during a sync** get their colour on the next sync.
- **Ctrl+Z after Move to heading on a selection** undoes one line's move at a time.

Existing tests changed:

- `tests/test_state.py::test_state_legacy_roundtrip`: the saved state gains `label_colors: {}`,
  the new field's empty default.
- The `.ref` clicks in `web/e2e/shell.spec.ts`, `stage4-loop.spec.ts`, `stage4-dock-log.spec.ts`,
  `stage4-new.spec.ts` (eleven) and `usability-overlay.spec.ts` are now `cursorOn(row)`
  (`0d5774c`): the ref is a link that opens the issue, so it no longer only moves the cursor.
  Assertions unchanged.
- Other unit tests (Python and Vitest) only gained cases.

Review findings and fixes:

- **Open beside has its own key, Ctrl+Enter** (TODO, Board, List; in the menu, hints and `?`).
  The menu first showed Ctrl+\\, which splits the whole tab aside, not the row's issue. Inside
  a text field Ctrl+Enter stays the field's (comment box, new-issue dialog).
- **Double-click and right-click inside a field act as in any field** (select a word; the
  browser's copy/paste menu), via one helper `web/src/ui/rowMouse.ts`. Call 1 still holds: an
  edit opened by the double-click's own first click (under 800 ms) is cancelled and the issue
  opens. Right-click on a List cell button now opens the row menu.
- **"⋯" sits right after the title, transparent,** so it never covers the not-pushed or
  conflict `!` on Board cards or the List's last column; only the title gets narrower.
- **Selected text in the editor tag field is painted** (it was invisible over the coloured layer).
- **Top bar one-line test** also runs with the "edits to push" and list-edits indicators shown.
- **Kept: keys act on a Board selection like List and TODO** (bulk bar on Board). Before, Board
  keys acted only on the cursor card even with cards selected; this follows stage 4 Decision 10
  rather than leaving Board the one view that ignores its own selection.

## Checklists, moving local issues, TODO alignment

Plan: `docs/superpowers/plans/2026-12-13-checklists-move-align.md`; spec:
`docs/superpowers/specs/2026-12-13-checklists-move-align-design.md`. The plan's "Decisions" section
has the full text and reasons of 1–14; in short:

- **One checklist rule, written down once** (the plan's Global Constraints), built twice
  (`src/iss/checklist.py`, `web/src/lib/checklist.ts`) and pinned by one shared case file
  `tests/fixtures/checklist_cases.json` that both suites run (1). **`IssueSummary.checklist` is
  required** (`[done, total]` or `null`), so `cache.ts`'s completeness check forces it into
  `SUMMARY_KEYS` (2). **Key `l`** for Checklist, free in the global map; in `?` and the menu, not
  on the full status line (3).
- **Unfold state per view tab**; the panel reads the full issue when it opens, so a **tick is an
  `editIssue` with only `description`** and that issue's revision: Log, Ctrl+Z, sync and the 409
  path are the existing ones, and the panel adds its own refusal line (4, 5). **List unfolds
  through the virtualiser's size estimate**, so the panel pushes rows down as on TODO and Board
  (6).
- **Move re-renders the TODO lines itself** (every line that resolves to the issue, found before
  the rename), so a line copied from BOARD.md doesn't dangle (7); **its undo re-renders them
  back** rather than replaying a TODO diff (8). **Log shape:** kind `move`, the old place in the
  target and the new one in optional `to_*` fields, `addresses = [old, new]` (9). **Undo restores
  the old column only if the move's column is still set** (10).
- **One picker** (`Picker` with optional group headers) for the row menu and the editor's Move…,
  disabled while the editor has unsaved edits (11). **List checklist column off by default**, in
  its own localStorage key (12). **Collapsed TODO slots stay rendered at width 0**, so Due…/
  Estimate… still open their field there (13). **Unknown target repo is a `UserError` (400)**,
  the other refusals `Refused` (409) (14).

The spec's three Calls, as built:

1. **Column across workspaces**: kept when the target workspace has it, else the target's default
   (`move_issue` in `src/iss/ops.py`; `test_move_column_kept_or_default`). The picker says
   "column: a → b" beside a repo whose workspace lacks the column (`moveChoices` in
   `web/src/lib/moveTarget.ts`; `column change noted when the target workspace lacks the
   column`), and undo puts the old column back (`test_undo_move_restores_place_number_todo_column`).
2. **Undo of a move after later edits keeps them**: the undo renames the file back and re-renders
   the TODO lines that point at it, without replaying a diff (`_plan_move` in `src/iss/undo.py`;
   `test_undo_move_keeps_later_edits`, `test_undo_move_keeps_later_column_change`). It is refused
   only when the old number or path is taken, the old repo is gone, or the moved issue is gone
   (`test_undo_move_refused`, the texts `_plan_delete` uses).
3. **Undo of an edit made before a move is refused** with "moved to <new address>; undo the move
   first": `_moved_later` in `src/iss/undo.py` maps every key moved by a later, not undone `move`
   entry to its new address, and `_plan` checks targets against it; `undo_status` passes its log
   through, so the Log shows the same reason (`test_undo_edit_before_move_refused`,
   `test_undo_move_after_second_move_refused`).

Notes from the build (where the implementation differs from the plan):

- **Both Python tasks (1 and 2) landed in one commit** (`30eab96`): pre-commit's `ty` runs on the
  whole tree, so neither half passed it alone while the other was half-written.
- **The TS checklist parser spells out Python's character sets** rather than using JS's own
  classes; checked against the Python parser on 30,000 random descriptions, besides the shared
  cases.
- **The unsafe-link test checks that no `<a` / `href` is rendered** instead of checking that no
  `javascript:` appears.
- **`move_issue` returns `MoveResult`**: an `ItemResult` with `moved_from` and `column` (old, new)
  when the move changed it.
- **The List measures the unfolded panel with a `ResizeObserver`** for the virtualiser's size,
  rather than the plan's estimate of row + items × row (Decision 6, Review Focus 5).
- **Fixture issues have a comments block**, which the plan's E2E assignments said they lacked;
  the specs insert the checklist before `<!-- iss:comments`, so it lands in the description.
- **Picker groups follow config order** (home/misc before work/example in the fixture), the order
  `moveChoices` walks; the current repo is left out.
- **The editor's Move… is disabled with unsaved edits**, its tooltip "save or discard first"
  (Decision 11).
- **The board shows the checklist button only when `onChecklist` is passed** to `IssueRow`;
  other users of the row show none.
- **The e2e move spec for the editor matches `mgmt#N`, not `mgmt#6`**: in a full run other specs
  take numbers first, so the new number isn't fixed.

Differences from the spec:

- None found beyond the notes above; the Calls are built as decided.

Known limits:

- **Items inside a blockquote** (`> - [ ] x`) are neither counted nor tickable (Decision 1).
- **The picker's column note** only shows when the workspaces' columns differ; the e2e fixture's
  two workspaces share theirs, so the screenshots mock `/api/config` to show it.

Existing tests changed:

- `web/src/lib/actions.test.ts`: the pinned key map gains `l: "checklist"` (Task 5), the one
  intended new key.
- `web/e2e/shell.spec.ts` "TODO fields line up in columns": alignment is now checked within each
  section (Task 6), since unused slots collapse per section.
- `web/e2e/usability-board.spec.ts`: the board card menu's item list gains "Move to repo…".
- Six web fixtures (`web/src/data/{mutations,actions,cache}.test.ts`,
  `web/src/lib/{bulk,editorDraft}.test.ts`, `web/src/views/issue/description.test.ts`) gain
  `checklist: null`: the generated type gained a required field; no assertion changes.
- No Python test changed; Python and Vitest suites otherwise only gained cases.

Screenshots: `web/e2e/checklists-screens.spec.ts` (skipped unless `E2E_SCREENS` names a folder),
`checklists-{todo,board,move,align}-{dark,light}.png`; this build's set went to
`/tmp/claude-1000/s/321089014824/scratchpad/screens`.

Review findings and fixes:

- **Undo of a move maps a missing column to the source's default** (Call 1 both ways), and
  `relocate` checks repo and column before touching any file; an unreadable result is put back
  and refused. Before, undo could leave an unreadable file and dangling TODO lines.
- **`renamed` is published right after the index update, before `issues`/`lists`**; the client
  follows a rename before refreshing and never refetches an address a rename moved away. The
  e2e move tests no longer allow a 404.
- **A moved file's `repo:` is rewritten** on move and on undo.
- **Collapsed TODO slots are hidden** (no row gap left over), and **tags shrink before the title**.
- **Not done: restoring hand-formatted TODO lines byte for byte on undo.** Every operation
  re-renders all TODO issue lines (`regen_todo`), so a restored line would be rewritten at once;
  undo re-renders them like any other write.

## Assignees on rows and in the filter

Design: `docs/superpowers/specs/2026-12-13-assignees-design.md`. Calls made in building it:

- **"Me" is the issue's remote `username:`**, compared case-insensitively; no username, or a
  local issue, is never "me". The marker is `@me` in a new `--me` token, ≥4.5:1 on every row
  background in both themes.
- **Filter:** `@me`, `@<user>`, `-@me`, `@none`. The app had no filter help, so the filter
  box's tooltip now lists the grammar (also added to the web-app design's filter line).
- **List:** with the assignee column shown, `@me` lives in that column (as checklist progress
  does), not after the title.
- **e2e:** the fixture's remotes are all local, so `web/e2e/lab.ts` adds a GitLab remote `lab`
  (username `e2e-me`, a refused port so it is never contacted, issues written as a sync
  writes them) for the assignee specs only, and removes it afterwards.
- Existing tests changed: five web fixtures gain `assignees: []` and `filter.test.ts`'s
  subject helper gains `assignees`/`me`, because the type now requires them; no assertion changed.

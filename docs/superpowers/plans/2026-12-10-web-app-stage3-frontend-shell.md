# Web app stage 3: frontend shell (panel model, themes, TODO, project views, Preview, filter) Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** The browser app in `web/`, built into `src/iss/static/` and served by `iss serve`: design 2.3 (stack, fonts, themes, density), 2.4 (top bar, tab groups, bottom dock, remembered layout, a URL per view), 2.5's TODO view, Project view (board and list mode; selection without bulk actions) and Dock: Preview, 2.6's in-browser filter, the 2.8 keys for all of that, 2.9's tokens; plus the README's `npm run build` install line. Stage 4 (issue editor, bulk actions, Log/Sync/Conflicts/Labels content, new issue, search, undo) gets visible hooks, not code.

**Architecture:** A Vite + SolidJS + TypeScript single-page app. Pure modules in `web/src/lib/` (filter, TODO helpers, layout, views, keys, settings, selection) carry the logic and the unit tests; `web/src/data/` holds the API client, TanStack Query cache, the event stream that patches it, and the write actions; `web/src/state/` wraps the pure layout/settings/selection in Solid signals with `localStorage` persistence; components live in `web/src/shell/`, `web/src/views/`, `web/src/dock/`, `web/src/ui/`. The server is the only source of truth: every write is one `POST` to the stage 2 API, and the cache is updated from the response and from server-sent events, never guessed.

**Tech Stack:** Node ≥ 22.12, npm; `solid-js@^1.9.10`, `@kobalte/core@^0.13.11`, `@tanstack/solid-query@^5.90` (+ `@tanstack/query-core` same version), `@tanstack/solid-table@^8.21`, `@tanstack/solid-virtual@^3.13`, `@tanstack/solid-router@^1.170`, `@atlaskit/pragmatic-drag-and-drop@^4` + `-hitbox@^3`, `markdown-it@^15`, `@fontsource/ibm-plex-sans-condensed@^5.3`, `@fontsource/ibm-plex-mono@^5.3`; dev: `vite@^8`, `vite-plugin-solid@^2.11`, `typescript@~5.9`, `vitest@^5.1`, `openapi-typescript@^7.13`, `@types/markdown-it@^14`, `@types/node@^24`, `@playwright/test@1.65.2` (exact).

**Spec:** `docs/superpowers/specs/2026-12-10-web-app-design.md`, Part 2 (2.1's README line, 2.3, 2.4, 2.5 TODO / Project view / Dock: Preview, 2.6 filter, 2.8, 2.9) and the "Frontend" line of Testing. **(call)** lines there are decided. Earlier stages: `docs/superpowers/plans/2026-12-10-web-app-decisions.md` (API details: write queue, `renamed` events, `/api/resolve`, `X-Iss: 1`, `Sec-Fetch-Site` guard, bulk with `todo_lines`) and `docs/superpowers/plans/2026-12-10-web-app-stage2-server.md`. The API contract is `src/iss/server/models.py` (`/openapi.json`).

## Global Constraints

- All frontend code in `web/`. Build output `src/iss/static/` (gitignored, `emptyOutDir: true`); `index.html` plus `assets/*`. Nothing in `src/iss/` changes in this stage; README and the decisions file are the only files outside `web/` that do.
- Offline: no CDN, no remote font, no runtime fetch outside the server's own origin. Fonts come from `@fontsource` (latin + latin-ext subsets, woff2) through Vite's asset pipeline.
- Builds, tests and `node_modules` stay in `web/`: `/tmp` is mounted `noexec`, so Vite's native binaries fail there. Never run npm from `/tmp`.
- Every API request sends `X-Iss: 1` (design-stage-2 Decision 25); `EventSource` can't send headers and `/api/events` doesn't need it. Addresses go in query strings and JSON bodies, never in paths.
- Tokens exactly as design 2.9 (dark/light hex values), row 22 px default (density 20 / 22 / 26), type 12 px, status line 11 px, editor title 14 px, controls 20 px high with 3 px radius, 1 px lines, 4 px draggable borders, 11 px mark squares showing the user's mark character. No cards, no padding beyond what separates things; no modal for one-field edits; no Save button.
- Single-letter keys are off while a text field has focus (design 2.8).
- The app never rewrites TODO.md itself: TODO changes are the stage 2 `/api/todo/*` operations, each carrying the TODO `revision` the user saw; issue edits carry the issue `revision`. A 409 refetches and tells the user; it never retries silently.
- Markdown from issues is rendered with raw HTML disabled; nothing from an issue reaches `innerHTML` except markdown-it output.
- Checks for every task, in `web/` (all must pass before the commit): `npm run typecheck`, `npm test`, `npm run build`. Task 1 also `uv run pytest -q tests/server/test_server_static.py` (proves the server still serves the folder). Task 16 adds `npm run e2e`. Python checks only where a task says so.
- Commit only the task's files (`git add <files>`; include `web/package-lock.json` when dependencies change); run pre-commit on staged files only. Messages as given, ending with the attribution line the session gives. Don't switch branches (`web-app`).

## Review Focus

1. **Issue text that tries to run code.** A description or comment from GitLab holding `<img src=x onerror=…>`, `<script>`, or a `[x](javascript:…)` link must render inert in Preview (the page can write to the local API). → Task 15 `markdown.test.ts`: `raw html is escaped`, `javascript and data links are not links`.
2. **TODO.md changed under the user** (editor save, CLI, another tab) between rendering and an action: line indices shift, so a move or task edit must be refused by revision, the TODO refetched, and the user told — never applied to the wrong line or retried. → Task 7 `mutations.test.ts`: `stale todo revision refetches and reports, no retry`.
3. **Typing in a text field.** Typing `t`, `x`, `j` into the filter box, go-to box or an inline editor must not send to TODO, select or move; IME composition must not trigger keys; `Escape` and `Ctrl`/`Alt` combos still work. → Task 8 `keys.test.ts`: `single letters ignored in text fields`, `composition ignored`, `escape and ctrl combos still resolve in text fields`.
4. **A remembered layout that no longer fits**: corrupt JSON, an old shape, four groups, a tab for a workspace that was removed from the config, sizes that don't add up. The app must start with a valid layout, keeping what is valid. → Task 6 `layout.test.ts`: `normalize repairs bad input`, `normalize falls back to default on garbage`; Task 9 `prunes project tabs whose scope vanished` (in `layoutStore.test.ts`).
5. **A pending list edit on the line being edited.** The user hand-edited an issue's TODO line (pending), then edits a quick field of that issue in the app: the server applies the list edit first and answers 409 with the current issue; the app must show the current values and say why. → Task 7 `mutations.test.ts`: `edit 409 with issue updates cache and reports`.

---

## File structure (all under `web/` unless a path says otherwise)

| file | responsibility |
|---|---|
| `package.json`, `package-lock.json`, `tsconfig.json`, `vite.config.ts`, `playwright.config.ts`, `index.html`, `.gitignore` | toolchain; `index.html` holds the pre-paint theme script |
| `scripts/openapi.py`, `src/api/openapi.json`, `src/api/schema.d.ts` | dump the server's OpenAPI document; generated types (both committed) |
| `src/api/types.ts`, `src/api/client.ts` | type aliases of the API models; `fetch` wrapper and one function per endpoint stage 3 uses |
| `src/styles/tokens.css`, `src/styles/base.css`, `src/styles/fonts.ts` | design tokens per theme and density; layout primitives, rows, controls; font imports |
| `src/lib/settings.ts` | theme / density / workspace / last TODO heading, pure |
| `src/lib/filter.ts` | filter parser and matcher (design 2.6) |
| `src/lib/todo.ts` | TODO structure helpers: sections, visible rows, move targets, line identity, mark ↔ column |
| `src/lib/views.ts` | `View`, `Scope`, view keys, URL ↔ view, scope membership, board columns, titles, remote colours |
| `src/lib/layout.ts` | panel model state and its pure transitions (design 2.4) |
| `src/lib/selection.ts` | selection set helpers (toggle, range, all) |
| `src/lib/keys.ts` | key → command resolution and per-view key hints (design 2.8) |
| `src/lib/markdown.ts` | markdown-it instance, safe rendering |
| `src/data/queryClient.ts`, `src/data/queries.ts`, `src/data/cache.ts`, `src/data/events.ts`, `src/data/mutations.ts`, `src/data/notices.ts`, `src/data/actions.ts` | server state: query keys and hooks, cache patching, SSE, writes, status-line notices, quick-field actions |
| `src/state/layoutStore.ts`, `src/state/settingsStore.ts`, `src/state/selectionStore.ts`, `src/state/commands.ts` | Solid signals over the pure modules, persistence, per-tab command handlers |
| `src/main.tsx`, `src/App.tsx`, `src/router.ts` | mount, providers, TanStack Router and URL sync |
| `src/shell/TopBar.tsx`, `src/shell/TabGroups.tsx`, `src/shell/TabStrip.tsx`, `src/shell/Dock.tsx`, `src/shell/StatusLine.tsx`, `src/shell/Splitter.tsx`, `src/shell/ViewMenu.tsx`, `src/shell/GoTo.tsx`, `src/shell/keyboard.ts`, `src/shell/dnd.ts` | the panel model's components, global key dispatch, typed drag data |
| `src/views/registry.tsx` | view kind → component |
| `src/views/todo/TodoView.tsx`, `src/views/todo/TodoRow.tsx` | TODO view |
| `src/views/project/ProjectView.tsx`, `src/views/project/BoardMode.tsx`, `src/views/project/ListMode.tsx` | project views |
| `src/views/issue/IssueTab.tsx` | the editor tab route; stage 3 shows the Preview content full width (stage 4 replaces it) |
| `src/dock/Preview.tsx`, `src/dock/Placeholder.tsx` | Dock: Preview; placeholder for Log / Sync / Conflicts / Labels |
| `src/ui/quick/*.tsx`, `src/ui/IssueRow.tsx` | in-place editors: mark, priority, inline text, tags, due, estimate; heading, column, repo pickers; the issue row of board and list |
| `e2e/serve-fixture.mjs`, `e2e/shell.spec.ts` | throwaway issues folder + `iss serve`; the browser test |
| `README.md`, `docs/superpowers/plans/2026-12-10-web-app-decisions.md` (repo root) | install line, development notes; stage 3 decisions |

## Parallel work

Tasks in one wave touch disjoint files and can run at the same time.

| wave | tasks | after |
|---|---|---|
| 0 | 1 | — |
| 1 | 2 | 1 |
| 2 | 3, 4, 5, 6, 7, 8 (all disjoint) | 2 |
| 3 | 9 | 3, 6, 7, 8 |
| 4 | 10, 11 (disjoint) | 9 |
| 5 | 12, 13, 14, 15 (all disjoint) | 10, 11 |
| 6 | 16 | all before |
| 7 | 17 | 16 |

Task 9 creates the stub files that 12–15 fill (`TodoView.tsx`, `BoardMode.tsx`, `ListMode.tsx`, `IssueTab.tsx`, `Preview.tsx`) with their final props, and Task 11 creates `IssueRow.tsx` (shared by board and list), so wave 5 never edits a shared file. Only Task 1 changes `package.json` / `package-lock.json` (it installs every dependency of the stage).

---

### Task 1: Scaffold `web/`, build into the package, README install line

**Files:**
- Create: `web/package.json`, `web/package-lock.json` (`npm install`), `web/tsconfig.json`, `web/vite.config.ts`, `web/index.html`, `web/.gitignore`, `web/src/main.tsx` (renders the text `iss` into `#app`), `web/src/smoke.test.ts`
- Modify: `README.md` (Install, Web app, Development)

**Interfaces:**
- Produces:
  - `package.json`: `"private": true`, `"type": "module"`, `"engines": {"node": ">=22.12"}`, every dependency of the Tech Stack line at those ranges (all of them now, so later tasks don't touch the lock file), scripts: `dev` = `vite`, `build` = `vite build`, `typecheck` = `tsc --noEmit -p .`, `test` = `vitest run`, `e2e` = `npm run build && playwright test`, `gen:api` = `uv run --offline python scripts/openapi.py > src/api/openapi.json && openapi-typescript src/api/openapi.json -o src/api/schema.d.ts`.
  - `vite.config.ts`: `vite-plugin-solid`; `build.outDir` = `../src/iss/static` (resolved from `import.meta.url`), `emptyOutDir: true`, `assetsDir: "assets"`; `server.proxy["/api"] = {target: "http://127.0.0.1:8765", changeOrigin: true}`; `test: {environment: "node", include: ["src/**/*.test.ts"]}`.
  - `tsconfig.json`: `strict`, `target`/`lib` ES2022 + DOM, `module: "ESNext"`, `moduleResolution: "bundler"`, `jsx: "preserve"`, `jsxImportSource: "solid-js"`, `types: ["vite/client", "node"]`, `include: ["src", "e2e", "vite.config.ts", "playwright.config.ts"]`, `noEmit`.
  - `.gitignore`: `node_modules/`, `test-results/`, `playwright-report/`, `e2e/.root`.
  - `index.html`: `<div id="app">`, module script `/src/main.tsx`, and an inline pre-paint script (filled in Task 3; here an empty `<script>` placeholder is fine).
  - README:
    - Install: before the `[web]` line, `(cd web && npm ci && npm run build)   # the web app, into src/iss/static/ (Node 22.12+); before installing with [web]`.
    - Web app: one line — the app needs the build above; `iss serve` says so when it is missing.
    - Development: `cd web && npm run dev` with `iss serve --allow-origin http://localhost:5173` in the issues folder (Vite proxies `/api` to port 8765); `npm run typecheck`, `npm test`, `npm run e2e` (needs the cached Playwright Chromium headless shell, build 1255, for `@playwright/test` 1.65.2; no download); `npm run gen:api` after changing `src/iss/server/models.py`.

- [ ] **Step 1: Failing test** `src/smoke.test.ts`: `test("toolchain runs", () => expect(1 + 1).toBe(2))` — then `npm test` fails before `npm install` (no vitest).
- [ ] **Step 2:** Write the files; `npm install` in `web/` (never `/tmp`).
- [ ] **Step 3:** Checks pass. `npm run build` → `src/iss/static/index.html` and `src/iss/static/assets/*.js` exist; `git status --short` shows nothing under `src/iss/static/` (gitignored).
- [ ] **Step 4:** `uv run pytest -q tests/server/test_server_static.py` passes; by hand in a throwaway folder (`uv run iss init <scratch>/f`): `uv run iss serve --port 8799` prints no "frontend is not built" line and `curl -s 127.0.0.1:8799/ | grep -c 'id="app"'` prints 1; stop it.
- [ ] **Step 5:** Commit `web: Vite + Solid scaffold building into src/iss/static; README install line`.

---

### Task 2: API types and client

**Files:**
- Create: `web/scripts/openapi.py`, `web/src/api/openapi.json`, `web/src/api/schema.d.ts` (both generated by `npm run gen:api`, committed), `web/src/api/types.ts`, `web/src/api/client.ts`
- Test: `web/src/api/client.test.ts`

**Interfaces:**
- Consumes: `iss.server.app.create_app(root_dir, *, watch=False, check_at_start=False).openapi()` (works without a root; verified).
- Produces:
  - `scripts/openapi.py`: prints `json.dumps(create_app(Path("/nonexistent"), watch=False, check_at_start=False).openapi(), indent=1, sort_keys=True)`. Ruff-clean (`uv run ruff check web/scripts/openapi.py`).
  - `types.ts`: `type S = components["schemas"]` and exported aliases for every model the frontend uses: `IssueSummary`, `IssueFull`, `IssueList`, `Comment`, `TodoView`, `TodoLineView`, `ConfigView`, `WorkspaceView`, `ProjectView as ProjectConf`, `RepoView`, `ColumnView`, `RemoteView`, `StateView`, `SyncStateView`, `RemoteStateView`, `PendingView`, `ReportEntry`, `OpResponse`, `IssueResponse`, `TodoResponse`, `ResolveResponse`, `ErrorBody`, and the request models `EditRequest`, `TodoAddRequest`, `TodoMoveRequest`, `TodoLineRequest`, `TodoHeadingRequest`, `TodoRenameRequest`, `TodoTaskRequest`, `TodoEditTaskRequest`, `TodoToIssueRequest`, `SyncStartRequest`. Also `type EventType = "hello" | "issues" | "lists" | "config" | "log" | "sync" | "remotes" | "renamed"` and the event data types from `iss.server.events` / stage 2 Task 4: `IssuesEvent {changed: IssueSummary[]; removed: {key: string; address: string}[]}`, `ListsEvent {todo_revision: string; pending: number}`, `ConfigEvent {error: string | null}`, `RemotesEvent {remotes: RemoteStateView[]}`, `RenamedEvent {renamed: Record<string, string>}`; `sync` data is `SyncStateView`.
  - `client.ts`:
    - `class ApiError extends Error { status: number; body: ErrorBody | {error: string} | null }` (`message` = `body.error` or `HTTP <status>`).
    - `async function getJson<T>(path: string, query?: Record<string, string | number | undefined>): Promise<T>` and `async function postJson<T>(path: string, body?: unknown): Promise<T>` — `X-Iss: 1` and `Accept: application/json` always, `Content-Type: application/json` on POST; non-2xx → `ApiError` (body parsed when JSON, else null); `fetch` failure → `ApiError` with status 0 and message `"server not reachable"`.
    - Endpoint functions (paths as in `src/iss/server/routes/*.py`): `getState()`, `getConfig()`, `getIssues()`, `getIssue(address)`, `getTodo()`, `getPending()`, `resolve(q)` (`GET /api/resolve`), `editIssue(req)`, `todoAdd(req)`, `todoMove(req)`, `todoRemove(req)`, `todoAddHeading(req)`, `todoRenameHeading(req)`, `todoRemoveHeading(req)`, `todoAddTask(req)`, `todoEditTask(req)`, `todoTaskToIssue(req)`, `applyListEdits()` (`POST /api/apply-list-edits`), `startSync(req)` (`POST /api/sync`).

- [ ] **Step 1: Failing tests** (`vi.stubGlobal("fetch", vi.fn(...))`):
  - `sends X-Iss on get and post` (both calls' headers have `X-Iss: 1`; post has JSON body and content type);
  - `address goes in the query string` (`getIssue("me:api#1")` → URL `/api/issue?address=me%3Aapi%231`);
  - `409 body becomes ApiError with issue and candidates` (status 409, `{error, issue: {...}, candidates: ["a","b"]}` → `ApiError.status === 409`, `body.issue` set, `message` = error text);
  - `non-json 403 still an ApiError` (text body → `body === null`, message `HTTP 403`);
  - `network failure is status 0`.
- [ ] **Step 2:** `npm test` → FAIL.
- [ ] **Step 3:** Write `openapi.py`, run `npm run gen:api`, write `types.ts`, `client.ts`.
- [ ] **Step 4:** Checks pass; `uv run ruff check web/scripts/openapi.py && uv run ruff format --check web/scripts/openapi.py`.
- [ ] **Step 5:** Commit `web: API types generated from the server's OpenAPI, fetch client`.

---

### Task 3: Tokens, themes, density, fonts, settings (parallel, wave 2)

**Files:**
- Create: `web/src/styles/tokens.css`, `web/src/styles/base.css`, `web/src/styles/fonts.ts`, `web/src/lib/settings.ts`
- Modify: `web/index.html` (pre-paint script), `web/src/main.tsx` (import `./styles/fonts`, `./styles/tokens.css`, `./styles/base.css`)
- Test: `web/src/lib/settings.test.ts`

**Interfaces:**
- Produces:
  - `tokens.css`: on `:root[data-theme="dark"]` and `:root[data-theme="light"]` the custom properties `--bg`, `--panel`, `--raised`, `--line`, `--text`, `--dim`, `--accent` (link, focus, remote 1), `--warn` (priority, not pushed, local remote), `--ok` (done, remote 2), `--special` (on hold, conflict, new comment), `--sel`, with design 2.9's hex values verbatim, plus `--remote-3` / `--remote-4` (dark `#e58fb4` / `#7fd0e3`, light `#a8306a` / `#0b6b84`; Decision 9). Size tokens on `:root`: `--fs: 12px`, `--fs-status: 11px`, `--fs-title: 14px`, `--ctl-h: 20px`, `--radius: 3px`, `--grab: 4px`, `--mark: 11px`, `--line-w: 1px`; `--row` from `:root[data-density="20"|"22"|"26"]` (default 22). `color-scheme` set per theme.
  - `base.css`: box-sizing reset; `body` `font: var(--fs)/var(--row) "IBM Plex Sans Condensed", sans-serif`, `font-variant-numeric: tabular-nums`; classes used by later tasks: `.row` (height `var(--row)`, no vertical padding, 6 px horizontal), `.row.cursor` (outline `--accent` 1 px inset), `.row.selected` (`--sel` background), `.ctl` (height `var(--ctl-h)`, radius, 1 px `--line` border, `--panel` background), `.mark` (`--mark` square, 1 px border, the character centred at 9 px), `.ref` (colour from `--ref-color`), `.dim`, `.tag`, `.prio` (`--warn`), `.struck` (line-through, `--dim`), `.dot-todo` (5 px `--accent` dot), `.bubble` (`--special`), `.pending` (2 px `--warn` left border), `.mono` (`"IBM Plex Mono"`), `.grab` (4 px splitter, `--line`, `--accent` on hover/drag).
  - `fonts.ts`: imports `@fontsource/ibm-plex-sans-condensed/latin-400.css`, `latin-500.css`, `latin-600.css`, `latin-ext-400.css`, `latin-ext-500.css`, `latin-ext-600.css`, `@fontsource/ibm-plex-mono/latin-400.css`, `latin-ext-400.css`.
  - `settings.ts`:
    - `type ThemeSetting = "system" | "dark" | "light"`; `type Density = 20 | 22 | 26`
    - `interface Settings { theme: ThemeSetting; density: Density; workspace: string | null; lastHeading: string | null }`
    - `const SETTINGS_KEY = "iss.settings.v1"`; `const DEFAULT_SETTINGS: Settings = {theme: "system", density: 22, workspace: null, lastHeading: null}`
    - `parseSettings(raw: string | null): Settings` (bad or missing parts → defaults, per field)
    - `effectiveTheme(s: ThemeSetting, osDark: boolean): "dark" | "light"`
    - `toggledTheme(s: ThemeSetting, osDark: boolean): "dark" | "light"` (the opposite of the effective one; the toggle stores an explicit theme — Decision 8)
  - `index.html` pre-paint script (inline, before the stylesheet): reads `localStorage["iss.settings.v1"]`, sets `document.documentElement.dataset.theme` (system → `matchMedia("(prefers-color-scheme: dark)")`) and `dataset.density`; any error → dark, 22.

- [ ] **Step 1: Failing tests** `parse defaults on garbage` (`null`, `"{"`, `'{"density": 23, "theme": "blue"}'` → defaults for the bad fields, others kept), `effective theme follows os only for system`, `toggle stores the opposite of what is shown` (`toggledTheme("system", true) === "light"`, `toggledTheme("light", true) === "dark"`).
- [ ] **Step 2:** → FAIL. **Step 3:** Implement. **Step 4:** Checks pass; `grep -rE "fonts\.googleapis|fonts\.gstatic|https?://[^\"' )]*\.woff" ../src/iss/static` prints nothing and `ls ../src/iss/static/assets/*.woff2` lists the Plex files.
- [ ] **Step 5:** Commit `web: design tokens, dark and light themes, density, bundled Plex fonts`.

---

### Task 4: Filter parser and matcher (parallel, wave 2)

**Files:**
- Create: `web/src/lib/filter.ts`
- Test: `web/src/lib/filter.test.ts`

**Interfaces:**
- Consumes: `IssueSummary`, `TodoLineView` (Task 2).
- Produces:
  - `type IsKey = "closed" | "open" | "conflict" | "unpushed" | "todo" | "local"`
  - `type Term = {neg: boolean} & ({k: "word"; v: string} | {k: "tag"; v: string} | {k: "prio"; v: 1 | 2 | 3} | {k: "col" | "remote" | "repo"; v: string} | {k: "due"; op: "<" | "<=" | ">" | ">=" | "="; v: string} | {k: "due-none"} | {k: "is"; v: IsKey})`
  - `interface Filter { terms: Term[]; bad: {token: string; reason: string}[] }`
  - `interface FilterSubject { title: string; ref: string | null; tags: string[]; priority: number; column: string | null; remote: string | null; repoKey: string | null; due: string | null; closed: boolean; conflict: boolean; unpushed: boolean; onTodo: boolean; local: boolean }`
  - `parseFilter(text: string): Filter` — tokens split on whitespace, `"…"` keeps a phrase as one word; leading `-` negates (a lone `-` is a word). `#x` tag; `!`, `!!`, `!!!` priority; `col:`, `remote:`, `repo:`; `due:none`, `due:YYYY-MM-DD`, `due<…`, `due<=…`, `due>…`, `due>=…`; `is:` one of `IsKey`. A malformed date or unknown `is:` value goes to `bad` and is ignored; an unknown `key:value` is a plain word (Decision 5). Values compare case-insensitively.
  - `matches(f: Filter, s: FilterSubject): boolean` — every term holds (AND); words: substring of title or ref; `#x`: equals a tag or the column (lines show the column as a `#tag`); `!!`: priority exactly 2; `repo:x`: last segment of `repoKey`, or `project/name`, or the whole key; `due` comparisons on `YYYY-MM-DD` strings, false when `due` is null; `is:todo` = `onTodo`; `is:unpushed` = `unpushed`.
  - `subjectOfSummary(s: IssueSummary): FilterSubject` (`unpushed` = `s.unpushed.length > 0`, `onTodo` = `s.on_todo`, `ref` = `s.short_ref`).
  - `subjectOfTodoLine(line: TodoLineView, summary: IssueSummary | undefined): FilterSubject` — an issue line with its summary → `subjectOfSummary` with `onTodo: true`; a task line (or an issue line whose summary is missing) → from the line's parts: `closed` = `struck`, `column`/`remote`/`repoKey` null, `onTodo: true`, `local: false`.

- [ ] **Step 1: Failing tests** (a `subj(overrides)` helper):
  - `words match title and ref, all must match` (`"login fix"` matches "Fix login timeout"; `"api#1"` matches by ref; `"login nope"` doesn't);
  - `tag matches tags and column` (`#backend`; `#doing` with `column: "doing"`, empty tags);
  - `priority levels are exact` (`!!` matches 2, not 3);
  - `col remote repo` (`repo:api` matches `repoKey: "work/example/api"`; `repo:example/api` too; `remote:me`);
  - `due comparisons and none` (`due<2026-12-15` true for `2026-12-14`, false for `2026-12-15` and for null; `due<=` true for equal; `due:none` only null; `due:2026-12-15` equal);
  - `is keys` (each of the six);
  - `negation` (`-is:todo`, `-#backend`, `-login`);
  - `quoted phrase` (`"\"fix login\""` matches "Fix login timeout", not "login fix");
  - `bad tokens are reported and ignored` (`due<2026-13-45` and `is:weird` → in `bad`, filter matches everything else);
  - `unknown key is a word` (`foo:bar` → `{k: "word", v: "foo:bar"}`);
  - `empty filter matches all`;
  - `task line subject` (`struck: true` → `closed`; `col:doing` never matches a task; `-col:doing` does).
- [ ] **Step 2:** → FAIL. **Step 3:** Implement. **Step 4:** Checks pass.
- [ ] **Step 5:** Commit `web: filter syntax (design 2.6) parsed and matched in the browser`.

---

### Task 5: TODO helpers (parallel, wave 2)

**Files:**
- Create: `web/src/lib/todo.ts`
- Test: `web/src/lib/todo.test.ts`

**Interfaces:**
- Consumes: `TodoLineView`, `TodoView`, `WorkspaceView`, `ColumnView` (Task 2).
- Produces:
  - `isItem(l: TodoLineView): boolean` (`kind` is `issue` or `task`); `headings(lines): string[]`
  - `interface Section { heading: string | null; headingIndex: number | null; items: number[] }`; `sections(lines: TodoLineView[]): Section[]` (a first headless section only when it has items)
  - `visibleRows(lines: TodoLineView[], keep?: (l: TodoLineView) => boolean): number[]` — indices of headings and items in file order; other lines (title, blanks, comments) never; with `keep`, items failing it are hidden and headings whose section keeps no item are hidden.
  - `moveTarget(lines: TodoLineView[], index: number, dir: "up" | "down"): {before: number} | {heading: string} | null` — the `TodoMoveRequest` for `Alt+↑/↓` (Decision 6): down → `before: next item + 1` when the section has a next item; else the next section: `before: its first item`, or `heading: its name` when empty; else null. Up → `before: previous item` in the section; else the previous section with a heading: `heading: its name` (end of section); else null.
  - `type LineRef = {address: string} | {kind: string; text: string; index: number}`; `lineRef(l: TodoLineView): LineRef`; `findLine(lines: TodoLineView[], ref: LineRef): number | null` (issue by address; else the line with the same kind and text nearest to `index`).
  - `columnForMark(ws: WorkspaceView, marks: Record<string, string[]>, mark: string): string | null` (first column of `marks[mark]` the workspace has, as iss does); `markOfColumn(ws: WorkspaceView, column: string): string`.
  - `priorityText(p: number | null | undefined): string` (`""`, `!`, `!!`, `!!!`).

- [ ] **Step 1: Failing tests** over a fixture built like the real `/api/todo` answer (`# TODO`, blank, comment, blank, `## Now`, blank, issue `me:api#1`, task `call bob`, blank, `## Later`, blank, issue `me:mgmt#1`, blank, `## Empty`):
  - `sections and visible rows skip other lines`;
  - `visible rows with keep hides empty sections` (keep only `call bob` → `[Now heading, call bob]`);
  - `move down within section` (`api#1` → `{before: <call bob index> + 1}`);
  - `move down from last item goes to next section start` (`call bob` → `{before: <mgmt#1 index>}`);
  - `move down into empty section uses heading` (`mgmt#1` → `{heading: "Empty"}`);
  - `move up from first item goes to end of previous section` (`mgmt#1` → `{heading: "Now"}`); `move up at top is null`;
  - `find line by address after a reorder; task by text near index`;
  - `column for mark` (marks default from README: `" "` → `backlog`; a workspace without `on_hold` → `columnForMark(.., "h") === null`).
- [ ] **Step 2:** → FAIL. **Step 3:** Implement. **Step 4:** Checks pass.
- [ ] **Step 5:** Commit `web: TODO structure helpers (rows, move targets, line identity, marks)`.

---

### Task 6: Views, layout state and selection (parallel, wave 2)

**Files:**
- Create: `web/src/lib/views.ts`, `web/src/lib/layout.ts`, `web/src/lib/selection.ts`
- Test: `web/src/lib/views.test.ts`, `web/src/lib/layout.test.ts`, `web/src/lib/selection.test.ts`

**Interfaces:**
- Consumes: `ConfigView`, `IssueSummary`, `ColumnView`, `WorkspaceView` (Task 2).
- Produces in `views.ts`:
  - `type Scope = {kind: "all"} | {kind: "workspace"; ws: string} | {kind: "project"; ws: string; project: string} | {kind: "repo"; key: string}`
  - `type View = {kind: "todo"} | {kind: "project"; scope: Scope; mode: "board" | "list"; closed: "recent" | "all"} | {kind: "issue"; address: string}`
  - `scopeToString(s)` → `all` | `ws:<ws>` | `project:<ws>/<project>` | `repo:<repo key>`; `scopeFromString(t: string): Scope | null`
  - `viewKey(v: View): string` → `todo` | `project:<scope>:<mode>:<closed>` | `issue:<address>`
  - `viewToLocation(v): {to: "/todo" | "/project" | "/issue"; search: Record<string, string>}` (`/project?scope=…&mode=…&closed=…`, `closed` left out when `recent`; `/issue?address=…`); `viewFromLocation(path: string, search: Record<string, unknown>): View | null`
  - `inScope(s: IssueSummary, scope: Scope): boolean` (workspace/project by `s.workspace`/`s.project`, repo by `s.repo`)
  - `scopeExists(scope, config): boolean`; `scopeWorkspaces(scope, config): WorkspaceView[]`
  - `boardColumns(scope, config): ColumnView[] | null` — the workspace's columns; for a scope spanning workspaces, the first one's columns when every spanned workspace has the same column names in the same order, else null (design: List mode only)
  - `viewTitle(v, config, issues: Map<string, IssueSummary>): string` → `TODO`; `<ws> board` / `<ws> list`, `<project> board|list`, `<repo name> list`, `all list`; issue → its `short_ref` (or the address)
  - `remoteColorVar(remote: string, config: ConfigView): string` → `var(--warn)` for a local remote; GitLab remotes in config order → `var(--accent)`, `var(--ok)`, `var(--remote-3)`, `var(--remote-4)`, repeating
- Produces in `layout.ts` (all pure; return a new object):
  - `type DockTab = "preview" | "log" | "sync" | "conflicts" | "labels"`
  - `interface Tab { id: string; view: View; filter: string; sort: {id: string; desc: boolean} | null }`
  - `interface Group { id: string; tabs: string[]; active: string | null }`
  - `interface Layout { v: 1; tabs: Record<string, Tab>; groups: Group[]; sizes: number[]; focus: number; dock: {open: boolean; height: number; tab: DockTab} }`
  - `const LAYOUT_KEY = "iss.layout.v1"`, `MAX_GROUPS = 3`, `MIN_SIZE = 0.15`
  - `defaultLayout(firstWorkspace: string | null): Layout` — group 0 `[TODO]`, group 1 `[board of firstWorkspace]` (no group 1 without a workspace), sizes `[0.45, 0.55]`, focus 0, dock `{open: true, height: 220, tab: "preview"}` (design 2.4 first start)
  - `openView(l, view, opts?: {group?: number}): Layout` — a tab with the same `viewKey` is activated and its group focused; otherwise a new tab (`id` = `t` + increasing number unique in `l.tabs`) after the active tab of `opts.group ?? l.focus`
  - `closeTab(l, id)`, `activateTab(l, id)`, `replaceView(l, id, view)`, `setFilter(l, id, text)`, `setSort(l, id, sort)`
  - `moveTab(l, id, toGroup, index)`; `splitTo(l, id, group, side: "left" | "right")` (new group beside `group`, refused — returns `l` — at `MAX_GROUPS`); `splitAside(l, id)` (`Ctrl+\`: `splitTo` right of the tab's group; at `MAX_GROUPS` moves the tab to the next group, wrapping); a group left empty is removed and its size given to its neighbour; the last group stays even when empty
  - `focusGroup(l, n)` (no-op beyond the groups); `setSizes(l, sizes)` (each ≥ `MIN_SIZE`, sum 1); `setDock(l, patch)` (height clamped 80–800)
  - `renameAddresses(l, map: Record<string, string>)` (issue views follow a `renamed` event)
  - `focusedTab(l): Tab | null`
  - `normalize(raw: unknown, firstWorkspace: string | null): Layout` — keeps every valid tab and group; drops tabs with unknown kinds or bad scopes, ids referenced by no tab, duplicate tab ids in groups; groups beyond 3 have their tabs appended to the third; sizes of the wrong length or not summing to ~1 → equal; focus clamped; dock fields defaulted one by one. Not an object, wrong `v`, or no tab left → `defaultLayout(firstWorkspace)`.
- Produces in `selection.ts`: `toggle(sel: ReadonlySet<string>, id): Set<string>`; `range(sel, order: string[], anchor: string | null, to: string): Set<string>` (adds every id between anchor and `to` in `order`); `all(order: string[]): Set<string>`.

- [ ] **Step 1: Failing tests:**
  - `views.test.ts`: `scope round trip` (each kind; `scopeFromString("bogus") === null`); `view location round trip` (todo, project with `closed: "all"`, issue `me:api#1` with `#` intact); `in scope`; `board columns null across workspaces with different columns` (and the columns when they are the same); `view titles`; `remote colours` (local → warn; two GitLab remotes → accent, ok).
  - `layout.test.ts`: `default layout is TODO left board right preview dock`; `open existing view focuses it`; `open adds after active in focused group`; `close removes empty group and keeps sizes summing to 1`; `split aside creates group up to three then moves`; `split refused at three groups`; `move tab between groups`; `focus group out of range is no-op`; `sizes clamped and normalised`; `rename addresses retargets issue tabs`; `normalize repairs bad input` (4 groups → 3 with all tabs kept; unknown tab kind dropped; sizes `[1, 1]` → `[0.5, 0.5]`; focus 7 → last group; dock height 5 → 80); `normalize falls back to default on garbage` (`"x"`, `null`, `{v: 2}`).
  - `selection.test.ts`: `toggle`, `range from anchor either direction`, `range without anchor selects one`, `all`.
- [ ] **Step 2:** → FAIL. **Step 3:** Implement. **Step 4:** Checks pass.
- [ ] **Step 5:** Commit `web: views, URLs and the panel layout state`.

---

### Task 7: Data layer — queries, cache patching, events, writes, notices (parallel, wave 2)

**Files:**
- Create: `web/src/data/queryClient.ts`, `web/src/data/queries.ts`, `web/src/data/cache.ts`, `web/src/data/events.ts`, `web/src/data/mutations.ts`, `web/src/data/notices.ts`
- Test: `web/src/data/cache.test.ts`, `web/src/data/mutations.test.ts`

**Interfaces:**
- Consumes: Task 2 client and types.
- Produces:
  - `queryClient.ts`: `createIssQueryClient(): QueryClient` (`staleTime: Infinity`, `retry: 1`, `refetchOnWindowFocus: false`: the event stream keeps data fresh). Types come from `@tanstack/query-core` so the module runs in Node tests.
  - `queries.ts`: `qk = {config: ["config"], state: ["state"], issues: ["issues"], todo: ["todo"], pending: ["pending"], issue: (a: string) => ["issue", a]} as const`; Solid hooks `useConfig()`, `useServerState()`, `useIssues()`, `useTodo()`, `usePending()`, `useIssue(address: () => string | null)` (disabled for null), `useIssueMap(): () => Map<string, IssueSummary>` (memo by address).
  - `cache.ts`: `patchIssues(list: IssueList, changed: IssueSummary[], removed: {key: string; address: string}[]): IssueList` (removed by address; changed replace in place by address, new ones appended; problems kept); `upsertIssue(list: IssueList, s: IssueSummary): IssueList` (stores only `IssueSummary` fields).
  - `events.ts`: `applyEvent(qc: QueryClient, type: EventType, data: unknown, hooks: {renamed(map: Record<string, string>): void}): void`:
    - `hello` → `qc.invalidateQueries()` (all; the server has no replay — stage 2 Decision 5);
    - `issues` → `setQueryData(qk.issues, patchIssues(...))`, `invalidateQueries(qk.issue(a))` for each changed/removed address;
    - `lists` → patch `state.todo_revision` / `state.pending`; invalidate `qk.todo` when the revision differs from the cached TODO's; invalidate `qk.pending`;
    - `config` → invalidate `config`, `state`, `issues`, `todo`;
    - `sync` → `state.sync = data`; `remotes` → `state.remotes = data.remotes`; `log` → invalidate `["log"]` (stage 4 uses it);
    - `renamed` → `hooks.renamed(data.renamed)`.
    `connectEvents(qc, hooks): {close(): void; status: Accessor<"live" | "reconnecting">}` — `new EventSource("/api/events")`, one listener per type calling `applyEvent`; `onerror` → `"reconnecting"` (the browser retries; the next `hello` refetches).
  - `notices.ts`: `notify(text: string, kind?: "info" | "error"): void`, `notices(): Notice[]` (Solid signal; each `{id, text, kind}` expires after 8 s), `dismiss(id)`.
  - `mutations.ts` — each write is a function `(qc, req) => Promise<Result<T>>` with `type Result<T> = {ok: true; value: T} | {ok: false; error: ApiError}`; never throws for API errors:
    - TODO writes `todoAdd`, `todoMove`, `todoRemove`, `todoAddHeading`, `todoRenameHeading`, `todoRemoveHeading`, `todoAddTask`, `todoEditTask`, `todoTaskToIssue`: on success `setQueryData(qk.todo, res.todo)`; on 409 invalidate `qk.todo` and `notify("TODO.md changed; reloaded. " + error, "error")`; other errors `notify(error.message, "error")`.
    - `editIssue(qc, req)`: on success `upsertIssue` with `res.issue` and `setQueryData(qk.issue(res.address), res.issue)`; on 409 with `body.issue`: same upsert with the current issue, `notify(error, "error")`.
    - `applyListEdits(qc)`, `startSync(qc, {push})` (notice on error; sync progress arrives as events).
    - Every success with a non-empty `renamed` map calls the module-level hook set with `onRenamed(fn: (map: Record<string, string>) => void)`; Task 9 sets it (and passes the same function to `connectEvents`) to `layoutStore.update(l => renameAddresses(l, map))`.

- [ ] **Step 1: Failing tests** (`new QueryClient()` from `@tanstack/query-core`; `fetch` stubbed):
  - `cache.test.ts`: `patch replaces in place, appends new, drops removed`; `upsert keeps summary fields only`; `hello invalidates everything` (spy on `invalidateQueries`); `issues event patches list and invalidates full issue`; `lists event refetches todo only when revision changed`; `renamed event calls hook`; `sync and remotes events patch state`.
  - `mutations.test.ts`: `todo move sets todo from response`; `stale todo revision refetches and reports, no retry` (409 → exactly one `fetch` call, `qk.todo` invalidated, an error notice containing "TODO.md changed"); `edit sets issue caches`; `edit 409 with issue updates cache and reports` (the cached summary now has the 409 body's title; one error notice); `network error becomes a notice and ok false`.
- [ ] **Step 2:** → FAIL. **Step 3:** Implement. **Step 4:** Checks pass.
- [ ] **Step 5:** Commit `web: query cache fed by the event stream; writes that update it from responses`.

---

### Task 8: Keys (parallel, wave 2)

**Files:**
- Create: `web/src/lib/keys.ts`
- Test: `web/src/lib/keys.test.ts`

**Interfaces:**
- Produces:
  - `type Command = "down" | "up" | "select" | "open" | "todo" | "todoPick" | "move" | "editTitle" | "close" | "new" | "filter" | "goto" | "splitAside" | "focus1" | "focus2" | "focus3" | "toggleDock" | "undo" | "prio0" | "prio1" | "prio2" | "prio3" | "due" | "estimate" | "tags" | "toHeading" | "addTask" | "addHeading" | "remove" | "toIssue" | "lineUp" | "lineDown" | "escape"`
  - `interface KeyInput { key: string; ctrl: boolean; alt: boolean; shift: boolean; meta: boolean; inText: boolean; composing: boolean }`
  - `resolveKey(e: KeyInput): Command | null` — design 2.8: `j`/`ArrowDown` down, `k`/`ArrowUp` up, `x` select, `Enter` open, `t` todo, `T` todoPick, `m` move, `e` editTitle, `c` close, `n` new, `/` filter, `g` goto, `Ctrl+\` splitAside, `Ctrl+1..3` and `Alt+1..3` focus (Decision 11), `Ctrl+J` toggleDock, `Ctrl+Z` undo; quick fields (Decision 10): `0`–`3` prio, `d` due, `s` estimate, `#` tags, `h` toHeading, `a` addTask, `A` addHeading, `Delete`/`Backspace` remove, `i` toIssue, `Alt+ArrowUp`/`Alt+ArrowDown` lineUp/lineDown; `Escape` escape. While `composing`: null. While `inText`: only `Escape`, `Ctrl+…` and `Alt+…` resolve. `meta` combos resolve to null (left to the browser).
  - `type HintView = "todo" | "board" | "list" | "issue" | "none"`; `hints(v: HintView): [key: string, label: string][]` — the status line's hints (design 2.8), e.g. TODO: `j/k move · Alt+↑↓ reorder · t… ` as pairs.
  - `isTextTarget(el: Element | null): boolean` (input other than checkbox/radio/button, textarea, select, `contenteditable`).

- [ ] **Step 1: Failing tests:** `design keys resolve` (table over every key above); `single letters ignored in text fields` (`t`, `x`, `j`, `/`, `Enter`, `Delete` with `inText` → null); `escape and ctrl combos still resolve in text fields` (`Escape`, `Ctrl+J`, `Ctrl+\`, `Alt+ArrowDown`); `composition ignored`; `meta combos left to the browser`; `hints exist for each view`.
- [ ] **Step 2:** → FAIL. **Step 3:** Implement. **Step 4:** Checks pass.
- [ ] **Step 5:** Commit `web: keyboard map (design 2.8) with text-field guard`.

---

### Task 9: Shell — stores, router, tab groups, dock, status line, key dispatch, view stubs

**Files:**
- Create: `web/src/state/layoutStore.ts`, `web/src/state/settingsStore.ts`, `web/src/state/selectionStore.ts`, `web/src/state/commands.ts`, `web/src/App.tsx`, `web/src/router.ts`, `web/src/shell/TabGroups.tsx`, `web/src/shell/TabStrip.tsx`, `web/src/shell/Splitter.tsx`, `web/src/shell/Dock.tsx`, `web/src/shell/StatusLine.tsx`, `web/src/shell/TopBar.tsx` (minimal: name, filter box, theme toggle), `web/src/shell/keyboard.ts`, `web/src/shell/dnd.ts`, `web/src/views/registry.tsx`, stubs `web/src/views/todo/TodoView.tsx`, `web/src/views/project/ProjectView.tsx` (complete, see below), `web/src/views/project/BoardMode.tsx`, `web/src/views/project/ListMode.tsx`, `web/src/views/issue/IssueTab.tsx`, `web/src/dock/Preview.tsx`, `web/src/dock/Placeholder.tsx`
- Modify: `web/src/main.tsx` (QueryClient provider, router, `connectEvents`)
- Test: `web/src/state/layoutStore.test.ts`

**Interfaces:**
- Consumes: Tasks 3, 6, 7, 8.
- Produces:
  - `layoutStore.ts`: `createLayoutStore(storage: Pick<Storage, "getItem" | "setItem">, firstWorkspace: () => string | null)` → `{layout: Accessor<Layout>; update(fn: (l: Layout) => Layout): void; pruneScopes(config: ConfigView): void}`; persisted under `LAYOUT_KEY` (debounced 200 ms); loaded with `normalize`. `pruneScopes` closes project tabs whose scope no longer exists in the config (run on each config load). The app's instance: `export const layoutStore`.
  - `settingsStore.ts`: `settings: Accessor<Settings>`, `setSettings(patch)`, persisted under `SETTINGS_KEY`; an effect keeps `<html data-theme data-density>` current and follows `prefers-color-scheme` while `theme === "system"`.
  - `selectionStore.ts`: per tab id `cursor(tabId): string | null` (an address, or `"line:" + JSON.stringify(LineRef)` for a TODO non-issue row — helper `cursorRef`), `setCursor(tabId, c)`, `selected(tabId): ReadonlySet<string>`, `setSelected(tabId, set)`, `anchor`; not persisted.
  - `commands.ts`: `registerCommands(tabId: string, handlers: Partial<Record<Command, () => void>>): () => void` (call in a component, unregister on cleanup); `runCommand(cmd: Command): boolean` (focused tab's handler first, then global handlers registered with `registerGlobal`); unhandled stage 4 commands (`new`, `undo`, `open` on non-issue rows) → `notify("<what>: not built yet")`.
  - `keyboard.ts`: one `keydown` listener on `window` → `resolveKey({..., inText: isTextTarget(document.activeElement), composing: e.isComposing})` → `runCommand`; `preventDefault` when handled. Global handlers: `filter` (focus `#filter`), `goto` (focus `#goto`, Task 10), `splitAside`, `focus1..3`, `toggleDock`, `escape` (blur text field).
  - `dnd.ts`: typed drag data over pragmatic-drag-and-drop: `type DragData = {type: "tab"; tabId: string} | {type: "issue"; address: string} | {type: "todo-line"; index: number}`; `dragData(d): Record<string, unknown>`, `readDrag(source): DragData | null`.
  - `router.ts`: TanStack Router (code-based) with a root route rendering `<App/>` and child routes `/`, `/todo`, `/project` (`validateSearch` → `scope`, `mode`, `closed`), `/issue` (`address`); route components render nothing. Sync (Decision 3): on navigation, `viewFromLocation` → `layoutStore.update(l => openView(l, v))`; when the focused tab changes, `navigate({to, search, replace: true})` from `viewToLocation`. `/` keeps the remembered layout.
  - `TabGroups.tsx`: groups side by side with `Splitter` (4 px, pointer drag → `setSizes`); each group: `TabStrip` (tabs with title from `viewTitle`, × to close, middle-click closes, click activates and focuses the group; tabs are draggable; the strip is a drop target → `moveTab` at the hovered index; a group's body left/right 15 % edge is a drop target → `splitTo`, shown as a 4 px `--accent` bar), a `+` button opening `ViewMenu` (Task 10; here a stub button), and the active tab's view from `registry.tsx`. Focused group's strip shows a 1 px `--accent` top line.
  - `Dock.tsx`: strip `Preview`, `Log`, `Sync`, `Conflicts <n>` (count of summaries with `conflict`), `Labels`; top splitter resizes (`setDock({height})`); a hide button and `Ctrl+J`; `Preview` → `<Preview/>`, the others → `<Placeholder name=…/>` ("Log comes with the next stage of the app." etc.).
  - `StatusLine.tsx` (11 px): hints of the focused view (`hints`), the latest notice (errors in `--warn`), connection state when reconnecting, and right-aligned "last sync <time>" from `state.sync.last.finished`.
  - `App.tsx`: config error banner (from `state.config_error`: the error text, full width above the groups, `--warn`); `TopBar`, `TabGroups`, `Dock`, `StatusLine`; while loading, an empty shell (no spinner).
  - `registry.tsx`: `viewComponent(v: View): Component<{tab: Tab; focused: boolean}>`.
  - Stub components with final props (filled in Tasks 12–15): `TodoView(props: {tab: Tab; focused: boolean})`, `BoardMode(props: {tab: Tab; focused: boolean; issues: IssueSummary[]; columns: ColumnView[]})`, `ListMode(props: {tab: Tab; focused: boolean; issues: IssueSummary[]})`, `IssueTab(props: {tab: Tab; focused: boolean})`, `Preview()`.
  - `ProjectView.tsx` (complete here): a 20 px header (scope title, Board/List toggle — Board disabled with a tooltip when `boardColumns` is null —, "closed: recent / all" toggle, count "n of m"); computes `issues` = in scope, `recent` unless `closed === "all"` (then all), and `matches(parseFilter(tab.filter), subjectOfSummary(s))`; renders `BoardMode` or `ListMode`.
  - `TopBar.tsx` here: `iss`, filter input `#filter` bound to the focused tab's `filter` (`setFilter`), with the parser's `bad` tokens shown as a `--warn` underline and a `title` listing them; theme toggle button (`toggledTheme`). Task 10 completes the bar.

- [ ] **Step 1: Failing tests** `layoutStore.test.ts` (in-memory storage, fake timers): `loads default when storage empty`; `persists after update` (after 200 ms `setItem(LAYOUT_KEY, …)` with the new tab); `loads a stored layout through normalize`; `prunes project tabs whose scope vanished` (a tab for `ws:old` closed when the config has no `old`).
- [ ] **Step 2:** → FAIL. **Step 3:** Implement.
- [ ] **Step 4:** Checks pass; by hand against a throwaway folder (`uv run iss serve --port 8799` after `npm run build`): first start shows TODO left, the first workspace's board right (stub content), dock with Preview; dragging a tab to the other group's strip moves it; `Ctrl+\` splits; reload keeps the arrangement; the URL follows the focused tab and opening `/todo` in a new browser tab focuses the TODO.
- [ ] **Step 5:** Commit `web: panel model shell (tab groups, dock, status line, URLs, keys)`.

---

### Task 10: Top bar (parallel with 11, wave 4)

**Files:**
- Modify: `web/src/shell/TopBar.tsx`
- Create: `web/src/shell/ViewMenu.tsx`, `web/src/shell/GoTo.tsx`, `web/src/shell/RemoteStates.tsx`
- Modify: `web/src/shell/TabStrip.tsx` (only to mount `ViewMenu` on the `+` button)

**Interfaces:**
- Consumes: Task 7 (`useServerState`, `useIssues`, `useConfig`, mutations `applyListEdits`, `startSync`, `client.resolve`), Task 9 stores.
- Produces (design 2.4 top bar, left to right):
  - Workspace switch: one 20 px segment per workspace; the selected one is `settings.workspace` (default: first) and is the default scope of new project views.
  - `GoTo` (`#goto`, `g`): Enter → `resolve(q)`; `{address}` → `openView({kind: "issue", address})`; `{candidates}` → a Kobalte `Popover` listing them (Enter/click opens); 404 → notice "no issue <q>".
  - Filter box (from Task 9).
  - `RemoteStates`: per remote `name` + state from `state.remotes` (`ok` in `--ok`, `down` in `--warn` with `message` as `title`, `local` dim, `unknown` dim italic).
  - "n to push": count of summaries with `!local && unpushed.length > 0` (title lists them); hidden when 0.
  - "n list edits waiting · Apply" when `state.pending > 0` → `applyListEdits` (design 1.3).
  - `Pull` / `Sync` buttons → `startSync({push: false})` / `startSync({push: true})`; while `state.sync.running`, both disabled and the status line shows `sync: <phase> <done>/<total>` (the Sync dock tab is stage 4).
  - Settings menu (Kobalte `DropdownMenu`): theme (system / dark / light), density (20 / 22 / 26).
  - `ViewMenu` (Kobalte `DropdownMenu` on each group's `+`): TODO; Board of each workspace; List of each workspace, each project, each repo (submenus per workspace); All issues (list). Opens in that group via `openView(l, v, {group})`.

- [ ] **Step 1:** No unit test (wiring only; logic is in Tasks 6–7, covered by Task 16).
- [ ] **Step 2:** Implement.
- [ ] **Step 3:** Checks pass; by hand: Pull on a folder with only local remotes finishes and the status line shows the last sync time; go-to `api#1` opens the issue tab; an unknown ref shows the notice.
- [ ] **Step 4:** Commit `web: top bar (workspaces, go-to, remote states, to-push, list edits, pull/sync, settings, view menu)`.

---

### Task 11: Quick-field editors and actions (parallel with 10, wave 4)

**Files:**
- Create: `web/src/data/actions.ts`, `web/src/ui/IssueRow.tsx`, `web/src/ui/quick/MarkCell.tsx`, `web/src/ui/quick/PriorityCell.tsx`, `web/src/ui/quick/InlineEdit.tsx`, `web/src/ui/quick/TagsCell.tsx`, `web/src/ui/quick/DueCell.tsx`, `web/src/ui/quick/EstCell.tsx`, `web/src/ui/quick/HeadingPicker.tsx`, `web/src/ui/quick/ColumnPicker.tsx`, `web/src/ui/quick/RepoPicker.tsx`
- Test: `web/src/data/actions.test.ts`

**Interfaces:**
- Consumes: Task 5 (`columnForMark`, `markOfColumn`, `priorityText`), Task 6 (`remoteColorVar`), Task 7 mutations, Task 9 `settingsStore`.
- Produces:
  - `type QuickField = "title" | "mark" | "priority" | "due" | "estimate" | "tags"`
  - `issueEditRequest(s: IssueSummary, field: QuickField, value: string | number, ctx: {config: ConfigView}): EditRequest | {error: string}` — always with `revision: s.revision`; `mark` → `changes.column` via `columnForMark` (null → `{error: "workspace <ws> has no column for [<mark>]"}`); `priority` 0–3; `due` `""` → `null`, else must match `YYYY-MM-DD`; `estimate` `""` → `0`, else the text (the server parses `2h`, `1d 4h`); `tags` → space-separated, leading `#` stripped, empty parts dropped (`changes.tags`); `title` trimmed, empty → error.
  - `taskEditRequest(line: TodoLineView, todoRevision: string, field: QuickField, value: string | number): TodoEditTaskRequest | {error: string}` — `line: line.index`, `revision`; `due`/`est` `""` clears (stage 1 rule); same checks.
  - `closeToggleRequest` for both kinds: issue → `changes.closed = !s.closed`; task → `struck = !line.struck` (design: cross out to close an issue or drop a task).
  - `sendToTodo(qc, s: IssueSummary, heading: string | null, todo: TodoView): Promise<void>` — already on the TODO → `notify("<ref> is already on the TODO under <heading>")`, no request; heading null → caller opens `HeadingPicker`; success stores `settings.lastHeading = heading`. `todoHeadingFor(todo: TodoView): string | null` — `settings.lastHeading` when it still exists, else null (design: "the chosen heading, or the last one used"; Decision 7).
  - Components (each one row high, 20 px controls, open on click or when the parent sets `open`; Enter commits, Escape cancels, blur commits; nothing is sent when the value didn't change):
    - `MarkCell(props: {mark: string; marks: {mark: string; label: string}[]; open?: boolean; onPick(mark: string): void})` — the 11 px square; Kobalte `DropdownMenu` of marks (label = column names).
    - `PriorityCell(props: {value: number; open?: boolean; onPick(p: number): void})` — `priorityText` in `--warn`; menu `—`, `!`, `!!`, `!!!`.
    - `InlineEdit(props: {value: string; editing: boolean; placeholder?: string; class?: string; onCommit(v: string): void; onCancel(): void})`.
    - `TagsCell`, `DueCell`, `EstCell` on top of `InlineEdit` (`DueCell` shows `[YYYY-MM-DD]` dim, `--warn` when past today; `EstCell` shows `est:3h`).
    - `HeadingPicker(props: {headings: string[]; open: boolean; onPick(h: string): void; onClose(): void})`, `ColumnPicker(props: {columns: ColumnView[]; current: string; open: boolean; onPick(c: string): void; onClose(): void})` (digits 1–9 pick), `RepoPicker(props: {repos: RepoView[]; open: boolean; onPick(key: string): void; onClose(): void})` — Kobalte `Popover` with a type-ahead list.
  - `IssueRow(props: {s: IssueSummary; config: ConfigView; cursor: boolean; selected: boolean; showColumn?: boolean; onClick(e: MouseEvent): void})` — mark, ref (remote colour), title, tags, `dot-todo` when `on_todo` (title: the heading), bubble, priority, due, estimate, closed → `.struck`, `unpushed` non-empty → amber `·` with title listing the fields, `conflict` → `--special` `!`. Used by board (Task 13) and list (Task 14).
  - `actions.ts` also exports `applyIssueField(qc, s, field, value, config)` and `applyTaskField(qc, line, todoRevision, field, value)`: build the request; `{error}` → `notify(error, "error")`; else the Task 7 mutation.

- [ ] **Step 1: Failing tests** `actions.test.ts`: `mark becomes column via marks` (`[/]` → `column: "doing"`, revision passed); `mark without column is an error`; `due empty clears, bad date is an error`; `estimate empty is zero, text passes through`; `tags parse` (`"#a  b #"` → `["a", "b"]`); `empty title is an error`; `task due and est empty clear`; `close toggles for issue and task`; `send to todo skips issue already on todo` (no fetch, notice); `heading falls back to null when last one is gone`.
- [ ] **Step 2:** → FAIL. **Step 3:** Implement. **Step 4:** Checks pass.
- [ ] **Step 5:** Commit `web: in-place quick-field editors and the requests they send`.

---

### Task 12: TODO view (parallel, wave 5)

**Files:**
- Modify: `web/src/views/todo/TodoView.tsx` (stub from Task 9)
- Create: `web/src/views/todo/TodoRow.tsx`

**Interfaces:**
- Consumes: Tasks 4, 5, 7, 9, 11.
- Produces (design 2.5 TODO):
  - Rows from `visibleRows(todo.lines, keep)` with `keep = l => matches(filter, subjectOfTodoLine(l, map.get(l.address)))` when the tab's filter is non-empty. TODO.md order; headings as 22 px rows (600 weight, `--dim` count of items).
  - `TodoRow`: mark (`MarkCell`), short ref coloured with `remoteColorVar` (issue lines; from the summary, falling back to the address), title (`InlineEdit`), tags (`TagsCell`; a tag equal to the issue's column is hidden — the mark shows it, Decision 12), `bubble` flag, priority, due, estimate — all from the line's parts (the file as it is, design 1.3), `struck` → `.struck`; an issue line listed in `pending.addresses` gets `.pending` with title "edited on the list; Apply list edits to write it"; an issue line whose summary is missing shows the ref dim.
  - Edit in place by click or key on the cursor row (`registerCommands`): `m` mark/column (`MarkCell` open), `0`–`3`, `d`, `s`, `#`, `e` (title; on a heading row: rename via `todoRenameHeading`), `c` cross out (issue: `closed` toggle; task: `struck`), `Delete` remove the line from the TODO (`todoRemove`; on a heading: `todoRemoveHeading`, its lines join the section above), `h` move to heading (`HeadingPicker` → `todoMove({line, heading})`), `Alt+↑/↓` reorder (`moveTarget` → `todoMove`; null → nothing), `a` add a plain task (an `InlineEdit` row at the end of the cursor's section → `todoAddTask({text, heading})`), `A` add a heading (inline row → `todoAddHeading({name, before: <next heading or null>})`), `i` task → local issue (`RepoPicker` with `repo.local` repos → `todoTaskToIssue`; no local repo → notice), `j`/`k` cursor over visible rows, `x` toggles selection (count shown in the status line; bulk actions are stage 4), `Enter` on an issue row → `openView({kind: "issue", address})`, `t` → notice "already on the TODO". Every write sends `todo.revision`; issue fields go through `applyIssueField`, task fields through `applyTaskField`.
  - After any TODO response the cursor follows its line via `lineRef` / `findLine`.
  - Drag: each item row is draggable (`{type: "todo-line"}`) and a drop target (closest edge from `-hitbox`): dropping above row r → `todoMove({line, before: r})`, below → `before: r + 1`; onto a heading row → `todoMove({line, heading})`. Heading rows also accept `{type: "issue"}` from project views → `sendToTodo(qc, s, heading, todo)` (design 2.5: drag onto a TODO heading in another group).
  - Empty TODO (no TODO.md lines yet): a one-line hint "Add a heading with A, or send issues here with t."

- [ ] **Step 1:** No new unit test (the logic is Tasks 4, 5, 7, 11; the view is covered by Task 16's TODO, quick field, reorder and filter tests).
- [ ] **Step 2:** Implement.
- [ ] **Step 3:** Checks pass; by hand against the throwaway folder: each key above changes TODO.md as expected (`cat TODO.md`), and a hand edit of TODO.md in an editor shows up within a second.
- [ ] **Step 4:** Commit `web: TODO view with in-place edits, reorder, headings, tasks`.

---

### Task 13: Project view, board mode (parallel, wave 5)

**Files:**
- Modify: `web/src/views/project/BoardMode.tsx` (stub)

**Interfaces:**
- Consumes: Tasks 5, 6, 7, 9, 11.
- Produces:
  - Rows are Task 11's `IssueRow`.
  - Board: the columns of `props.columns` left to right, equal widths, each a header (`name`, count) and its rows (`s.column === col.name`), sorted priority desc, due asc (nulls last), then iid (Decision 13). Not virtualised (Decision 14).
  - Keys: `j`/`k` within a column, `ArrowLeft`/`ArrowRight` across columns; `m` → `ColumnPicker` → `editIssue({address, revision, changes: {column}})` (a column, not a mark: the board shows columns); `t` → `sendToTodo` with `todoHeadingFor`, `T` → `HeadingPicker` first; `c`, `e`, `0`–`3`, `d`, `s`, `#` as in the TODO; `Enter` opens the issue tab; `x` select.
  - Drag: rows draggable as `{type: "issue", address}`; columns are drop targets → `editIssue({changes: {column}, revision})`; the TODO view's headings accept the same drag (Task 12).
  - The cursor issue of the focused tab is what Preview shows (`selectionStore.cursor`).

- [ ] **Step 1:** No new unit test (covered by Task 16's board and send-to-TODO tests).
- [ ] **Step 2:** Implement.
- [ ] **Step 3:** Checks pass; by hand: drag a row to another column → file's `column` changes; `t` sends to the last heading.
- [ ] **Step 4:** Commit `web: board mode with move between columns and send to TODO`.

---

### Task 14: Project view, list mode (parallel, wave 5)

**Files:**
- Modify: `web/src/views/project/ListMode.tsx` (stub)

**Interfaces:**
- Consumes: Task 11 `IssueRow` (cells), Task 6 `selection.ts`, Task 9 stores.
- Produces (design 2.5 List mode):
  - TanStack Table (v8 `createSolidTable`, `getCoreRowModel`, `getSortedRowModel`) with columns: select checkbox, ref, title, tags, column, priority, due, estimate, updated, on-TODO heading; single-column sort by header click (asc → desc → none), stored with `setSort`; default sort `column` (board order of the issue's workspace) then priority desc.
  - Rows virtualised with `createVirtualizer` (`estimateSize` = current `--row` in px from `settings.density`, overscan 10); header sticky.
  - Selection: checkbox click, `x`, Shift+click range (`range` with the anchor), header checkbox = select all filtered (`all`), `Escape` clears. A 20 px bar above the table while something is selected: "n selected" and the note "Bulk edit comes with the next stage." (design 2.7 is stage 4).
  - Keys as on the board (`j`/`k`, `t`, `T`, `m` → `ColumnPicker`, `c`, `e`, `0`–`3`, `d`, `s`, `#`, `Enter`); the cursor scrolls into view (`scrollToIndex`).

- [ ] **Step 1:** No new unit test (selection helpers are Task 6's; list rendering is covered by Task 16's filter test, which uses a list view).
- [ ] **Step 2:** Implement.
- [ ] **Step 3:** Checks pass; by hand with 1500 made-up local issues (`for i in $(seq 1500); do iss new …; done` in the throwaway folder, or copy files): scrolling stays smooth and the filter answers per key without visible lag.
- [ ] **Step 4:** Commit `web: list mode (sortable, virtualised, selectable)`.

---

### Task 15: Dock: Preview, issue tab route, markdown (parallel, wave 5)

**Files:**
- Create: `web/src/lib/markdown.ts`
- Modify: `web/src/dock/Preview.tsx`, `web/src/views/issue/IssueTab.tsx` (stubs)
- Test: `web/src/lib/markdown.test.ts`

**Interfaces:**
- Consumes: Tasks 7 (`useIssue`), 9, 11.
- Produces:
  - `markdown.ts`: one `MarkdownIt({html: false, linkify: true, breaks: false})` with `validateLink` allowing only `http:`, `https:`, `mailto:` and relative links; links get `target="_blank" rel="noopener noreferrer"`; `renderMarkdown(src: string): string`; `excerpt(src: string, maxLines = 12): string` (the first lines up to a paragraph boundary).
  - `Preview()` (design 2.5 Dock: Preview): for the focused tab's cursor — an issue: header (ref in remote colour, title, column, closed/open, remote, link to GitLab `url` when present, `path`), the quick fields editable with the Task 11 cells (mark/column, priority, due, estimate, tags, title), `unpushed` fields named in `--warn`, the start of the description (`renderMarkdown(excerpt(...))`, `max-height` with fade), the latest comment (author, time, rendered body), "Enter opens it as a tab". A plain task: its parts editable and an "Into a local issue…" button (`RepoPicker`). Nothing: a dim one-liner "Select an issue or task to preview it."
  - `IssueTab(props)`: the stage 4 editor route (design 2.5 Issue editor). Stage 3 renders the same content as Preview full width, title 14 px, plus a dim line "Full editing (description, comments) comes with the next stage." — stage 4 replaces this file. Follows `renamed` through the layout (Task 6 `renameAddresses`, wired in Task 9).

- [ ] **Step 1: Failing tests** `markdown.test.ts`: `renders basic markdown` (`**b**` → `<strong>`); `raw html is escaped` (`<img src=x onerror=alert(1)>` and `<script>` appear escaped, no `<img`/`<script` element); `javascript and data links are not links` (`[x](javascript:alert(1))`, `[x](data:text/html,…)` → no `href`); `links open in a new tab`; `excerpt stops at a paragraph after max lines`.
- [ ] **Step 2:** → FAIL. **Step 3:** Implement. **Step 4:** Checks pass.
- [ ] **Step 5:** Commit `web: Preview dock and the issue tab route, safe markdown`.

---

### Task 16: Browser test against a real `iss serve`

**Files:**
- Create: `web/playwright.config.ts`, `web/e2e/serve-fixture.mjs`, `web/e2e/shell.spec.ts`

**Interfaces:**
- Produces:
  - `playwright.config.ts`: `testDir: "e2e"`, `workers: 1`, `fullyParallel: false`, `use: {baseURL: "http://127.0.0.1:" + PORT, viewport: {width: 1600, height: 900}, colorScheme: "dark"}`, one project `chromium` (no `channel`: headless runs use the cached `chromium_headless_shell-1255`, which is `@playwright/test@1.65.2`'s build; never `npx playwright install`), `webServer: {command: "node e2e/serve-fixture.mjs", url: base + "/api/state", timeout: 60_000, reuseExistingServer: false}`. `PORT` = `process.env.E2E_PORT ?? 8798`.
  - `serve-fixture.mjs` (no network): `ISS` = `process.env.ISS` ?? `../.venv/bin/iss` if it exists ?? `uv run --offline --project .. iss`. Creates `fs.mkdtempSync(os.tmpdir() + "/iss-e2e-")` (data only; noexec doesn't matter), writes its path to `e2e/.root`; `iss init <dir>`; overwrites `iss.yaml` with `remotes: {me: {local: true}, side: {local: true}}`, `work/example/project.yaml` with `repos: {api: me:api, web: side:web}`; creates `home/workspace.yaml` (copy of work's) and `home/misc/project.yaml` (`repos: {mgmt: me:mgmt}`); then (cwd = dir) `iss new work/example/api "Fix login timeout #doing #backend !! [2026-12-15] est:3h"`, `… "Export CSV #todo"`, `… "Old thing #done"`, `iss new work/example/web "Navbar overflow #todo !"`, `iss new home/misc/mgmt "Plan offsite #doing !!!" -b "Long pasted instruction"`; appends to TODO.md exactly:
    ```

    ## Now

    - [/] [api#1](work/example/api/1-fix-login-timeout.md) Fix login timeout #doing #backend !! [2026-12-15] est:3h
    - [ ] call bob about budget #phone !

    ## Later

    - [/] [mgmt#1](home/misc/mgmt/1-plan-offsite.md) Plan offsite #doing !!!
    ```
    (lines must match the issues' current fields, or `iss board` reads the difference as a list edit); `iss board`; then spawns `iss serve --port PORT` in `dir` with inherited stdio and forwards SIGINT/SIGTERM.
  - `shell.spec.ts` (`test.describe.configure({mode: "serial"})`, helpers `root()` reading `e2e/.root`, `file(rel)`; every test's context routes `**/*` and aborts any URL not starting with the base URL, recording it; `afterEach` asserts the record is empty):
    - `first start shows the TODO, a board and Preview` (TODO tab in group 1 with rows `api#1`, `call bob about budget`, `mgmt#1` under `Now`/`Later`; group 2 tab `work board` with columns `backlog … done`; dock tab `Preview` active; `document.fonts.check('12px "IBM Plex Sans Condensed"')` true);
    - `open a board from the view menu` (`+` → Board → home: a `home board` tab, `mgmt#1` under `doing`, URL `/project?scope=ws%3Ahome&mode=board`);
    - `send an issue from the board to the TODO` (click `api#2` on the work board, press `t` → heading picker → `Later`: TODO shows `api#2` under `Later`; the board row gets the on-TODO dot; TODO.md has the `[api#2]` line after `## Later`; then `t` on `web#1` goes to `Later` without asking);
    - `edit a quick field in place` (priority cell of `call bob about budget` → `!!!`: row shows `!!!`, TODO.md has `- [ ] call bob about budget #phone !!!`; select `api#1`, Preview due field → `2026-12-20` + Enter: the issue file matches `/due: '?2026-12-20/`);
    - `reorder a TODO line` (cursor on `api#1`, `Alt+ArrowDown` → `call bob …` is first under `Now` in the view and in TODO.md; drag `mgmt#1` onto the `Now` heading → it is last under `Now` in TODO.md);
    - `filter narrows the focused view` (focus TODO, `/`, type `#backend`: only `api#1` and heading `Now` visible; the filter box keeps the text per tab — focus the board, the box is empty; type `-is:todo` there: `api#1` hidden on the board, `api#3` shown; type `due<2026-13-45`: the box marks a bad token; `Escape` blurs, and with the box focused `t` types a `t` instead of sending);
    - `theme toggle switches palettes and is remembered` (`body` background `rgb(23, 27, 34)`; click the toggle → `rgb(238, 240, 243)`; reload → still light; density 26 via the settings menu → a TODO row is 26 px high);
    - `outside edits appear live` (rewrite the title in `work/example/api/2-export-csv.md` with Node fs → the board row shows the new title within 5 s; no reload).

- [ ] **Step 1:** Write the fixture and the spec.
- [ ] **Step 2:** `npm run e2e` in `web/`. Each failure is a bug in Tasks 9–15: fix it in that task's files (record which in the commit message). Expected at the end: `8 passed`.
- [ ] **Step 3:** `npm run typecheck && npm test && npm run build` pass; `git status --short` shows no files left by the run outside `web/test-results/` (ignored) and `web/e2e/.root` (ignored).
- [ ] **Step 4:** Commit `web: browser test of the main loop against a real iss serve`.

---

### Task 17: Decisions file

**Files:**
- Modify: `docs/superpowers/plans/2026-12-10-web-app-decisions.md` (append `## Stage 3: frontend shell`: the Decisions below in short, notes from the build, "existing tests changed: none")

- [ ] **Step 1:** Write the section.
- [ ] **Step 2:** In `web/`: `npm run typecheck && npm test && npm run build && npm run e2e`; at the repo root `uv run pytest -q` (README and the build output must not break the server tests).
- [ ] **Step 3:** Commit `docs: stage 3 decisions`.

---

## Decisions

Places where the design leaves a choice; each picks the reading closest to the design and its purpose (100+ issues from several servers, the cross-server TODO as the main screen with local tasks beside real issues, far denser than GitLab).

1. **Drag and drop: `@atlaskit/pragmatic-drag-and-drop`** (+ `-hitbox` for closest edge). Framework-free (no React or Solid peer), small, native HTML5 drag so it works across tab groups and with virtualised rows that register on mount, and Playwright's `dragTo` drives it in Chromium. `@thisbeyond/solid-dnd` was the Solid-specific alternative; it doesn't cover cross-container drops onto arbitrary targets (TODO headings in another group) as directly.
2. **Markdown: `markdown-it` with `html: false`** and a link whitelist. Raw HTML is escaped by construction, so no sanitiser dependency; descriptions come from other GitLab users and the page can write to the local API (Review Focus 1).
3. **TanStack Router syncs the URL with the focused tab.** Several views are visible at once, so a route can't own the page: the URL always shows the focused tab's view (`/todo`, `/project?scope=…&mode=…&closed=…`, `/issue?address=…`), and opening a URL opens or focuses that view as a tab. `/` keeps the remembered arrangement. This is "every view has a URL" without one router outlet per group.
4. **Types generated from `/openapi.json`** (`openapi-typescript`, script `npm run gen:api`, output committed), so the frontend can't drift from `models.py` silently; hand-written types would. `typescript@~5.9` because `openapi-typescript` 7 declares `typescript ^5.x` (TypeScript 7 is also a native binary, which `/tmp`'s noexec would break outside `web/`).
5. **Filter details:** `!`/`!!`/`!!!` match that priority exactly (as on task lines); `#x` also matches the column, since lines show the column as a `#tag`; free words match title and short ref (so `api#12` typed as a word finds the issue); an unknown `key:value` is a plain word; malformed dates and unknown `is:` values are reported in the box and ignored, never an error state. `is:open` and `is:local` added (cheap, and local tasks next to real issues is a goal). For a TODO issue line the filter uses the issue's summary (the truth of the issue); for a task line, the line.
6. **`Alt+↑/↓` crosses headings:** at the edge of a section the line moves to the next section's start or the previous section's end; at the top or bottom of the file it stays. Sent as the stage 2 `before`/`heading` move, so only that line changes.
7. **Send to TODO:** `t` goes to the last heading used (remembered in the browser); the first time, or when that heading is gone, a heading picker opens; `Shift+T` always asks. An issue already on the TODO is not sent again (the server refuses it): the status line says under which heading it is.
8. **Theme toggle stores an explicit theme.** Default "system" follows the OS (dark when the OS gives no preference, since dark is the designed default); the toggle sets the opposite of what is shown and remembers it; the settings menu can go back to "system". A pre-paint script in `index.html` applies it before the CSS loads, so there is no flash.
9. **Remote colours:** GitLab remotes in config order take `--accent`, `--ok`, then two added tokens `--remote-3`, `--remote-4` (pink, cyan; checked for contrast on both panels), repeating; every local remote takes `--warn` (design: "local remote" shares that colour).
10. **Quick-field keys** (design 2.8 says "everything has a key" but names only some): `0`–`3` priority, `d` due, `s` estimate (size), `#` tags, `m` mark/column, `h` move a TODO line to a heading, `a`/`A` add a task / heading, `Delete` remove from the TODO, `i` task into a local issue, `Shift+T` send to TODO asking for the heading.
11. **`Alt+1..3` as well as `Ctrl+1..3`** to focus a group: Chrome and Firefox keep `Ctrl+1..8` for their own tabs and don't pass it to pages.
12. **TODO rows show the line's parts as in the file** (design 1.3: TODO lines shown as they are; pending list edits visible), marked `.pending` when the server lists that issue as edited on the list; the `#column` tag the mark already shows is hidden for density.
13. **Board order inside a column:** priority, then due date, then number. BOARD.md's hand order isn't in the API, and this order is the one used to pick what to work on.
14. **Board columns aren't virtualised** (each holds tens of rows; virtualising columns would break drag targets); List mode is, as the design says.
15. **One tab per view:** opening a view that is already open focuses it instead of adding a duplicate; tab ids are separate from views so a tab can switch Board/List in place.
16. **No optimistic updates.** Writes answer with the new state in ~0.2 s (stage 2 measured edits at 0.16 s for 300 issues); the cache is set from the response and from events. A 409 refetches and says why; nothing is retried, so an action never lands on a line that moved.
17. **Enter opens the issue tab in the focused group**, after the current tab (`Ctrl+\` moves it aside). In stage 3 the tab shows the Preview content full width; stage 4 replaces `IssueTab.tsx` with the editor. `n` and `Ctrl+Z` resolve to commands whose handlers say "not built yet" until stage 4 registers them.
18. **Dock tabs Log, Sync, Conflicts, Labels are shown as placeholders** (the Conflicts tab already shows its count from the summaries) so the dock's shape doesn't change in stage 4. Pull and Sync in the top bar already start a sync (design 2.4 puts them there); progress shows in the status line until the Sync tab exists.
19. **List edits waiting** show in the top bar with an Apply button (design 1.3: "the app shows that edits are waiting"); TODO rows carry the pending mark.
20. **Fonts:** `@fontsource` latin and latin-ext subsets only, weights 400/500/600 for Plex Sans Condensed and 400 for Plex Mono (the editor arrives in stage 4; bundled now so the font set is settled).
21. **Browser test fixture** is built with the real CLI (`iss init`, `iss new`, `iss board`) on two local remotes, so it needs no GitLab and no network; the browser is the cached headless shell of `@playwright/test@1.65.2`, pinned exactly because each Playwright release expects its own browser build.
22. **`@tanstack/solid-table@^8.21`**, not 9: v9 changed the API (features, store) and stage 3 needs only sorting; v8 is the documented, stable Solid adapter.
23. **Dev server:** Vite proxies `/api` to `127.0.0.1:8765`; the server is started with `--allow-origin http://localhost:5173` (stage 2 Decision 14), so the Host and Origin guard stays on in development too.

## Coverage

| design bullet (stage 3 part) | task |
|---|---|
| 2.1 README install steps gain `npm run build` | 1 |
| 2.1 built frontend inside the package, not committed | 1 (`outDir`, gitignored) |
| 2.3 `web/`: Vite, SolidJS, TypeScript | 1 |
| 2.3 TanStack Query fed by the event stream | 7 |
| 2.3 TanStack Table and Virtual for lists | 14 |
| 2.3 TanStack Router for URLs | 9 (Decision 3) |
| 2.3 Kobalte for menus, dialogs, comboboxes, tabs | 10, 11 (menus, popovers); tab strip custom for drag (9) |
| 2.3 plain CSS with tokens as custom properties | 3 |
| 2.3 Plex Sans Condensed UI, Plex Mono, bundled | 3, 16 (fonts check, no external request) |
| 2.3 dark default, full light palette, follows OS, remembered toggle | 3, 9, 16 |
| 2.3 density 20 / 22 / 26, default 22 | 3, 10, 16 |
| 2.4 top bar: workspace switch (default scope of new project views) | 10 |
| 2.4 top bar: go-to (address, short ref, GitLab URL) | 10 (`/api/resolve`, candidates) |
| 2.4 top bar: filter for the focused view | 9, 16 |
| 2.4 top bar: per-remote state; edits to push; Pull; Sync; theme | 10, 9 |
| 2.4 main area: tab groups side by side, at most three, draggable borders | 6, 9 |
| 2.4 tabs move between groups or split off; no floating panels | 6, 9 |
| 2.4 bottom dock: one strip, resizable, hideable | 9 |
| 2.4 arrangement remembered; first start TODO / first board / Preview | 6, 9, 16 |
| 2.4 every view has a URL | 6, 9 |
| 2.5 TODO: headings, issue lines, task lines in file order | 5, 12, 16 |
| 2.5 TODO row: mark, short ref by remote, title, tags, new-comment flag, priority, due, estimate | 12 |
| 2.5 TODO edit in place: mark, priority, due, estimate, tags, title; cross out | 11, 12, 16 |
| 2.5 TODO reorder by drag or `Alt+↑/↓`; move to a heading; add / rename / remove heading; add task | 5, 12, 16 |
| 2.5 TODO remove a line (issue untouched) | 12 |
| 2.5 TODO plain task into a local issue | 11, 12, 15 |
| 2.5 Project view: scopes workspace / project / repo / all; several open | 6, 9, 10 |
| 2.5 Board mode: columns, drag or `m`, on-TODO dot; mixed columns → List only | 6, 13, 16 |
| 2.5 List mode: virtualised, sortable columns, checkboxes | 14 |
| 2.5 open + recently closed; toggle for all closed | 9 (`ProjectView`) |
| 2.5 Send to TODO: `t` or drag onto a TODO heading; chosen or last heading | 11, 12, 13, 16 |
| 2.5 Dock: Preview (header, quick fields, start of description, latest comment; Enter opens tab) | 15 |
| 2.6 filter narrows the focused view as you type, in the browser | 4, 9, 12, 16 |
| 2.6 syntax: words, `#tag`, `!`…, `col:`, `remote:`, `repo:`, `due<`, `due:none`, `is:closed/conflict/unpushed/todo`, `-` | 4 |
| 2.8 `j`/`k`, `x`, `Enter`, `t`, `m`, `e`, `c`, `/`, `g`, `Ctrl+\`, `Ctrl+1..3`, `Ctrl+J`; off in text fields; status line hints | 8, 9, 12–14, 16 |
| 2.9 tokens (both palettes), row 22, type 12/11/14, controls 20 px r3, 1 px lines, 4 px borders, 11 px marks, refs by remote | 3, 6 (`remoteColorVar`), 12, 13 |
| Testing: unit tests for filter parser, TODO operations, layout state | 4, 5 (+ 7, 11), 6 |
| Testing: browser test of the main loop (stage 3 part: open, send to TODO, edit, reorder, filter, theme) | 16 |
| Constraint: works offline (no CDN fonts or scripts) | 3, 16 |

**Deferred to stage 4** (hooks in place): issue editor (`IssueTab.tsx` route, Enter, go-to already open it); description editing, comments, revert, delete, reload-on-change in the editor; bulk edit actions (selection and the "n selected" bar exist in List mode and the TODO); Dock: Log and undo (`Ctrl+Z` resolves to `undo`), Dock: Sync (Pull/Sync buttons and status-line progress exist), Dock: Conflicts (count shown), Dock: Labels; new-issue dialog (`n` resolves to `new`); search view (server full-text search over descriptions and comments); config files view; the browser test's bulk-edit and undo steps.

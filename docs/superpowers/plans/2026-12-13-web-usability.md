# Web app usability: mouse paths and tag colours Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Every keyboard action in the web app gets a mouse path that shows its key (row menu, double-click and ref link, top-bar buttons, TODO header buttons, tooltips, a `?` keys overlay), all generated from one action table; tags are shown as coloured pills, GitLab's label colour when known, else a stable colour from the name.

**Architecture:** A pure action table (`web/src/lib/actions.ts`) becomes the source of the key maps in `lib/keys.ts`, the status-line hints, the row menu's items and shortcut column, tooltips and the overlay. Menu items don't carry behaviour of their own: they run the same commands through the tab's registered handlers (`runCommandIn`), with an optional argument for submenu picks, so a menu item, its key and the bulk bar can't disagree. One menu host (`ui/RowMenu.tsx`, a controlled Kobalte `DropdownMenu` anchored at a point) serves TODO, Board and List; each view registers what its rows are. Tag colours: the sync keeps each label's `color`/`text_color` in `SyncState.label_colors`; `config_view` sends them per repo in `RepoView.label_colors`; a pure resolver (`lib/tagColor.ts`) picks repo colour → majority across repos (no-repo contexts) → hashed palette, and computes pill colours with ≥ 4.5:1 contrast for each theme.

**Tech Stack:** As on branch `web-app` (`web/package.json`): `solid-js@^1.9`, `@kobalte/core@^0.13` (dropdown-menu with `open`/`onOpenChange`/`getAnchorRect`, sub menus), `@tanstack/solid-query@^5.90`, Vitest 5, Playwright 1.65.2. Python: pydantic models in `src/iss/state.py` and `src/iss/server/models.py`, FastAPI, pytest with the fake GitLab. **No new dependency.**

**Spec:** `docs/superpowers/specs/2026-12-13-web-usability-design.md` (approved), including "Calls made after the builder check" 1–6, which are decided. Background: `docs/superpowers/specs/2026-12-10-web-app-design.md` Part 2 (2.4 panel model, 2.7 bulk, 2.8 keys, 2.9 tokens) and `docs/superpowers/plans/2026-12-10-web-app-decisions.md` (Stage 3, Stage 4, After stage 4).

## Global Constraints

- Branch `web-app`; don't switch branches. Existing tests stay green; every existing test that changes is listed in its task with the reason (and again in the decisions section, Task 15).
- **No new dependency** (Kobalte already provides menus). No change to `package.json`.
- **No existing key changes**, and the keyboard flow is untouched: a menu closes on Escape and gives the keys back (the next `j` moves the cursor); keys work with a menu closed; single-letter keys stay off in text fields.
- **Density:** no permanent per-row button strips, no taller rows, no wider fixed columns. The "⋯" button sits inside the row's existing width (absolutely positioned at its end), visible only on the cursor row and the hovered row. Tag pills fit the row height (`var(--row)` at 20, 22 and 26 px) and add only their padding to the text width.
- **One source of truth:** menu items, keys, hints, the bulk bar's key hints, tooltips and the overlay read labels and keys from `ACTIONS` (`web/src/lib/actions.ts`). No key string (`"(m)"`, `"Ctrl+Z"`) is typed into a component.
- **Contrast:** tag text ≥ 4.5:1 (WCAG AA) against its own pill background, in dark and in light.
- **Python change limited** to keeping label colours at sync and exposing them; old `state.json` files load; CLI output unchanged.
- Offline: the e2e network guard in `web/e2e/helpers.ts` (`test`) applies to every new spec; GitLab colours in browser tests come from `page.route` mocks of `/api/config` (the fixture is local-only).
- e2e: each UI task writes its own `web/e2e/usability-<name>.spec.ts` (runs after `stage4-*` alphabetically), touches only the issues and TODO lines assigned below, restores TODO.md it wrote (`writeTodo`), and runs on its own port: `npm run build && E2E_PORT=<port> npx playwright test e2e/<spec>`. The build output is shared by the checkout: parallel tasks run `npm run build` and their e2e one at a time (or each in its own worktree).
- Checks for every **web** task, in `web/`: `npm run typecheck`, `npm test`, `npm run build`, and its own e2e spec. Checks for the **Python** task, at the repo root: `uv run pytest -q` (warnings are errors), `uv run ruff check`, `uv run ruff format --check`, `uv run ty check`.
- Commit only the task's files (`git add <files>`), run pre-commit on staged files only, message as given, ending with the session's attribution line.

## Review Focus

1. **A menu action landing on the wrong row:** right-click a row while another row is the cursor (or has a field open): the action must apply to the right-clicked row, and the old row's open field must end as it would on a click elsewhere, never write into the new row. → Task 5 `openRowMenu moves the cursor to the row before anything runs`; Task 10 e2e `the menu acts on the right-clicked row, not the old cursor`.
2. **"…" items and focus:** Due…/Estimate…/Tags…/Edit title open the inline field on that row and the field keeps the focus (the menu's focus restore must not take it back); Escape on the menu leaves the keys working. → Task 10 e2e `Due… opens the field focused; typing goes into it`, `Escape closes the menu and j still moves`.
3. **Double-click on the cursor row's title** (Call 1): the edit the second click starts is cancelled and nothing is written; the issue opens. → Tasks 10, 11, 12 e2e `double-click opens the issue and writes nothing` (TODO.md and the issue file byte-identical).
4. **Odd GitLab colours:** 3-digit hex, upper case, a name like `red`, empty, very light (`#ffffff`, `#ffff00`) or very dark (`#000000`), missing `text_color`: a pill must still render with ≥ 4.5:1 in both themes (unparseable → the hashed colour). → Task 3 `odd label colours still give readable pills`, `unparseable colour falls back to the hue`.
5. **Ctrl+click on the ref vs on the row:** Ctrl+click (or middle-click) on the ref opens the issue beside; Ctrl+click elsewhere on the row still toggles selection as today. → Task 11 e2e `ctrl+click on the ref opens beside; ctrl+click on the title still selects`.

---

## File structure

| file | responsibility | task |
|---|---|---|
| `src/iss/state.py`, `src/iss/labels.py`, `src/iss/sync.py` | keep label colours at sync | 1 |
| `src/iss/server/models.py`, `src/iss/server/views.py` | `RepoView.label_colors` | 1 |
| `tests/fake_gitlab.py`, `tests/test_state.py`, `tests/test_label_colors.py` (new), `tests/server/test_server_views.py`, `tests/server/test_server_app.py` | tests | 1 |
| `web/src/api/{openapi.json,schema.d.ts,types.ts}` | regenerated API types, `LabelColorView` alias | 1 |
| `web/src/lib/actions.ts` (new), `web/src/lib/keys.ts`, `web/src/state/commands.ts` | action table; key maps and hints from it; handlers with an argument, `runCommandIn` | 2 |
| `web/src/lib/tagColor.ts` (new), `web/src/styles/tokens.css` | colour resolution, contrast, pill colours, palette tokens | 3 |
| `web/src/lib/rowMenu.ts` (new), `web/src/lib/layout.ts` (`openAside`) | row menu items, menu target, open beside | 4 |
| `web/src/state/rowMenu.ts`, `web/src/ui/RowMenu.tsx`, `web/src/ui/RowMore.tsx`, `web/src/ui/RefLink.tsx`, `web/src/ui/rowMenu.css` (all new), `web/src/App.tsx`, `web/e2e/helpers.ts` + four existing specs | menu host, "⋯" button, ref link; e2e `cursorOn` | 5 |
| `web/src/lib/bulk.ts`, `web/src/ui/BulkBar.tsx` | bulk commands with arguments, menu-only bulk commands, tooltips from the table | 6 |
| `web/src/state/overlay.ts`, `web/src/state/focusArea.ts`, `web/src/ui/KeysOverlay.tsx`, `web/src/ui/overlay.css` (all new), `web/src/shell/keyboard.ts`, `web/src/App.tsx` | `?` overlay | 7 |
| `web/src/shell/TopBar.tsx`, `web/src/shell/topbar.css`, `web/src/shell/TabStrip.tsx`, `web/src/shell/Dock.tsx`, `web/src/data/undo.ts` | New / Search / Undo / ? buttons, split-aside button, dock tooltips, Undo preview | 8 |
| `web/src/views/issue/IssueTab.tsx`, `web/src/views/issue/EditorActions.tsx` | editor To TODO (t/T) | 9 |
| `web/src/views/todo/{TodoView,TodoRow}.tsx`, `todo.css`, `web/src/lib/todo.ts` | TODO menu, header buttons, open by mouse | 10 |
| `web/src/views/project/BoardMode.tsx`, `board.css`, `web/src/ui/IssueRow.tsx` | Board menu, X/Esc, bulk bar, open by mouse | 11 |
| `web/src/views/project/ListMode.tsx`, `list.css` | List menu, open by mouse | 12 |
| `web/src/ui/TagPill.tsx`, `web/src/ui/tagPill.css`, `web/src/state/tagColors.ts` (new), `ui/quick/{TagsCell,InlineEdit,Picker,TagInput}.tsx`, `TodoRow.tsx`, `IssueRow.tsx`, `ListMode.tsx`, `dock/Preview.tsx`, `views/issue/EditorFields.tsx`, `ui/BulkBar.tsx`, `styles/base.css` | pills everywhere tags show | 13 |
| `web/e2e/usability-screens.spec.ts` | screenshots | 14 |
| `docs/superpowers/plans/2026-12-10-web-app-decisions.md` | `## Usability: mouse paths and tag colours` | 15 |

## Parallel work

| wave | tasks (disjoint files) | after |
|---|---|---|
| 0 | 1 (Python + API types), 2 (action table), 3 (tag colour lib) | — |
| 1 | 4, 6, 7, 9 | 2 |
| 2 | 5, 8 | 5 after 4 and 7 (it edits `App.tsx` after Task 7 did); 8 after 7 (imports `state/overlay.ts`) |
| 3 | 10, 11, 12 | 5, 6 |
| 4 | 13 | 1, 3, 10, 11, 12 |
| 5 | 14 | all before |
| 6 | 15 | 14 |

Task 7 and Task 5 both edit `App.tsx`; they are in different waves. Task 6 and Task 13 both edit `BulkBar.tsx`; Tasks 10–12 and 13 both edit the row components: different waves.

**E2E assignments** (fixture `web/e2e/serve-fixture.mjs`, unchanged; addresses `me:api#N`, `side:web#N`, `me:mgmt#N`; repo keys `work/example/api`, `work/example/web`, `home/misc/mgmt`; free of writes by earlier specs: web#4, web#9–#12, mgmt#2, mgmt#3, mgmt#5). Specs may read any issue.

| spec | task | port | may change |
|---|---|---|---|
| existing four (migrated) | 5 | 8901 | as before |
| `usability-overlay.spec.ts` | 7 | 8903 | nothing |
| `usability-topbar.spec.ts` | 8 | 8902 | web#9 (one priority edit, undone) |
| `usability-editor.spec.ts` | 9 | 8904 | TODO.md (own `## Usability editor` heading, restored), web#10 sent there |
| `usability-todo.spec.ts` | 10 | 8905 | TODO.md (written and restored), mgmt#2 line on it |
| `usability-board.spec.ts` | 11 | 8906 | web#11, web#12 |
| `usability-list.spec.ts` | 12 | 8907 | web#4, mgmt#3, mgmt#5 |
| `usability-tags.spec.ts` | 13 | 8908 | nothing (config mocked) |
| `usability-screens.spec.ts` | 14 | full run | nothing |

---

### Task 1: Label colours kept at sync and sent per repo (Python, wave 0)

**Files:**
- Modify: `src/iss/state.py` (new `LabelColor`, `SyncState.label_colors`), `src/iss/labels.py` (`LabelGate.colors`), `src/iss/sync.py:136-137`, `src/iss/server/models.py` (`LabelColorView`, `RepoView.label_colors`), `src/iss/server/views.py:180-190` (`config_view`), `tests/fake_gitlab.py` (`add_label`, label listing)
- Modify (generated): `web/src/api/openapi.json`, `web/src/api/schema.d.ts` (`npm run gen:api` in `web/`); `web/src/api/types.ts` (alias `LabelColorView`)
- Test: `tests/test_state.py`, `tests/test_label_colors.py` (new), `tests/server/test_server_views.py`, `tests/server/test_server_app.py`

**Interfaces:**
- Produces:
  - `iss.state.LabelColor(StateModel)`: `color: str`, `text_color: str | None = None`.
  - `SyncState.label_colors: dict[str, dict[str, LabelColor]] = Field(default_factory=dict, description="Repo key -> label name -> its colours at the last sync.")`.
  - `LabelGate.colors: dict[str, LabelColor]` — filled from the same `gl.labels(repo.path)` listing as `known`, for each label that has a `color`; empty when labels couldn't be read. Labels the gate creates during the run get no colour until the next sync.
  - `sync.py`: next to `root.state.labels[repo.key] = sorted(gate.known)`, under the same condition (`gate.known is not None and not dry`): `root.state.label_colors[repo.key] = gate.colors`.
  - `iss.server.models.LabelColorView(BaseModel)`: `color: str`, `text_color: str | None`. `RepoView.label_colors: dict[str, LabelColorView] | None` (label name → colours; `None` if never synced, always `None` for local repos).
  - `config_view`: `label_colors` from `root.state.label_colors.get(r.key)` (converted), `None` for `r.local`. The index's config dump already includes it, so a change of colours alone raises a `config` event.
  - `tests/fake_gitlab.py`: `add_label(kind, path, name, color=None, text_color=None)`; the label listing returns `"color"` and `"text_color"` for labels added with a colour (project label's colour wins over a group's, like `known()`), and neither key otherwise. Existing callers unchanged.
  - `web/src/api/types.ts`: `export type LabelColorView = components["schemas"]["LabelColorView"];` (same style as the other aliases).

- [ ] **Step 1: Failing tests.**
  - `tests/test_state.py`: `test_state_label_colors_roundtrip` (set `st.label_colors["work/example/api"] = {"backend": LabelColor(color="#d9534f", text_color="#FFFFFF")}`, save, load → equal); `test_state_without_label_colors_loads` (`LEGACY` file → `st.label_colors == {}`).
  - `tests/test_state.py::test_state_legacy_roundtrip` — **existing test changed:** `expected["label_colors"] = {}` added beside `expected["groups"] = {}`. Reason: a saved state now carries the new key (the same change `groups` made earlier); loading is unchanged.
  - `tests/test_label_colors.py` (the `env` fixture and the `run` helper as `tests/test_iss.py` uses them):
    - `test_pull_keeps_label_colours`: `a.add_label("groups", "group", "backend", color="#d9534f", text_color="#FFFFFF")`, `a.add_label("projects", "group/api", "plain")`; `run("pull", "-r", "a")`; `state.json` → `label_colors["work/example/api"] == {"backend": {"color": "#d9534f", "text_color": "#FFFFFF"}}` and `"plain"` absent; `labels["work/example/api"]` still lists both names.
    - `test_dry_run_keeps_no_colours`: `run("sync", "--dry-run", "-r", "a")` → `label_colors` stays `{}`.
    - `test_unreadable_labels_keep_old_colours`: after a pull with colours, `a.labels_forbidden = True`, pull again → the colours are still there.
    - `test_label_colours_dont_change_cli_output`: two identical setups differing only in colours → `pull` output identical (capsys).
  - `tests/server/test_server_views.py`: `test_config_view_label_colors` (write `label_colors` for `work/example/api` into the seeded `state.json` → `api.label_colors["backend"].color == "#d9534f"`; local `home/misc/mgmt`-style repo → `None`; repo never synced → `None`).
  - `tests/server/test_server_app.py`: `test_label_colour_change_is_a_config_change` (change only `label_colors` in `state.json` → `srv.ctx.rescan().config` is true; `GET /api/config` shows the colour on the api repo).
- [ ] **Step 2:** `uv run pytest -q tests/test_state.py tests/test_label_colors.py tests/server/test_server_views.py tests/server/test_server_app.py` → FAIL (no `label_colors`).
- [ ] **Step 3:** Implement as in Interfaces. Run `uv run --offline pydantic-outline iss.state:SyncState --depth 2` and `... iss.server.models:RepoView` to confirm the fields.
- [ ] **Step 4:** `uv run pytest -q`, `uv run ruff check`, `uv run ruff format --check`, `uv run ty check` → all pass, no warnings.
- [ ] **Step 5:** In `web/`: `npm run gen:api`; add the alias; `npm run typecheck && npm test && npm run build` → pass (the field is new and optional to the frontend so far).
- [ ] **Step 6:** Commit `sync: keep label colours in state; config view sends them per repo`.

---

### Task 2: One action table (wave 0)

**Files:**
- Create: `web/src/lib/actions.ts`, `web/src/lib/actions.test.ts`, `web/src/state/commands.test.ts`
- Modify: `web/src/lib/keys.ts` (maps and hints from the table; `Command`, `HintView` re-exported), `web/src/state/commands.ts`
- Test: `web/src/lib/keys.test.ts` (new cases only; no existing case changes)

**Interfaces:**
- Produces (`actions.ts`):
  - `Command` = today's union (moved here from `keys.ts`, which re-exports it) plus `"rowMenu" | "keysHelp" | "delete" | "removeFromTodo" | "removeTag"`. The last three have no key: the bulk bar and the row menu use them.
  - `HintView = "todo" | "board" | "list" | "issue" | "config" | "none"` (moved, re-exported).
  - `KeyGroup = "move" | "select" | "edit" | "todo" | "global" | "dock"` (the overlay's groups, spec "Keys overlay").
  - `interface Binding { key: string; mod?: "ctrl" | "alt" | "shift" }` — `shift` only for named keys (`F10`).
  - `interface ActionDef { id: string; commands: readonly Command[]; bind: Partial<Record<Command, readonly Binding[]>>; keys: string; label: string; hint: string; hintIn?: Partial<Record<HintView, string>>; group: KeyGroup; views: readonly HintView[] | "all"; inHints?: boolean; inOverlay?: boolean }` — `keys` is the text shown everywhere (`"0–3"`, `"t/T"`, `"Ctrl+\\"`, `""` for none); `hint` the status-line word, `hintIn` per-view overrides (`m` → `mark` on TODO, `column` elsewhere; `c` → `cross out` on TODO); `label` the menu/overlay/tooltip wording.
  - `ACTIONS: readonly ActionDef[]`, in status-line order (TODO's first hint stays `j/k move`). Hint-only rows with `commands: []`: `←/→ column` (board, `inHints: false`, overlay only — they stay handled in `BoardMode.tsx`), `P L S C B dock tab` (one hint; each dock tab also has its own `inHints: false` row with key `P`, `L`, … for tooltips). `Ctrl+1..3 group` binds `focus1..3` to both `Ctrl+n` and `Alt+n` (shown as `Ctrl+1..3`). New rows: `? keys` (`keysHelp`, bound `?`, global), `Shift+F10 menu` (`rowMenu`, bound `ContextMenu` and `F10`+shift, views todo/board/list), and `X all` / `Esc clear` now also on `board` (spec: Board handles X and Esc).
  - `bindings(): { plain: Record<string, Command>; ctrl: Record<string, Command>; alt: Record<string, Command>; shiftNamed: Record<string, Command> }`.
  - Ids: an action with one command is named after it (`close`, `new`, `undo`, `splitAside`, `toggleDock`, `dockLog`, `keysHelp`, `rowMenu`, `delete`, …); multi-command actions: `nav` (j/k), `reorder` (Alt+↑↓), `toTodo` (t/T), `priority` (0–3), `add` (a/A), `focusGroup` (Ctrl+1..3), `dockTabs` (hint only). Optional `cmdKeys?: Partial<Record<Command, string>>` gives one command's own key inside a multi-command action (`add`: `addTask` → `a`, `addHeading` → `A`; `toTodo`: `todo` → `t`, `todoPick` → `T`).
  - `keysOf(idOrCommand: string): string` — an action id gives its `keys`; a command name gives `cmdKeys[cmd]` of its action, else that action's `keys`; throws on an unknown name. `tip(label: string, id: string): string` → `` `${label} (${keysOf(id)})` ``, or `label` when the action has no key.
  - `hintsFor(v: HintView): [key: string, label: string][]`.
  - `overlayGroups(scope: HintView | "dock"): { group: KeyGroup; title: string; items: { keys: string; label: string }[] }[]` — groups in the order move, select, edit, TODO, global, dock; empty groups left out; `"dock"` scope = groups `dock` and `global` only.
- `keys.ts`: `PLAIN`, `CTRL`, `ALT` come from `bindings()`; `resolveKey` keeps its logic and adds one branch: a named key with Shift (and no Ctrl/Alt) resolves through `shiftNamed` (so `Shift+F10` → `rowMenu`; other Shift+named keys stay `null`). `hints(v)` returns `hintsFor(v)` (copies).
- `commands.ts`: `type Handler = (arg?: string) => void`; `registerCommands(tabId, handlers: Partial<Record<Command, Handler>>)`; `runCommand(cmd: Command, arg?: string): boolean` (unchanged otherwise); new `runCommandIn(tabId: string, cmd: Command, arg?: string): boolean` — that tab's handlers (latest registration first), then the globals, then `NOT_BUILT`.

- [ ] **Step 1: Failing tests.**
  - `actions.test.ts`: `bindings equal the key map before the table` (the expected `plain`/`ctrl`/`alt` objects are the literal `PLAIN`/`CTRL`/`ALT` maps of `keys.ts` at `2c3646d`, plus `?: "keysHelp"` and `ContextMenu: "rowMenu"`; `shiftNamed` is `{ F10: "rowMenu" }`); `no key is bound twice`; `every bound command belongs to exactly one action`; `keysOf and tip` (`tip("Close", "close") === "Close (c)"`, `tip("Delete", "delete") === "Delete"`, `keysOf("addTask") === "a"`, `keysOf("toTodo") === "t/T"`, `keysOf("prio2") === "0–3"`, unknown name throws); `board hints have X and Esc` (`hintsFor("board")` contains `["X", "all"]` and `["Esc", "clear"]`); `todo says mark and cross out, board says column and close`; `overlay for the board lists ←/→ and X`; `overlay for the dock lists only dock and global` (no `j/k`; has `Ctrl+J`, `P`); `every view's overlay has ?`.
  - `keys.test.ts` (added cases): `Shift+F10 and ContextMenu open the row menu` (`k("F10", {shift: true})` → `rowMenu`; `k("ContextMenu")` → `rowMenu`; `k("F10")` → null; in text: both null); `? opens the keys overlay` (`k("?", {shift: true})` → `keysHelp`, null in text).
  - `commands.test.ts`: `runCommandIn uses that tab even when another is focused`; `the argument reaches the handler`; `latest registration wins`; `falls back to the global handler`.
- [ ] **Step 2:** `npm test` → FAIL.
- [ ] **Step 3:** Implement. `StatusLine.tsx` keeps calling `hints()`, unchanged.
- [ ] **Step 4:** Checks pass (`npm run typecheck && npm test && npm run build`; all existing `keys.test.ts` cases pass unchanged). No e2e of its own (no UI change beyond board/global hints); run `shell.spec.ts` once on port 8909 to see the status line still renders.
- [ ] **Step 5:** Commit `web: one action table for keys, hints, menus and the overlay`.

---

### Task 3: Tag colour resolution and pill colours (wave 0)

**Files:**
- Create: `web/src/lib/tagColor.ts`, `web/src/lib/tagColor.test.ts`
- Modify: `web/src/styles/tokens.css` (`--tag-0-bg` … `--tag-11-fg`, dark and light)

**Interfaces:**
- Produces:
  - `interface LabelColor { color: string; text_color?: string | null }`; `interface RepoColors { key: string; local: boolean; label_colors?: Record<string, LabelColor> | null }` (structural, so `RepoView` fits without this task waiting for Task 1).
  - `type TagColor = { kind: "label"; color: string } | { kind: "hue"; hue: number }` (`color` normalised `#rrggbb` lower case).
  - `TAG_HUES = 12`; `TAG_BASE: readonly string[]` (12 base colours, spread around the wheel, in the existing tokens' style).
  - `tagHue(tag: string): number` — FNV-1a 32-bit over the tag's UTF-16 code units, `% TAG_HUES`.
  - `parseHex(c: string): [r: number, g: number, b: number] | null` — `#rgb` / `#rrggbb`, any case; anything else null.
  - `contrast(a: string, b: string): number` — WCAG 2.1 ratio of two hex colours.
  - `buildTagColors(repos: RepoColors[]): TagColorIndex` (`repos` in config order) and `resolveTagColor(ix: TagColorIndex, tag: string, repo: string | null): TagColor`:
    - a tag matches a label when `label.replaceAll(" ", "_") === tag` (iss's `tagify`), case-sensitive;
    - `repo` given and the repo is local → hue; repo given, not local, has a parseable colour for that label → that colour; else hue (the issue's own repo decides, Call 4);
    - `repo` null (no-repo contexts) → among non-local repos, the colour most of them give that label; ties → the colour of the earliest repo in config order (Call 4); none → hue.
  - `PANEL = { dark: "#1e232c", light: "#ffffff" }` (tokens' `--panel`); `pillColors(color: string, theme: "dark" | "light"): { bg: string; fg: string }` — `bg` = `color` mixed into `PANEL[theme]` (weight 0.28 dark, 0.16 light; opaque hex, so the pill keeps its contrast on selected and hovered rows); `fg` starts at `color` and is mixed in 10 % steps toward `#ffffff` (dark) / `#000000` (light) until `contrast(fg, bg) >= 4.5`. GitLab's `text_color` is not used: it is made for the full-strength colour, the pill is tinted (decision 10).
  - `tokens.css`: for `n` in 0–11, `--tag-n-bg` / `--tag-n-fg` in the dark block and the light block, equal to `pillColors(TAG_BASE[n], theme)`.
- [ ] **Step 1: Failing tests** (`tagColor.test.ts`):
  - `the hue is stable and in range` (same tag → same hue across calls; `tagHue("backend") === <value computed once and pinned>`; 200 random tags all in 0–11).
  - `the issue's repo colour wins`; `a tag maps to a spaced label` (`front_end` ↔ `"front end"`); `local repos always use the hue` (even with `label_colors` present); `repo without that label gives the hue, not another repo's colour`.
  - `no repo: the majority colour` (three repos: `#ff0000`, `#ff0000`, `#00ff00` → `#ff0000`); `no repo: a tie goes to config order` (`#00ff00` first, `#ff0000` second → `#00ff00`); `no repo, no label anywhere: the hue`; `local repos don't vote`.
  - `unparseable colour falls back to the hue` (`"red"`, `""`, `"#12"`) — Review Focus 4.
  - `odd label colours still give readable pills`: for `#fff`, `#FFFFFF`, `#ffff00`, `#000000`, `#6699cc`, `#d9534f`, `#5cb85c`, `#8e44ad`, `#ad8d43` and 64 evenly spaced hues, `contrast(fg, bg) >= 4.5` for both themes — Review Focus 4.
  - `palette tokens match the computed pill colours and pass contrast`: read `../styles/tokens.css` with `node:fs` (URL relative to the test), parse both theme blocks, expect each `--tag-n-bg/fg` to equal `pillColors(TAG_BASE[n], theme)` and `contrast >= 4.5`.
- [ ] **Step 2:** `npm test` → FAIL.
- [ ] **Step 3:** Implement; write the 48 token values from `pillColors` (a throwaway node one-liner is fine; don't commit it).
- [ ] **Step 4:** Checks pass.
- [ ] **Step 5:** Commit `web: tag colour resolution, pill colours with AA contrast, palette tokens`.

---

### Task 4: Row menu model, open beside (wave 1)

**Files:**
- Create: `web/src/lib/rowMenu.ts`, `web/src/lib/rowMenu.test.ts`
- Modify: `web/src/lib/layout.ts` (`openAside`), `web/src/lib/layout.test.ts` (new cases only)

**Interfaces:**
- Consumes: `ACTIONS`, `keysOf`, `Command` (Task 2).
- Produces:
  - `type RowView = "todo" | "board" | "list"`.
  - `interface RowFacts { view: RowView; kind: "issue" | "task" | "heading"; address: string | null; closed: boolean; deletable: boolean }` — `closed`: issue closed or task crossed out; `deletable`: `summary.local || summary.new_issue`.
  - `interface MenuChoice { label: string; arg: string; hint?: string }`; `interface MenuContext { choices: MenuChoice[]; headings: string[]; tags: string[]; hasLocalRepo: boolean }` — `choices`: the row's columns (board, list) or marks (TODO) in row mode, the selection's columns (`columnChoicesFor`) in selection mode; `tags`: the selection's tags (selection mode).
  - `type MenuTarget = { mode: "row"; clear: boolean } | { mode: "selection"; count: number }`; `menuTarget(selection: ReadonlySet<string>, rowId: string): MenuTarget` — `selection` when the row is in a non-empty selection; else `row`, `clear` = the selection was non-empty (Call 2).
  - `interface MenuItem { id: string; label: string; keys: string; command?: Command; arg?: string; sub?: { label: string; command: Command; arg?: string; hint?: string }[]; local?: "openBeside"; danger?: boolean; sepBefore?: boolean }`.
  - `rowMenuItems(f: RowFacts, t: MenuTarget, ctx: MenuContext): MenuItem[]` — labels and keys from `ACTIONS`; groups in order open, TODO, fields, state, danger (separator between groups):
    - **row mode:** Open (`open`, Enter) and Open beside (`local: "openBeside"`, `Ctrl+\`) on rows with an address; To TODO… (`todoPick`, `t/T`) on board and list; Move to column ▸ (`move`, sub = `choices` with `arg`; labelled "Mark ▸" on TODO, item and issue rows); Priority ▸ (sub `prio0..3`: none, !, !!, !!!; keys `0–3`); Due… (`due`), Estimate… (`estimate`), Tags… (`tags`) on issue and task rows; Edit title (`editTitle`; "Rename heading" on heading rows); Close / Reopen (`close`; label "Close" or "Reopen" from `closed`, "Cross out"/"Restore" on tasks); Select (`select`) on issue and task rows; on TODO only: Remove from TODO (`remove`, Delete; "Remove heading" on headings), Move to heading ▸ (`toHeading`, sub = `headings` as `arg`, when `headings` is non-empty), Into a local issue… (`toIssue`, task rows, when `hasLocalRepo`); Delete… (`delete`, no key, `danger`) when `deletable`.
    - **selection mode** (Call 2): Move to column ▸ (sub = `choices`), Priority ▸, Due…, Estimate…, Tags…, Remove tag ▸ (`removeTag`, sub = `tags`), Close / Reopen (`close`, label "Close / Reopen"), To TODO… (board, list), Move to heading ▸ (TODO; shown **without** a key, since `h` acts on the cursor line only — decision 5), Remove from TODO (TODO: `remove`, Delete; board and list: `removeFromTodo`, no key), Delete… (`delete`). Never Open, Open beside, Edit title, Into a local issue, Select.
  - `layout.ts`: `openAside(l: Layout, view: View): Layout` — if the view's tab is open in a group other than the focused one, activate and focus it there; else `openView` in the focused group, then `splitAside` that tab.
- [ ] **Step 1: Failing tests** (`rowMenu.test.ts`, `layout.test.ts`):
  - `menuTarget`: `row outside a selection clears it`, `row inside keeps it with its count`, `no selection: row, nothing to clear`.
  - `rowMenuItems`: `board issue row has the spec's items with keys` (ids and keys in order: open Enter, openBeside `Ctrl+\`, todoPick `t/T`, move `m`, priority `0–3`, due `d`, estimate `s`, tags `#`, editTitle `e`, close `c` labelled "Close", select `x`, delete `""`); `closed issue says Reopen`; `TODO task row: Mark, Cross out, Remove from TODO (Delete), Move to heading, Into a local issue, no Open`; `TODO heading row: Rename heading and Remove heading only`; `Into a local issue needs a local repo`; `Move to heading needs a heading`; `Delete only when deletable`; `selection leaves out single-row items` (no `open`, `openBeside`, `editTitle`, `toIssue`, `select`) — Call 2; `selection on TODO: Move to heading without a key`; `selection on list: Remove from TODO is removeFromTodo`; `submenu picks carry their argument` (`move` sub item for column `doing` has `arg: "doing"`; priority sub item 2 runs `prio2`).
  - `layout.test.ts`: `openAside opens in a new group beside`; `openAside on a tab already open elsewhere just focuses it`; `openAside at three groups moves to the next group`.
- [ ] **Step 2:** `npm test` → FAIL. **Step 3:** Implement. **Step 4:** Checks pass.
- [ ] **Step 5:** Commit `web: row menu items from the action table; open beside`.

---

### Task 5: Menu host, "⋯" button, ref link; e2e cursor helper (wave 2)

**Files:**
- Create: `web/src/state/rowMenu.ts`, `web/src/state/rowMenu.test.ts`, `web/src/ui/RowMenu.tsx`, `web/src/ui/RowMore.tsx`, `web/src/ui/RefLink.tsx`, `web/src/ui/rowMenu.css`
- Modify: `web/src/App.tsx` (mount `<RowMenu />`), `web/e2e/helpers.ts` (`cursorOn`)
- Modify (existing tests): `web/e2e/shell.spec.ts` (lines 134, 147, 167, 186, 337, 344), `web/e2e/stage4-loop.spec.ts` (62, 291), `web/e2e/stage4-dock-log.spec.ts` (19), `web/e2e/stage4-new.spec.ts` (47, 54)

**Interfaces:**
- Consumes: Task 4 (`RowFacts`, `MenuContext`, `MenuTarget`, `menuTarget`, `rowMenuItems`, `openAside`), Task 2 (`runCommandIn`, `tip`).
- Produces:
  - `state/rowMenu.ts`: `interface RowMenuSource { facts(rowId: string): RowFacts | null; context(rowId: string, t: MenuTarget): MenuContext }`; `registerRowMenu(tabId: string, src: RowMenuSource): () => void`; `interface RowMenuOpen { tabId: string; rowId: string; x: number; y: number }`; `openRowMenu(o: RowMenuOpen): void` — computes `menuTarget(selected(tabId), rowId)`; in row mode clears the selection when `clear`; in both modes sets the cursor and anchor to `rowId` (as a click does), then shows; nothing happens when the tab has no source or `facts(rowId)` is null. `rowMenuState(): (RowMenuOpen & { target: MenuTarget }) | null`; `closeRowMenu(): void`.
  - `ui/RowMenu.tsx`: one host for the whole app. Kobalte `DropdownMenu` with `open={rowMenuState() !== null}`, `onOpenChange`, `getAnchorRect` = the point (0×0 rect); if Kobalte needs a trigger, a hidden 0×0 `DropdownMenu.Trigger` with `tabindex=-1`. Header `N selected` in selection mode. Each item: label, then the keys in a right-aligned `<kbd class="kmenu-key">`; `sub` as `DropdownMenu.Sub`. Choosing: close first, then on the next frame run `local: "openBeside"` → `layoutStore.update((l) => openAside(l, { kind: "issue", address }))`, else `runCommandIn(tabId, command, arg)`. `onCloseAutoFocus`: `preventDefault()` and give focus back to what had it before opening (else blur to `body`), so a field the item opened keeps its focus (Review Focus 2). If the row's facts become null while open, the menu closes.
  - `ui/RowMore.tsx`: `RowMore(props: { onOpen(x: number, y: number): void })` — `<button class="row-more" aria-label="Row actions" title={tip("Actions", "rowMenu")}>⋯</button>`; click: `stopPropagation`, open at the button's bottom-left. `rowMenu.css`: `.row-more` absolutely positioned at the row's right end, row height, panel-coloured background; hidden unless `.row.cursor` or `.row:hover`; rows that host it get `position: relative` (List rows keep their transform).
  - `ui/RefLink.tsx`: `RefLink(props: { address: string; text: string; color?: string; dim?: boolean; title?: string })` — `<a class="ref" href={"/issue?address=" + encodeURIComponent(address)}>`; click: `preventDefault` + `stopPropagation`; Ctrl/Meta → `openAside`, else `openView` (as Enter); middle button (`auxclick` button 1) → `openAside`; `mousedown` button 1 `preventDefault` (no autoscroll). `a.ref` has no underline unless hovered.
  - `e2e/helpers.ts`: `cursorOn(row: Locator): Promise<void>` — if the row already has class `cursor`, nothing; else click its title cell (`.todo-title, .issue-title, .todo-heading-name`, first) and expect the row to get class `cursor`. A first click on a non-cursor row's title only moves the cursor (stage 3), so nothing is edited.
- [ ] **Step 1: Failing tests** (`state/rowMenu.test.ts`): `openRowMenu moves the cursor to the row before anything runs` (Review Focus 1); `outside the selection: selection cleared, row mode`; `inside: selection kept, selection mode with its count`; `no source or no facts: nothing opens`; `menu closes when its row is gone` (facts → null).
- [ ] **Step 2:** `npm test` → FAIL. **Step 3:** Implement; mount `<RowMenu />` in `App.tsx` after `<NewIssueDialog />`.
- [ ] **Step 4: Existing e2e migrated** — each `.locator(".ref").click()` listed under Files becomes `await cursorOn(<the row>)` (`shell.spec.ts` imports `cursorOn` from `./helpers`). **Reason:** the ref becomes a link that opens the issue (spec "Opening issues by mouse", Tasks 10–12); these clicks only meant "put the cursor on this row". Run them before the ref changes, so the migration is proven on today's behaviour: `npm run build && E2E_PORT=8901 npx playwright test e2e/shell.spec.ts e2e/stage4-loop.spec.ts e2e/stage4-dock-log.spec.ts e2e/stage4-new.spec.ts` → all pass (`screenshots` skipped).
- [ ] **Step 5:** Checks pass. Commit `web: row menu host, row actions button and ref link; e2e cursorOn`.

---

### Task 6: Bulk bar commands with arguments; tooltips from the table (wave 1)

**Files:**
- Modify: `web/src/lib/bulk.ts` (`bulkCommand`, `bulkCommands`), `web/src/lib/bulk.test.ts` (new cases only), `web/src/ui/BulkBar.tsx`

**Interfaces:**
- Consumes: Task 2 (`Command`, `tip`, `runCommand` handlers with an argument).
- Produces:
  - `type BulkStep = { run: BulkAction } | { open: BulkOpen } | { confirmDelete: true } | { clear: true }` (`BulkOpen` moves from `BulkBar.tsx` to `bulk.ts`, re-exported there).
  - `bulkCommands(list: boolean): Command[]` — the commands the bar takes over while the selection is non-empty: both contexts `tags due estimate prio0 prio1 prio2 prio3 close escape move delete removeFromTodo removeTag`; list adds `todo todoPick remove`; TODO adds `remove`.
  - `bulkCommand(cmd: Command, arg: string | undefined, ctx: { list: boolean; closeKind: "close" | "reopen" }): BulkStep | null`: `move` with arg → `run column`, without → `open column`; `todo`/`todoPick` (list) with arg → `run toTodo`, without → `open heading`; `remove` → list `confirmDelete`, TODO `run removeFromTodo` (today's keys); `delete` → `confirmDelete`; `removeFromTodo` → `run removeFromTodo`; `removeTag` with arg → `run removeTag`, without → null; `close` → `run {kind: closeKind}`; `prioN` → `run priority N`; `tags`/`due`/`estimate` → `open addTag/due/estimate`; `escape` → `clear`; anything else → null.
  - `BulkBar.tsx`: registers `bulkCommands(isList())` with handlers `(arg) => apply(bulkCommand(cmd, arg, …))` (same "while the selection is non-empty, registered after the view" rule). Every button/input `title` with a key comes from `tip` (e.g. `tip("Move to column", "move")`, `tip("Close", "close")`, `tip("Clear the selection", "escape")`); wording stays as today apart from where the key now comes from.
- [ ] **Step 1: Failing tests** (`bulk.test.ts`): `bulkCommands keep today's keys` (list and TODO sets as above); `move with a column runs it, without opens the picker`; `to TODO with a heading on a list sends; on the TODO it is not the bar's`; `remove keeps its meaning per context`; `delete asks first`; `removeTag needs a tag`; `close uses the computed kind`.
- [ ] **Step 2:** `npm test` → FAIL. **Step 3:** Implement. **Step 4:** Checks pass; `npm run build && E2E_PORT=8910 npx playwright test e2e/stage4-bulk.spec.ts` → still passes (the bar's behaviour is unchanged).
- [ ] **Step 5:** Commit `web: bulk bar commands take an argument; its key hints come from the action table`.

---

### Task 7: Keys overlay `?` (wave 1)

**Files:**
- Create: `web/src/state/overlay.ts`, `web/src/state/overlay.test.ts`, `web/src/state/focusArea.ts`, `web/src/ui/KeysOverlay.tsx`, `web/src/ui/overlay.css`, `web/e2e/usability-overlay.spec.ts`
- Modify: `web/src/shell/keyboard.ts`, `web/src/App.tsx`

**Interfaces:**
- Consumes: Task 2 (`overlayGroups`, `HintView`, `keysHelp`).
- Produces:
  - `state/overlay.ts`: `keysOpen(): boolean`, `toggleKeys(): void`, `closeKeys(): void`; `overlayScope(area: "groups" | "dock", tab: Tab | null): HintView | "dock"` — `"dock"` when the area is the dock; else the focused tab's view (`project` → its mode; none → `"none"`), same mapping as `StatusLine`'s `hintView` (Call 5).
  - `state/focusArea.ts`: `focusArea(): "groups" | "dock"`; `installFocusArea(): () => void` — `pointerdown` and `focusin` on `document`: inside `.dock` → `"dock"`, inside `.groups` → `"groups"`, elsewhere unchanged.
  - `ui/KeysOverlay.tsx`: a non-modal panel (`role="dialog"`, `aria-modal="false"`, `aria-label="Keys"`), fixed above the status line at the right, not taking focus; one column per group of `overlayGroups(overlayScope(focusArea(), focusedTab(...)))`, each line `<kbd>keys</kbd> label`; a `×` button; it re-renders as focus moves (follows focus while open).
  - `keyboard.ts`: global `keysHelp: toggleKeys`; in `onKeyDown`, when `keysOpen()` and the command is `escape` (not in a text field): `closeKeys()`, `preventDefault`, stop.
  - `App.tsx`: mounts `<KeysOverlay />`, calls `installFocusArea()` (cleanup on unmount).
- [ ] **Step 1: Failing tests.**
  - `overlay.test.ts`: `scope follows the focused tab's view` (todo tab → `todo`; project board → `board`; nothing → `none`); `dock area gives the dock scope`; `toggle and close`.
  - `usability-overlay.spec.ts` (port 8903, reads only): `? opens the overlay for the TODO` (TODO focused; `?` → panel `Keys` has group "TODO" with `a/A`); `it follows focus to the board` (open the work board, click a card → lines `←/→` and `X`; no `a/A`); `with focus in the dock it shows dock and global keys only` (click Dock: Log → `P L S C B`/`Ctrl+J` shown, `j/k` absent); `keys still work while it is open` (`j` moves the cursor); `Escape and ? close it`; `× closes it`.
- [ ] **Step 2:** `npm test` and the spec → FAIL. **Step 3:** Implement. **Step 4:** Checks pass; spec passes.
- [ ] **Step 5:** Commit `web: ? keys overlay for the focused view, from the action table`.

---

### Task 8: Top bar buttons, split aside, dock tooltips (wave 2)

**Files:**
- Modify: `web/src/shell/TopBar.tsx`, `web/src/shell/topbar.css`, `web/src/shell/TabStrip.tsx`, `web/src/shell/Dock.tsx`, `web/src/data/undo.ts`, `web/src/data/undo.test.ts` (new cases only)
- Create: `web/e2e/usability-topbar.spec.ts`

**Interfaces:**
- Consumes: Task 2 (`tip`, `runCommand`), Task 7 (`toggleKeys`, `keysOpen`), `entrySummary` (`lib/log.ts`), `pickUndo`, `undoneHere`.
- Produces:
  - `undo.ts`: `undoPreview(entries: LogEntryView[], skip: ReadonlySet<string>, refOf: (address: string) => string): { can: boolean; text: string }` — `none` → `{can: false, text: "Nothing of yours to undo in the last 200 operations"}`; picked entry not undoable → `{can: false, text: "Can't undo: " + undo_refusal}`; else `{can: true, text: "Undo: " + entrySummary(entry, refOf, find)}` (e.g. `Undo: bulk 3 issues: priority`). `previewUndo(refOf): Promise<{ can: boolean; text: string }>` — one `getLog({filter: "all", limit: 200})`, as Ctrl+Z (Call 6); a fetch error gives `{can: true, text: "Undo"}`.
  - `TopBar.tsx`: after the filter and before the remote states: **New** (`openNewIssue`, `tip("New issue", "new")`), **Search** (`runCommand("search")`, `tip("Search all issues", "search")`), **Undo** (click → `undoLast(qc)`; `onPointerEnter` → `previewUndo` → `title` = `text` plus ` (Ctrl+Z)` and `aria-disabled` = `!can`; `aria-disabled`, not `disabled`, so hovering keeps working; before the first hover the title is `tip("Undo your last operation", "undo")`), **?** (`toggleKeys`, `aria-pressed={keysOpen()}`, `tip("Keys", "keysHelp")`). Pull, Sync, theme (`title="Switch theme"` unchanged — used by `shell.spec.ts`) and settings stay. `.topbar` does not wrap at 1280 px: `flex-wrap: nowrap`; the go-to and filter inputs may shrink.
  - `TabStrip.tsx`: a `⇥` button after the `+` (ViewMenu) acting on the group's active tab: `splitAside`, `tip("Split aside", "splitAside")`, disabled with no tab.
  - `Dock.tsx`: tab buttons' `title` = `tip(name, "dock" + name)` (`Log (L)`, …); the ▾/▴ toggle's title from `tip(…, "toggleDock")`.
- [ ] **Step 1: Failing tests.**
  - `undo.test.ts`: `preview names the operation` (an own `bulk` entry on 3 addresses with a priority change → `Undo: bulk 3 issues: priority`); `preview says why it can't` (`undoable: false`, refusal `a: title has changed since` → `{can: false, text: "Can't undo: a: title has changed since"}`); `preview with nothing of yours`.
  - `usability-topbar.spec.ts` (port 8902): `New opens the new-issue dialog` (then Escape); `Search opens the all-issues search`; `Undo tooltip names the operation, and Undo undoes it` (set web#9's priority to `!!` in Preview → hover Undo → title starts `Undo: edit web#9: priority`; click → web#9's file byte-identical to before); `Undo says why when there is nothing to undo` (`page.route` `/api/log` → `{entries: [], next_before: null}`; hover → `aria-disabled="true"`, title starts `Nothing of yours to undo`); `? toggles the overlay`; `split aside moves the tab to a new group`; `dock tabs name their keys` (Log button title `Log (L)`); `top bar fits one line at 1280 px` (viewport 1280×800: every top-bar button's box is inside 0–1280 and on the Pull button's line; `.topbar` `scrollWidth <= clientWidth`).
- [ ] **Step 2:** FAIL. **Step 3:** Implement. **Step 4:** Checks pass; spec passes.
- [ ] **Step 5:** Commit `web: New, Search, Undo (with what it would undo) and ? in the top bar; split aside button; dock key tooltips`.

---

### Task 9: Editor To TODO (wave 1)

**Files:**
- Modify: `web/src/views/issue/IssueTab.tsx`, `web/src/views/issue/EditorActions.tsx`
- Create: `web/e2e/usability-editor.spec.ts`

**Interfaces:**
- Consumes: `sendToTodo`, `todoHeadingFor` (`data/actions.ts`), `HeadingPicker`, `useIssueMap`, `useTodo`, `tip`.
- Produces: `IssueTab` registers `todo` (send under `todoHeadingFor(todo)`; `"ask"` → open the picker) and `todoPick` (picker; with no heading send without one; already on the TODO → `sendToTodo`'s message) — the keys the issue view's hints already list (`t/T`). `EditorActions` gets a **To TODO…** button (`tip("To TODO", "toTodo")` → `To TODO (t/T)`) with the `HeadingPicker` anchored on it; it runs the same function as `todoPick`.
- [ ] **Step 1: Failing test** `usability-editor.spec.ts` (port 8904): write TODO.md with an extra `## Usability editor` heading (restore at the end); open web#10 in the editor (work list, `cursorOn`, Enter); click **To TODO…** → pick `Usability editor` → TODO.md has the `[web#10]` line under it; button title `To TODO (t/T)`; `T` in the editor opens the same picker.
- [ ] **Step 2:** FAIL. **Step 3:** Implement. **Step 4:** Checks pass; spec passes.
- [ ] **Step 5:** Commit `web: send to TODO from the editor (button and t/T)`.

---

### Task 10: TODO view — row menu, header buttons, open by mouse (wave 3)

**Files:**
- Modify: `web/src/views/todo/TodoView.tsx`, `web/src/views/todo/TodoRow.tsx`, `web/src/views/todo/todo.css`, `web/src/lib/todo.ts`, `web/src/lib/todo.test.ts` (new cases only)
- Create: `web/e2e/usability-todo.spec.ts`

**Interfaces:**
- Consumes: Tasks 4, 5, 6 (`registerRowMenu`, `openRowMenu`, `RowMore`, `RefLink`, `columnChoicesFor`, `tagsInSelection`), Task 2.
- Produces:
  - `lib/todo.ts`: `linesToMove(lines: TodoLineView[], ids: ReadonlySet<string>, heading: string): LineRef[]` — the selected item lines (issue and task lines) in file order, leaving out those already under `heading`.
  - `TodoRow` props: `onMenu(x: number, y: number): void`, `onOpen(): void`. The row renders `<RowMore>` (item and heading rows), `onContextMenu` (`preventDefault`, `onMenu(clientX, clientY)`), `onDblClick` → `onOpen()`; the issue ref is a `RefLink` (dim and titled "not in the issue list" when the summary is missing, as now).
  - `TodoView`: `registerRowMenu(tabId, {facts, context})` (facts from the line and its summary; `context`: `workspaceMarks` / `config.marks` as `choices` in row mode, `columnChoicesFor(selection)` in selection mode, `headings(lines())`, `tagsInSelection`, `localRepos().length > 0`). Handler changes: `rowMenu` → open at the cursor row's `.row-more` (or the row's left-bottom when hidden); `move` with `arg` → `applyNow(i, "mark", arg)`, without → today; `toHeading` with `arg` → with a non-empty selection, `linesToMove` then one `todoMove` per line in order, each relocated in the TODO the previous response returned (`findLine`), stopping at the first failure, notice `Moved n of m to <heading>`; without a selection, the cursor line; without `arg` → today's picker. `onOpen` on an issue line: end any open field without writing (`setEditing(null)`, `ended = null`), then run `open` (Call 1). Header (`.view-head`): **+ task**, **+ heading**, **Select all** buttons (`tip("Add a task", "addTask")` → `(a)`, `(A)`, `(X)`) calling the same functions as `a`, `A`, `X`.
- [ ] **Step 1: Failing tests.**
  - `todo.test.ts`: `linesToMove keeps file order, skips headings and lines already there`.
  - `usability-todo.spec.ts` (port 8905; `writeTodo` own content with headings `Now`, `Later`, tasks `menu task one`, `menu task two`, `menu task three` and the line `- [ ] [mgmt#2](home/misc/mgmt/2-renew-domain.md) Renew domain #todo !! [2026-12-20]`; restore at the end):
    - `the ⋯ button shows on the cursor row and the hovered row only`;
    - `right-click a task shows its items with keys` (`Mark ▸ m`, `Priority ▸ 0–3`, `Cross out c`, `Remove from TODO Delete`, `Move to heading ▸ h`, `Into a local issue… i`; no `Open`);
    - `the menu acts on the right-clicked row, not the old cursor` (cursor on `menu task one` with its title field open; right-click `menu task two` → Priority ▸ `!!` → only `menu task two` gains `!!`) — Review Focus 1;
    - `Due… opens the field focused; typing goes into it` (menu → Due… → type `2027-01-02`, Enter → the line has `[2027-01-02]`) — Review Focus 2;
    - `Escape closes the menu and j still moves` — Review Focus 2;
    - `Shift+F10 and the ContextMenu key open it on the cursor row`;
    - `on a selection the menu says how many and leaves out single-row items` (select `menu task one` and `three` → right-click one → header `2 selected`, no `Edit title`; Move to heading ▸ `Later` → both under `## Later` in file order);
    - `right-click outside the selection clears it` (Call 2);
    - `double-click opens the issue and writes nothing` (double-click mgmt#2's title → tab `mgmt#2`; TODO.md and mgmt#2's file byte-identical) — Review Focus 3, Call 1;
    - `the ref opens the issue` (click `mgmt#2` ref → editor tab);
    - `header buttons add a task, add a heading and select all` (titles `+ task (a)`, `+ heading (A)`, `Select all (X)`).
- [ ] **Step 2:** FAIL. **Step 3:** Implement. **Step 4:** Checks pass; spec passes; `E2E_PORT=8905 npx playwright test e2e/shell.spec.ts` still passes.
- [ ] **Step 5:** Commit `web: TODO row menu, header buttons, double-click and ref link open the issue`.

---

### Task 11: Board — row menu, X/Esc, bulk bar, open by mouse (wave 3)

**Files:**
- Modify: `web/src/views/project/BoardMode.tsx`, `web/src/views/project/board.css`, `web/src/ui/IssueRow.tsx`
- Create: `web/e2e/usability-board.spec.ts`

**Interfaces:**
- Consumes: Tasks 4, 5, 6.
- Produces:
  - `IssueRow` props: `onMenu(x, y)`, `onOpen()`; renders `RowMore`, `onContextMenu`, `onDblClick` (`setTitleEdit(false)`, `onEditEnd`, then `onOpen`), ref as `RefLink`.
  - `BoardMode`: `<BulkBar tabId context="list" ids={selected(tabId)} onClear>` above the columns (a wrapper `.board-mode` keeps `.board`'s layout); `registerRowMenu` (columns of the issue's workspace as `choices`, `columnChoicesFor` for a selection, TODO headings, `tagsInSelection`); handlers added: `selectAll` (all shown cards, or clear when all are), `escape` (clear the selection, else blur — as List), `rowMenu`; `move` with `arg` → `moveToColumn`; `todo`/`todoPick` with `arg` → `send(s, arg)`.
- [ ] **Step 1: Failing test** `usability-board.spec.ts` (port 8906; writes web#11, web#12 only):
  - `card menu has the spec's items with keys`; `Move to column ▸ doing moves web#11` (file `column`, card in the `doing` column; then back);
  - `Close then Reopen web#12 from the menu`;
  - `X selects all shown, the bulk bar appears, Esc clears`;
  - `on a selection the menu says how many` (Ctrl+click two cards, right-click one → `2 selected`, Priority ▸ `!` sets both (web#11, web#12), then back to their old priorities);
  - `double-click opens the issue and writes nothing` — Review Focus 3;
  - `ctrl+click on the ref opens beside; ctrl+click on the title still selects` (two groups after, issue tab in the new one) — Review Focus 5;
  - `the ContextMenu key opens it on the cursor card`.
- [ ] **Step 2:** FAIL. **Step 3:** Implement. **Step 4:** Checks pass; spec passes; `stage4-bulk.spec.ts` and `shell.spec.ts` still pass on 8906.
- [ ] **Step 5:** Commit `web: board row menu, X and Esc, bulk bar on board selections, open by mouse`.

---

### Task 12: List — row menu, open by mouse (wave 3)

**Files:**
- Modify: `web/src/views/project/ListMode.tsx`, `web/src/views/project/list.css`
- Create: `web/e2e/usability-list.spec.ts`

**Interfaces:**
- Consumes: Tasks 4, 5, 6.
- Produces: `ListRow` props `onMenu`, `onOpen`; `RowMore`, `onContextMenu`, `onDblClick` (`setTitleEdit(false)`, end edit, open), ref as `RefLink`. `ListMode`: `registerRowMenu` (same context as the board); `rowMenu` handler (the cursor row is scrolled into view first; virtualised rows); `move` with `arg` → `moveToColumn(s, arg)`; `todo`/`todoPick` with `arg` → `send(s, arg)`.
- [ ] **Step 1: Failing test** `usability-list.spec.ts` (port 8907; writes web#4, mgmt#3, mgmt#5 only):
  - `Move to column for one row without selecting it` (right-click web#4 → Move to column ▸ `backlog` → file changed, selection still empty; then back);
  - `on a selection: 2 selected, Priority applies to both` (mgmt#3, mgmt#5; then back);
  - `Delete… on one row asks the bulk bar's confirmation` (mgmt#5 → `Delete 1 issue?` shown → Cancel; file still there);
  - `double-click opens the issue and writes nothing` — Review Focus 3;
  - `middle-click on the ref opens beside`;
  - `Shift+F10 on the cursor row after scrolling` (cursor on a row far down via `j`; `Shift+F10` → menu next to that row).
- [ ] **Step 2:** FAIL. **Step 3:** Implement. **Step 4:** Checks pass; spec passes; `stage4-bulk.spec.ts` and `stage4-search.spec.ts` still pass on 8907.
- [ ] **Step 5:** Commit `web: list row menu, double-click and ref link open the issue`.

---

### Task 13: Coloured tag pills everywhere tags show (wave 4)

**Files:**
- Create: `web/src/ui/TagPill.tsx`, `web/src/ui/tagPill.css`, `web/src/state/tagColors.ts`, `web/e2e/usability-tags.spec.ts`
- Modify: `web/src/ui/quick/TagsCell.tsx`, `web/src/ui/quick/InlineEdit.tsx`, `web/src/ui/quick/Picker.tsx`, `web/src/ui/quick/TagInput.tsx`, `web/src/views/todo/TodoRow.tsx`, `web/src/ui/IssueRow.tsx`, `web/src/views/project/ListMode.tsx`, `web/src/dock/Preview.tsx`, `web/src/views/issue/EditorFields.tsx`, `web/src/ui/BulkBar.tsx`, `web/src/styles/base.css` (`.tag`)

**Interfaces:**
- Consumes: Task 3 (`buildTagColors`, `resolveTagColor`, `pillColors`), Task 1 (`RepoView.label_colors`), `shownTheme()`.
- Produces:
  - `state/tagColors.ts`: `useTagColor(): (tag: string, repo: string | null) => TagColor` — memo of `buildTagColors` over `useConfig()`'s repos in config order (workspaces → projects → repos, first occurrence of a key).
  - `TagPill(props: { tag: string; repo: string | null; class?: string })` → `<span class="tag-pill" data-tag={tag}>#{tag}</span>`; `hue` → class `tag-h<n>` (`background: var(--tag-n-bg); color: var(--tag-n-fg)`); `label` → inline `background`/`color` from `pillColors(color, shownTheme())`. Pill: `var(--radius)`, padding `0 4px`, line height `calc(var(--row) - 6px)`, font size unchanged; consecutive pills `gap: 3px`.
  - `InlineEdit`: optional `view?: JSX.Element` shown instead of the `display` text when not editing (same span, classes and click).
  - `TagsCell`: new prop `repo?: string | null` (default null); not editing → its tags as `TagPill`s. Callers: `TodoRow` (`summary?.repo ?? null`; plain tasks have no repo → majority, decision 11), `IssueRow` and `ListRow` (`s.repo`), `Preview` (`cur().repo`; TODO task line → null).
  - `TagInput`: new prop `repo?: string | null`; each tag token in the mirror gets the pill's background and colour with **no padding** (the caret must stay aligned), the `tag-unknown` underline stays on top; completion items render as `TagPill`s. `EditorFields` passes the issue's repo.
  - `Picker`: `PickItem.tag?: string` → that item's label renders as `TagPill` (repo null). `BulkBar`'s −tag picker sets `tag` on its items (Call 4).
- [ ] **Step 1: Failing test** `usability-tags.spec.ts` (port 8908; nothing written). `page.route` on `GET /api/config`: fetch the real one, set repo `work/example/web` to `local: false` with `label_colors: { ui: { color: "#d9534f", text_color: "#FFFFFF" }, a11y: { color: "#5cb85c", text_color: "#FFFFFF" } }`; leave `work/example/api` local. Tests:
  - `a web issue's #ui pill has the label colour` (work list, row web#2: `.tag-pill[data-tag="ui"]` background equals `pillColors("#d9534f", "dark").bg` as `rgb(...)`);
  - `a tag on a local repo uses its hashed colour` (an api row's `#security` pill has class `tag-h<tagHue("security")>`);
  - `pills are readable in both themes` (for every visible `.tag-pill` in the list and on the TODO, the computed colour vs background ratio ≥ 4.5, in dark, then after the theme toggle in light; ratio computed in the spec with the same WCAG formula);
  - `pills keep the row height` (list row height equals `--row` with pills shown);
  - `the bulk bar's tag menu uses the colour most repos give` (select web#2 and web#4, both `#ui` → −tag ▾ → the `#ui` item has the `#d9534f` pill: with no repo in that menu, the only non-local repo decides);
  - `Preview and the editor tag field are coloured` (cursor on web#2: Preview's `#ui` pill; editor of web#2: the mirror token `ui` has the pill background; the unknown-tag underline still shows for a mocked unknown tag).
- [ ] **Step 2:** FAIL. **Step 3:** Implement. **Step 4:** Checks pass; spec passes; the full `npm run e2e` passes (pills change every row; selectors on `.tag`/`.quick-tags` text must still match — `TagsCell` keeps `#tag` text).
- [ ] **Step 5:** Commit `web: tags as coloured pills (GitLab label colour, else from the name)`.

---

### Task 14: Full browser run and screenshots (wave 5)

**Files:**
- Create: `web/e2e/usability-screens.spec.ts`

**Interfaces:**
- Consumes: everything above; `e2e/helpers.ts`; the `shot` pattern of `stage4-loop.spec.ts` (fonts ready, `page.screenshot`).
- Produces: a `screenshots` test, skipped unless `E2E_SCREENS` names a folder; viewport 1600×1000; for `dark` and `light` (fresh layout per theme, as `stage4-loop.spec.ts` does): `usability-menu-<theme>.png` (TODO row menu open with the Priority submenu, and the board beside), `usability-menu-selection-<theme>.png` (work list, two selected, menu with `2 selected`), `usability-overlay-<theme>.png` (`?` overlay over the board), `usability-tags-<theme>.png` (work list with coloured pills, `/api/config` mocked as in Task 13). Nothing is written; the test checks the issues folder is unchanged at the end (the `snapshot()` pattern of `stage4-loop.spec.ts`).
- [ ] **Step 1:** Write the spec.
- [ ] **Step 2:** `npm run e2e` in `web/` → all pass (stage 3 + stage 4 + usability specs; `screenshots` skipped). A failure is a bug in Tasks 5–13: fix it in that task's files and name them in the commit message.
- [ ] **Step 3:** `E2E_SCREENS=<session scratchpad>/screens npm run e2e` → 22 PNGs (14 stage 4 + 8 new); look at each new one: menu shortcut column aligned, pills readable and inside 22 px rows, overlay not covering the cursor row's menu, nothing overlapping, dark and light.
- [ ] **Step 4:** `npm run typecheck && npm test && npm run build` pass; at the repo root `uv run pytest -q` passes; `git status --short` shows nothing left by the run outside ignored paths.
- [ ] **Step 5:** Commit `web: usability screenshots (row menu, overlay, coloured tags)`.

---

### Task 15: Decisions file (wave 6)

**Files:**
- Modify: `docs/superpowers/plans/2026-12-10-web-app-decisions.md` (append `## Usability: mouse paths and tag colours`)

- [ ] **Step 1:** Write the section in the file's style: plan path; the Decisions below in short; notes from the build (where the code differs from this plan); differences from the spec (filter suggestions, decision 11; Move to heading on a TODO selection, decision 5; `text_color` unused, decision 10); known limits; **Existing tests changed:** `tests/test_state.py::test_state_legacy_roundtrip` (saved state gains `label_colors: {}`), the eleven `.ref` clicks in `shell.spec.ts`, `stage4-loop.spec.ts`, `stage4-dock-log.spec.ts`, `stage4-new.spec.ts` (now `cursorOn`, since the ref opens the issue), plus any found in Tasks 13–14, each with its reason; "other unit tests only gained cases".
- [ ] **Step 2:** In `web/`: `npm run typecheck && npm test && npm run build && npm run e2e`; at the root: `uv run pytest -q`, `uv run ruff check`, `uv run ruff format --check`, `uv run ty check`.
- [ ] **Step 3:** Commit `docs: usability decisions (mouse paths, tag colours)`.

---

## Decisions

Places where the spec leaves a choice ("Left to the builder") or meets the code; each picks the reading closest to the spec's intent (teach the keys through the mouse paths, keep the density, one source of truth).

1. **The action table lives in `web/src/lib/actions.ts`** and owns `Command`; `keys.ts` keeps `resolveKey` and builds its maps from the table. A test pins the maps to the pre-table key map, so "the existing key resolution stays as it is" is checked, not assumed.
2. **Menu items run commands, not their own code.** Each item is a command (plus an argument for submenu picks) run through the tab's handlers with `runCommandIn`; the bulk bar's handlers win while there is a selection, exactly as for keys. So a menu item does what its key does, on one row or on the selection, and can't drift. Commands without a key (`delete`, `removeFromTodo`, `removeTag`) exist for the bulk bar's buttons that had none.
3. **One menu host** (controlled Kobalte `DropdownMenu`, anchored at a point) for all three views, mounted once; views register their rows' facts. A menu per row would cost a component per virtualised row.
4. **The board gets the bulk bar.** The spec has Board handle `X` and Esc like List and TODO and the menu act on a selection "same as the bulk bar"; a board selection (Ctrl/Shift+click already makes one) had no actions. It shows only while something is selected, so no density is lost.
5. **Move to heading on a TODO selection** moves the lines one request each, in file order, each found again in the TODO the previous answer returned, stopping at the first refusal. The bulk endpoint can't move TODO lines ("already in TODO.md") and the Python change is limited to colours. It shows without a key because `h` acts on the cursor line only (no key changes). Each move is its own log entry, so Ctrl+Z undoes the last one.
6. **The ref is a real link** (`/issue?address=…`, so the browser's own "open in new tab" works too); click opens as Enter, Ctrl/Meta- or middle-click opens beside. Clicking a ref no longer only moves the cursor, so the existing browser tests that used it for that use `cursorOn` (Task 5).
7. **Open beside** (`openAside`): opens the issue's tab in a group beside the focused one (new group up to three, else the next), or focuses it where it already is. Its key is shown as `Ctrl+\` (spec), which is Enter's tab sent aside.
8. **The editor gets `t`/`T`** with a To TODO… button: the issue view's hints listed `t/T`, but nothing handled them; this is a key that did nothing, not a changed one.
9. **API field:** `RepoView.label_colors` (label name → `{color, text_color}`), on `/api/config`, which the app already loads once and refetches on `config` events (a sync changing colours raises one). Per repo, so Call 4's majority is computed in the browser.
10. **Pills are tinted**: background = the label colour mixed into the panel colour, text = the colour pushed toward white (dark) or black (light) until 4.5:1. One look on both themes and on selected rows; GitLab's `text_color` is stored and sent but not used (it is made for the full-strength colour). Labels created during a sync get their colour on the next sync.
11. **Where pills show:** TODO rows, board cards, list tags column, Preview, the editor's tag field (mirror tokens) and its completion list, the bulk bar's −tag menu. Plain TODO tasks have no repo, so they use the no-repo rule (majority). **The filter has no suggestion list** in the app today, so there is nothing to colour there; none is added.
12. **Palette:** 12 base colours in `tagColor.ts`; `tokens.css` carries the computed dark/light pill pairs as `--tag-n-bg/fg`, and a test keeps them equal to the code and above 4.5:1.
13. **Overlay scope** uses the focused group's active tab, or the dock when the last pointer-down or focus was inside the dock (Call 5); the app had no notion of "focus in the dock" before.
14. **Undo button** uses `aria-disabled` rather than `disabled`, so hovering a "nothing to undo" button still updates its reason (Call 6).
15. **Split aside** gets a button in each tab strip (it was drag only); **Delete…** on one row selects that row and shows the bulk bar's existing confirmation, the one confirmation the app has for list deletes.

## Coverage

| spec requirement | task |
|---|---|
| Goal 1: every keyboard action has a mouse path (table "No mouse path today") | open: 10–12; new/search/undo: 8; split aside: 8; TODO select all/add task/add heading: 10; remove/cross out one line: 10 (menu); board close/send to TODO: 11 (menu); list move one row: 12 (menu); editor t/T: 9 |
| Goal 2: mouse paths show their keys (menu shortcut column, tooltips) | 4, 5 (menu), 6 (bulk bar), 8 (top bar, dock, tab strip), 9, 10 (header buttons) |
| Goal 3 / Keys overlay: `?` lists the focused view's keys, grouped, non-modal, Escape or `?` closes | 2 (`overlayGroups`), 7 |
| Goal 4 / Tag colours: GitLab colour, else from the name | 1, 3, 13 |
| Anti-goal: density (no strips, no taller rows, no wider columns) | Global Constraints; 5 (`RowMore` inside the row), 13 (`pills keep the row height`) |
| Anti-goal: menus don't break the keyboard (Escape returns, keys work) | 5, 10 (`Escape closes the menu and j still moves`) |
| Anti-goal: AA contrast in both themes | 3, 13 |
| Anti-goal: one source of truth; board hints missing X and Esc | 2, 6, 11 |
| One action table (keys, hints, menu, bulk bar hints, overlay) | 2, 4, 6, 7 |
| Row menu on TODO, Board, List; not on Preview | 10, 11, 12 (Call 3: nothing in `Preview.tsx` but pills) |
| Opened by ⋯ (cursor and hovered row), right-click, Shift+F10 / ContextMenu | 2 (keys), 5 (host, `RowMore`), 10–12 |
| Opening moves the cursor; selection rule and "3 selected" header | 4 (`menuTarget`), 5 (`openRowMenu`), 10–12 |
| Menu items and their keys (Open … Delete…), submenus, "…" opens the inline editor | 4, 10–12 |
| Kobalte menus, no new dependency | 5 |
| Double-click opens; ref link (Ctrl/middle: beside); title click unchanged | 5 (`RefLink`), 10–12 |
| Top bar New, Search, Undo (tooltip, disabled with reason), ?; no wrap at 1280 px | 8 |
| TODO header buttons + task, + heading, Select all | 10 |
| Board handles X and Esc | 2 (hints), 11 |
| Tooltips name the key | 5, 6, 8, 9, 10 |
| Sync keeps `color`/`text_color`; old `state.json` loads; CLI unchanged; fake GitLab colours | 1 |
| API sends colours without a request per row | 1 (`RepoView.label_colors`) |
| Resolution: repo colour; `_` ↔ space; hashed palette of ~12 tokens dark/light; local repos derived | 3 |
| Pill rendering: fits the row, no extra width, contrast | 3, 13 |
| Where: TODO rows, Board cards, List, Preview, editor chips, bulk bar tag menus, filter suggestions | 13 (filter suggestions don't exist: decision 11) |
| Unknown-tag flagging stays | 13 |
| Screenshots of menu, overlay, tags, dark and light | 14 |
| Checks: pytest, ruff, ty; typecheck, test, build, e2e | every task; 14, 15 |
| **Call 1** double-click wins over title edit; single click still edits at once | 10, 11, 12 (`double-click opens the issue and writes nothing`) |
| **Call 2** selection menu: bulk set + To TODO + Move to heading; single-row items left out; right-click outside replaces the selection | 4, 5, 10, 11, 12 |
| **Call 3** no row menu in Dock Preview | 10–12 (only rows of the three views register) |
| **Call 4** no-repo colour = majority of mirrored repos, ties by config order; row/editor use the issue's repo; colours per repo in the API | 1, 3, 13 |
| **Call 5** overlay scope = focused group's active tab; dock: dock + global; follows focus | 7 |
| **Call 6** Undo tooltip filled on hover with one log fetch; no new server field | 8 |

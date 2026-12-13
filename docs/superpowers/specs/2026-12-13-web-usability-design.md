# Web app usability: mouse paths and tag colours

Status: draft for approval. Builds on `2026-12-10-web-app-design.md` (the web app design) and
the code on branch `web-app`.

## Intent

The keyboard-first UI works well once learned, but a new user (or the user on day one) meets
a screen where many things can only be done by keys they don't know yet. Every action should
also be reachable with the mouse, and the mouse paths should teach the keys, so the user
moves to the keyboard by themselves. Separately, tags are plain text today; colouring them
makes a dense list scannable.

## Goals

1. Every keyboard action in the app has a mouse path.
2. Every mouse path shows its key (menu shortcut column, button tooltips), so the keys are
   learned by use.
3. A single place lists all keys for the current view (`?` overlay).
4. Tags are coloured: GitLab's own label colour when known, otherwise a stable colour derived
   from the tag name.

## Non-goals

- Changing any existing key, or the keyboard flow.
- Configurable key bindings.
- Touch or narrow-screen layouts.
- Label colours for column and priority labels (they are shown as marks and `!`, not tags).
- Editing label colours (in GitLab or in `iss`).

## Anti-goals (failure even if it works)

- Losing density: no permanent per-row button strips, no taller rows, no wider fixed columns.
- Mouse paths that take more steps than needed, or modal dialogs for one-field actions.
- Anything that steals focus from or breaks the keyboard flow (a menu closes on Escape and
  returns focus to the row; keys still work with a menu closed).
- Colours that make text hard to read in either theme (tag text must keep WCAG AA contrast,
  4.5:1, against its own background).
- A second source of truth for actions: menu items, keys and hints must come from one table,
  so they cannot drift (today the board hints already miss `X` and Esc).

## Current state (found in the code)

Mouse paths that exist: click a row to move the cursor; Ctrl/Shift+click to select; list row
checkboxes and header checkbox; click a cell on the cursor row to edit title, priority, due,
estimate, tags, mark; drag to move columns, reorder TODO lines, move to a heading; the bulk
bar (every selection action); dock tab buttons and ▾/▴; filter and go-to inputs; Log Undo per
entry. Hints: only the `<kbd>` row in the status line (`shell/StatusLine.tsx`, from
`hints()` in `lib/keys.ts`); some tooltips name their key ("Close (c)").

No mouse path today:

| Where | Action (key) |
|---|---|
| TODO, Board, List | open the issue (Enter) |
| global | new issue (`n`), search (`F`), undo last own operation (Ctrl+Z), split aside (Ctrl+\\; drag only) |
| TODO | select all (`X`), add task (`a`), add heading (`A`), remove one line (Delete), cross out one line (`c`) |
| Board | close/reopen one card (`c`), send to TODO (`t`/`T`) unless a TODO is open beside it |
| List | move one row to a column (`m`) without selecting it |
| Editor | send to TODO (`t`/`T`) |

No context menus, hover actions, double-click, or help screen exist. Board doesn't handle `X`.

Tag colours: `iss` fetches each repo's labels at sync (`GitLab.labels`,
`/projects/:id/labels?include_ancestor_groups=true`, which returns `color` and `text_color`)
but stores only names (`SyncState.labels: repo key -> [names]`).

## Approaches considered

For mouse paths:

1. **Row "⋯" menu + right-click, global buttons, `?` overlay** (chosen). A small "⋯" button
   shows at the end of the cursor row and of a hovered row; it and a right-click on any row
   open the same menu, listing every action for that row with its key on the right. Global
   actions get visible buttons. `?` (key and button) opens a keys overlay. Costs no row
   height; the "⋯" is the visible door for users who don't know right-click is there.
2. **Context menu only** (right-click). Densest, but invisible to exactly the new user this
   is for.
3. **Per-view toolbar** with buttons for every action. Visible, but costs a row of space on
   every view and duplicates the bulk bar.

For tag colours (user's choice): **GitLab label colour, falling back to a colour derived from
the tag name.** Alternatives were name-derived only (no sync change, but colours differ from
GitLab) and a `colors:` map in `iss.yaml` (manual upkeep).

## Design

### One action table

All actions are described once (id, label, key, which views/contexts, enabled-when, handler
reference). Keys (`lib/keys.ts`), the status-line hints, the row menu, the bulk bar's key
hints and the `?` overlay all read from it. The existing key resolution stays as it is; this
table becomes its source.

### Row menu

- Rows in TODO, Board cards and List rows get the menu (not Dock Preview; see Calls 3).
- Opened by: the "⋯" button (visible on the cursor row and the hovered row, at the row's end,
  inside the existing row width), right-click anywhere on the row, and Shift+F10 / the
  ContextMenu key on the cursor row.
- Opening it moves the cursor to that row (as a click does). With a selection that includes
  the row, the menu acts on the selection (same as the bulk bar) and says so in its header
  ("3 selected"); otherwise on the one row.
- Items (as applicable to the row kind and view), each with its key shown:
  Open (Enter), Open beside (Ctrl+\\), To TODO… (t / T), Move to column ▸ (m),
  Priority ▸ (0–3), Due… (d), Estimate… (s), Tags… (#), Edit title (e),
  Close / Reopen (c), Select (x), Remove from TODO (Delete, TODO only),
  Move to heading ▸ (h, TODO only), Into a local issue (i, plain TODO tasks),
  Delete… (local/unpushed only, with the existing confirmation).
- Submenus are lists (columns, priorities, headings); "…" items open the same inline editor
  the key opens, on that row.
- Kobalte `ContextMenu` / `DropdownMenu` (already a dependency).

### Opening issues by mouse

- Double-click a row opens the issue (same as Enter).
- The short ref (e.g. `api#12`) is a link: click opens the issue (Ctrl/middle-click: open
  beside). The title click keeps its current meaning (edit on the cursor row).

### Global buttons (top bar)

- **New** (n), **Search** (F), **Undo** (Ctrl+Z): Undo's tooltip names the operation it would
  undo ("Undo: bulk 3 issues: priority"), disabled with the reason when nothing can be undone.
- **?** (?): keys overlay.
- These sit with the existing Pull / Sync / theme buttons; the top bar must not wrap at
  1280 px wide.

### TODO view additions

- A header row of small buttons: **+ task** (a), **+ heading** (A), **Select all** (X).
- Board handles `X` and Esc like List and TODO (fixes the hint mismatch).

### Keys overlay (`?`)

- A non-modal panel (Escape or `?` closes it) listing the keys for the focused view, grouped
  (move, select, edit, TODO, global, dock), generated from the action table.

### Tooltips

- Every button whose action has a key shows it in its tooltip: "Close (c)".

### Tag colours

- **Sync (Python, small):** when labels are fetched, also keep each label's `color` and
  `text_color`. Stored in state next to the existing names (e.g.
  `SyncState.label_colors: repo key -> {name: {color, text_color}}`, default empty, so old
  `state.json` files load). Existing CLI behaviour and output unchanged.
- **API:** the colours reach the frontend without an extra request per row (e.g. alongside
  the per-repo labels the editor already gets). Builder picks the field.
- **Resolution for a tag on an issue:** the issue's repo's label colour for that name (tags
  map to labels with `_` ↔ space, as today); else a colour derived from the tag name (a hash
  into a fixed palette of about 12 hues, defined as tokens with dark and light variants);
  local repos always use the derived colour.
- **Rendering:** a small pill. Background derived from the colour so it reads on both themes;
  text colour chosen for 4.5:1 contrast (GitLab's `text_color` may be used where it passes).
  Pill height fits the current row height; no extra width beyond the tag text and padding.
- **Where:** TODO rows, Board cards (where tags show), List tags column, Preview, Editor tag
  input chips, Bulk bar tag menus, filter suggestions.
- Unknown-tag flagging (editor) stays as it is, on top of the colour.

## Constraints

- Branch `web-app`; existing tests stay green; existing CLI behaviour unchanged.
- No new dependencies (Kobalte already provides menus).
- Python change limited to keeping label colours at sync and exposing them; covered by tests
  against the fake GitLab (`tests/fake_gitlab.py` labels gain an optional colour).
- `uv run pytest -q` (warnings are errors), ruff, ty; `npm run typecheck`, `npm test`,
  `npm run build`, `npm run e2e`.
- Screenshots of the new menu, overlay and coloured tags, dark and light.

## Calls made after the builder check (Claude's calls, for the user to check)

1. **Double-click vs title edit.** Double-click opens the issue and wins: an edit started by
   the second click of a double-click is cancelled before the issue opens. A single click on
   the cursor row's title still edits at once (no delay added to the existing path).
2. **Menu on a selection.** It shows only actions that apply to the whole selection (the bulk
   bar's set, plus To TODO and Move to heading); single-row items (Open, Open beside, Edit
   title, Into a local issue, Select) are left out, and the header says "3 selected".
   Right-clicking a row outside the selection replaces the selection with nothing and acts on
   that row (cursor moves there), like file managers do.
3. **Dock Preview** gets no row menu: it already shows the fields as clickable cells and has
   an Open button. The menu covers TODO, Board and List rows.
4. **Tag colour without one repo** (filter suggestions, bulk-bar tag menus): the colour that
   most mirrored repos give that label name; ties broken by config order. On a row or in the
   editor, the issue's own repo decides. The API therefore sends colours per repo.
5. **`?` overlay scope** is the view of the focused tab group's active tab (the same focus
   that decides which keys act today); with focus in the dock, the dock's keys plus the
   global ones. The overlay follows focus while open.
6. **Undo button tooltip** is filled when the pointer rests on the button (one log fetch, as
   Ctrl+Z does now); a short lag is acceptable. No new server field.

## Left to the builder

- Exact icons, spacing, palette values (within the existing tokens' style), pill shape.
- Order of items within the row menu (group: open, TODO, fields, state, danger last).
- Where the action table lives and its exact shape.
- The API field name for label colours.
- How the overlay is laid out.

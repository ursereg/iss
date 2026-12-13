# Checklists on rows, moving local issues, TODO alignment

Status: approved in conversation (2026-12-13). Builds on `2026-12-10-web-app-design.md` and
`2026-12-13-web-usability-design.md`, branch `web-app`.

## Intent

The user's issues often carry checklists (`- [ ] item`) in the description. Seeing progress and
ticking items should not need opening the issue. Local tasks sometimes belong in another local
repo or project, and moving them should be one action. In the TODO, tags sit far from the
title with a large empty margin on the right; rows should read tighter.

## Goals

1. Rows show checklist progress; items can be ticked from the row (option A: progress + tick).
2. A local issue can be moved to another local repo (any workspace/project), keeping its content
   and TODO lines, undoable.
3. TODO rows: tags right after the title; no empty right margin from unused slots.

## Non-goals

- Adding, renaming, reordering or deleting checklist items outside the editor.
- Moving GitLab issues (a server-side transfer), or moving between a local and a GitLab repo.
- Checklists in comments.

## Anti-goals

- A tick that overwrites a description changed elsewhere (file edited, sync, open editor).
- Taller rows when folded; any layout shift in rows without a checklist.
- A move that loses content, leaves dangling TODO lines, or reuses a number.

## Approaches

- Checklists: A (progress + tick, chosen) / B (full editing in place: rows become editors) /
  C (count only: still needs the editor to tick).
- Move: a dedicated operation (chosen) vs copy-then-delete (two log entries, no single undo,
  TODO lines lost).
- Alignment: tags after the title with right slots kept (chosen) vs dropping fixed slots (fields
  stop lining up, which stage 3 fixed on purpose).

## Design

### 1. Checklists

- **Items:** lines of the description matching a list bullet (`-`, `*`, `+`, or `1.`/`1)`)
  followed by `[ ]`, `[x]` or `[X]`, at any indent, outside fenced (``` / ~~~) and indented
  code blocks. Same rule as GitLab task lists. Each item: line index, indent depth, checked,
  text (rendered inline as markdown, safe as the rest of the app).
- **Progress `done/total`** after the title (before tags) on TODO issue rows, Board cards and List
  rows; List gets an optional column "checklist" (sortable by fraction). Rows with no items
  show nothing. Plain TODO tasks have no description, so no checklist.
- **Unfold:** clicking the progress, the row-menu item "Checklist" (with its key, from the action
  table), or its key on the cursor row unfolds the items below the row, indented by depth.
  Escape, the key again, or a click on the progress folds it. One unfolded row per view.
  Folded rows keep their height.
- **Tick:** clicking an item's box rewrites only that line (`[ ]` ↔ `[x]`) in the description and
  sends an ordinary issue description edit with the issue revision the list was read at. It
  appears in the Log, Ctrl+Z undoes it, and it syncs to GitLab like any description edit (line
  merge on conflict). A refused write (revision changed) reloads the list and says so; nothing is
  overwritten. An issue open in the editor follows through the existing reload path.
- **Data:** the frontend already has the issue view or can fetch it; items are parsed client-side
  from the description. Rows need the counts without fetching every description: the server's
  compact issue list gains `checklist: [done, total] | null`, computed with the same rule (Python
  helper + tests, the one place the rule is duplicated; both sides tested against the same
  cases).

### 2. Move a local issue

- **Operation** `move(address, to_repo)` in the ops layer, under the write lock, with an op-log
  entry `move` and undo:
  - source and target are local repos (target named `workspace/project/repo` or by `me:<name>`);
    same repo, unknown repo, or a GitLab side is refused with a message;
  - the file moves into the target repo's folder and gets the target's next number (never reused,
    as for `iss new`); its front matter, description, comments and fields stay;
  - every `TODO.md` line pointing at the old address is rewritten to the new one, in place;
  - undo moves it back under its old number and restores the TODO lines (refused if the old number
    or path was taken meanwhile, with the reason);
  - a `renamed` event is published so open tabs follow (existing mechanism).
- **CLI:** `iss move <address> <workspace/project/repo|me:name>`; prints old → new address.
- **API:** `POST /api/issue/move {address, to, revision}` → the new issue; revision checked like
  other edits.
- **Web:** "Move to repo…" in the row menu (local issues only) and in the editor; a picker of local
  repos grouped by workspace/project, excluding the current one.

### 3. TODO alignment

- Row order: mark, ref, title, checklist progress, tags (left, after the title, truncating), then
  the right-aligned slots priority, due, estimate.
- A slot's width is reserved only if some row in the same heading section uses it; otherwise
  it collapses, so a section without due dates has no empty due column. Within a section, slots
  still line up.

## Constraints

- Existing tests stay green; CLI behaviour unchanged except the new `iss move`; old state files
  load. Warnings are errors in pytest.
- No new dependencies. Checks: pytest, ruff, ty; typecheck, test, build, e2e.
- Screenshots (dark/light): unfolded checklist on TODO and board, move picker, aligned TODO.

## Calls made after the builder check (Claude's calls, for the user to check)

1. **Column across workspaces.** A moved issue keeps its column if the target workspace has a
   column of that name; otherwise it goes to the target's default column. The old column is in
   the log entry, so undo restores it. The move picker says "column: doing → open" when the
   column will change. Priority, due, estimate, tags are kept as they are (local repos have no
   label check).
2. **Undo of a move after later edits** moves the issue back with those edits (a move is about
   place, not content; nothing is lost). It is refused only if the old number or path was taken
   meanwhile, or the issue is gone.
3. **Undo of an edit made before the move** is refused with the reason "moved to <new address>;
   undo the move first", instead of following the move. Older log entries keep naming the
   address they acted on.

## Left to the builder

- The checklist key letter (must not clash; listed in `?`), icons, exact spacing.
- Where the move picker lives in the editor.
- The List column's default visibility (off by default is fine).

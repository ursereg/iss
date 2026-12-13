# Checklists on rows, moving local issues, TODO alignment Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Rows on TODO, Board and List show checklist progress `done/total`, unfold the items and tick them in place; a local issue can be moved to another local repo in one undoable operation (CLI, API, row menu, editor); TODO rows put tags right after the title and collapse unused right slots per heading section.

**Architecture:** One checklist rule, implemented twice: `src/iss/checklist.py` (counts for the compact list, `IssueSummary.checklist`) and `web/src/lib/checklist.ts` (items, tick by line rewrite), both tested against one JSON file of cases. A tick is an ordinary description edit sent with the revision of the `IssueFull` the panel was read from, so the Log, Ctrl+Z, sync and the 409 path are the existing ones. `ops.move_issue` renames the file into the target repo under a fresh number inside a `session`, re-renders the TODO lines that resolve to it, logs a `move` entry (old place in the target, new place in `to_*` fields) and notes the address rename so `renamed` events reach open tabs; `undo` gains a move branch and refuses undos of entries whose issue moved later (Call 3). The web gets one `checklist` action (key `l`) and one keyless `moveRepo` action in the action table, a shared `ChecklistProgress`/`ChecklistPanel` pair and one `MoveRepoPicker`, wired into the three views and the editor.

**Tech Stack:** As on branch `web-app`: Python (pydantic, FastAPI, pytest with `filterwarnings = ["error"]`), `solid-js@^1.9`, `@kobalte/core@^0.13`, `@tanstack/solid-query@^5.90`, `@tanstack/solid-virtual@^3.13` (List only), `markdown-it@^15`, Vitest, Playwright. **No new dependency.**

**Spec:** `docs/superpowers/specs/2026-12-13-checklists-move-align-design.md` (approved), including "Calls made after the builder check" 1–3, which are decided. Background: `docs/superpowers/plans/2026-12-10-web-app-decisions.md` (Stage 1: ops/session/undo/oplog, `renamed`; Usability: action table, row menu host, `cursorOn`).

## Global Constraints

- Branch `web-app`; don't switch branches. Existing tests stay green; every existing test that changes is named in its task with the reason, and again in the decisions section (Task 13).
- **No new dependency**; no change to `package.json` or `pyproject.toml`.
- CLI behaviour unchanged except the new `iss move`; old `state.json` and `oplog.jsonl` files load (new `Target` fields are optional).
- **Checklist rule (both sides, byte-for-byte the same results):** an item is a description line matching `^(\s*)(?:[-*+]|\d{1,9}[.)])\s+\[([ xX])\]\s+(\S.*)$`, not inside a fenced block (opened by a line whose stripped text starts with ```` ``` ```` or `~~~` (3+ of one char); closed by a line whose stripped text is only that char, at least as many) and not an indented code line (indent ≥ 4 columns, no list open, and the previous line blank, an indented code line, or none). Indent width counts a tab to the next multiple of 4. A list opens at any bullet line (`^(\s*)(?:[-*+]|\d{1,9}[.)])(\s|$)`) and closes at a non-blank line with indent 0 that is not a bullet. **Depth** = number of enclosing bullet lines (a stack of bullet indents: pop while top ≥ this indent; depth = stack size; push). **Text** = group 3 with trailing whitespace removed. `checked` = mark is `x` or `X`. Lines are split on `\n` (descriptions are normalised to `\n` by `norm_text`). Progress = `[checked count, item count]`, or null when there are no items.
- **Density:** folded rows keep their height (`var(--row)`); rows without a checklist render no progress element (no shift); no wider fixed columns except the List's optional checklist column, off by default.
- **One source of truth for keys:** the Checklist key and every label come from `ACTIONS` (`web/src/lib/actions.ts`), shown through `keysOf`/`tip`; no key string typed into a component.
- Offline: the e2e network guard (`test` from `web/e2e/helpers.ts`) applies to every new spec.
- e2e: each UI task writes its own spec, touches only the issues and TODO lines assigned in "E2E assignments", restores every file it wrote (saved bytes written back in `finally`/`afterAll`; TODO.md with `writeTodo`), and runs on its own port: `npm run build && E2E_PORT=<port> npx playwright test e2e/<spec>`. The build output is shared by the checkout: parallel tasks run `npm run build` and their e2e one at a time (or each in its own worktree).
- Checks for every **Python** task, at the repo root: `uv run pytest -q` (warnings are errors), `uv run ruff check src tests`, `uv run ruff format --check src tests`, `uv run ty check`. Checks for every **web** task, in `web/`: `npm run typecheck`, `npm test`, `npm run build`, and its own e2e spec.
- Use `uv run --offline pydantic-outline <Model> --depth 3` (e.g. `iss.server.models:IssueSummary`, `iss.oplog:Target`) instead of reading model source to confirm fields.
- Commit only the task's files (`git add <files>`), run pre-commit on staged files only, message as given, ending with the session's attribution line.

## Review Focus

1. **A TODO line whose link is not root-relative** (copied from BOARD.md, so relative to a workspace or project folder): a move must still rewrite it, never leave it dangling (anti-goal). → Task 2 `test_move_rewrites_board_relative_todo_line`.
2. **Tick on a stale list:** the file changed on disk (or another tick landed) after the panel was read; the tick must be refused by revision, the panel reloaded with a message, and the other change kept byte-for-byte. Also a tick whose line is no longer an item (lines shifted) sends nothing. → Task 4 `toggleItem returns null when the line is not an item`; Task 7 `stale tick sends nothing and reloads`; Task 9 e2e `tick after the file changed on disk is refused; the list reloads; the file keeps the other change`.
3. **Checkbox-looking lines that are not items:** inside ``` / ~~~ fences, indented code, blockquotes (`> - [ ] x`), `- [ ]` with no text, `-[ ] x` without the space: never counted, never tickable, and the Python count equals the TS count. → shared cases in Task 1's `tests/fixtures/checklist_cases.json`, run by Task 1 and Task 4.
4. **Moving into a repo folder that does not exist yet** (a local repo with no issues): the folder is created, the number starts above the repo's `next_iid`, and undo leaves the (now empty) folder harmlessly. → Task 2 `test_move_into_repo_without_folder`.
5. **Unfolding in the virtualised List:** the panel must push the following rows down (no overlap, no clipped items), and folding restores 22 px rows. → Task 11 e2e `unfolded panel pushes the next rows down; folding restores the row height`.

---

## File structure

| file | responsibility | task |
|---|---|---|
| `src/iss/checklist.py` (new), `tests/fixtures/checklist_cases.json` (new), `tests/test_checklist.py` (new) | the rule, counts; shared cases | 1 |
| `src/iss/server/models.py` (`IssueSummary.checklist`), `src/iss/server/views.py` (`issue_summary`), `tests/server/test_server_views.py` | compact list field | 1 |
| `src/iss/ops.py` (`move_issue`), `src/iss/oplog.py` (`move` kind, `Target.to_*`), `src/iss/undo.py` (move undo, Call 3), `src/iss/cli.py` (`iss move`), `tests/test_move.py` (new) | move op, undo, CLI | 2 |
| `src/iss/server/models.py` (`MoveRequest`), `src/iss/server/routes/issues.py`, `tests/server/test_server_api_move.py` (new) | `POST /api/issue/move` | 3 |
| `web/src/api/{openapi.json,schema.d.ts}` (generated), `web/src/api/types.ts`, `web/src/api/client.ts`, `web/src/data/cache.ts` (`SUMMARY_KEYS`) + six test fixtures | API types | 3 |
| `web/src/lib/checklist.ts` (new) + test, `web/src/lib/markdown.ts` (`renderInline`) + test | TS rule, tick | 4 |
| `web/src/lib/actions.ts`, `actions.test.ts`, `web/src/lib/rowMenu.ts`, `rowMenu.test.ts`, `web/src/lib/log.ts`, `log.test.ts` | `checklist`/`moveRepo` actions, menu items, Log line | 5 |
| `web/src/views/todo/{TodoRow,TodoView}.tsx`, `todo.css`, `web/src/lib/todo.ts` (`sectionSlots`) + test, `web/e2e/shell.spec.ts`, `web/e2e/todo-align.spec.ts` (new) | TODO alignment | 6 |
| `web/src/data/checklist.ts` (new) + test, `web/src/ui/Checklist.tsx` (new), `web/src/ui/checklist.css` (new) | progress, panel, tick | 7 |
| `web/src/lib/moveTarget.ts` (new) + test, `web/src/ui/quick/MoveRepoPicker.tsx` (new), `web/src/ui/quick/Picker.tsx` (`group`), `web/src/data/mutations.ts` (`moveIssue`), `web/src/data/actions.ts` (`moveTo`) + tests | move picker and write | 8 |
| `web/src/views/todo/{TodoRow,TodoView}.tsx`, `todo.css`, `web/e2e/checklists-todo.spec.ts` (new) | TODO: checklist, move | 9 |
| `web/src/ui/IssueRow.tsx`, `web/src/views/project/BoardMode.tsx`, `board.css`, `web/e2e/checklists-board.spec.ts` (new) | Board: checklist, move | 10 |
| `web/src/views/project/ListMode.tsx`, `list.css`, `web/src/state/listColumns.ts` (new), `web/e2e/checklists-list.spec.ts` (new) | List: checklist, column, move | 11 |
| `web/src/views/issue/EditorActions.tsx`, `editor.css`, `web/e2e/move-editor.spec.ts` (new) | editor Move… | 12 |
| `web/e2e/checklists-screens.spec.ts` (new), `docs/superpowers/plans/2026-12-10-web-app-decisions.md` | screenshots, full run, decisions | 13 |

## Parallel work

| wave | tasks (disjoint files) | after |
|---|---|---|
| 0 | 1 (Python checklist), 2 (Python move), 5 (action table, menu model, Log line), 6 (TODO alignment) | — |
| 1 | 3 (API route + types), 4 (TS rule) | 3 after 1 and 2 (both touch what `gen:api` reads; 3 edits `models.py` after 1); 4 after 1 (reads its JSON cases) |
| 2 | 7 (checklist UI pieces), 8 (move picker pieces) | 7 after 3, 4, 5; 8 after 3, 5 |
| 3 | 9 (TODO), 10 (Board), 11 (List), 12 (Editor) | 9 after 6, 7, 8; 10, 11 after 7, 8; 12 after 8 |
| 4 | 13 (screens, full run, decisions) | all |

Tasks 6 and 9 both edit the TODO view files: different waves. Tasks 1 and 3 both edit `models.py`: different waves.

**E2E assignments** (fixture `web/e2e/serve-fixture.mjs`, **unchanged**; repo keys `work/example/api` (`me:api`), `work/example/web` (`side:web`), `home/misc/mgmt` (`me:mgmt`), all local, both workspaces with the same columns). No fixture issue has a checklist: specs append one to the issue file (these issues have no comments, so the body is the description) and write the saved bytes back at the end. Issues no earlier spec writes: api#13, api#19, web#7, web#8, web#13, mgmt#5.

| spec | task | port | may change (restored) |
|---|---|---|---|
| `todo-align.spec.ts` | 6 | 8911 | nothing |
| `shell.spec.ts` (one test changed) | 6 | 8911 | as before |
| `checklists-todo.spec.ts` | 9 | 8912 | api#13 file; TODO.md heading `## Checklist e2e` with api#13 and mgmt#5; mgmt#5 moved and moved back |
| `checklists-board.spec.ts` | 10 | 8913 | web#13 file; web#7 moved and moved back |
| `checklists-list.spec.ts` | 11 | 8914 | api#19 file |
| `move-editor.spec.ts` | 12 | 8915 | web#8 moved and moved back |
| `checklists-screens.spec.ts` | 13 | full run | api#13, web#13 files and TODO.md (restored; issues folder compared before/after) |

---

### Task 1: Checklist rule and the compact list field (Python, wave 0)

**Files:**
- Create: `src/iss/checklist.py`, `tests/fixtures/checklist_cases.json`, `tests/test_checklist.py`
- Modify: `src/iss/server/models.py` (`IssueSummary`), `src/iss/server/views.py` (`issue_summary`)
- Test: `tests/server/test_server_views.py` (new cases only)

**Interfaces:**
- Produces:
  - `iss.checklist.ChecklistItem` — frozen dataclass `line: int` (0-based index in `text.split("\n")`), `depth: int`, `checked: bool`, `text: str`.
  - `iss.checklist.parse(text: str) -> list[ChecklistItem]` — the rule in Global Constraints.
  - `iss.checklist.progress(text: str) -> tuple[int, int] | None`.
  - `IssueSummary.checklist: tuple[int, int] | None` — required, no default, comment `# [done, total] of the description's task list items; None: none`. `IssueFull` inherits it. JSON: `[1, 3]` or `null`.
  - `tests/fixtures/checklist_cases.json` — a JSON array of `{"name": str, "text": str, "items": [[line, depth, checked, text], ...], "progress": [done, total] | null}`. Task 4 reads it from `web/src/lib/checklist.test.ts`.

- [ ] **Step 1: The shared cases.** Write `tests/fixtures/checklist_cases.json` with these cases (text with `\n` escapes; `items` as `[line, depth, checked, text]`):

| name | text | items | progress |
|---|---|---|---|
| `bullets` | `- [ ] a\n* [x] b\n+ [X] c` | `[0,0,false,"a"]`, `[1,0,true,"b"]`, `[2,0,true,"c"]` | `[2,3]` |
| `ordered` | `1. [ ] one\n2) [x] two` | `[0,0,false,"one"]`, `[1,0,true,"two"]` | `[1,2]` |
| `nested` | `- [ ] top\n  - [x] child\n    - [ ] grandchild\n- [ ] next` | depths 0,1,2,0 | `[1,4]` |
| `under_plain_bullet` | `- plain\n  - [ ] sub` | `[1,1,false,"sub"]` | `[0,1]` |
| `tab_indent` | `- [ ] a\n\t- [x] b` | `[0,0,false,"a"]`, `[1,1,true,"b"]` | `[1,2]` |
| `fenced` | `- [ ] real\n` + "```" + `\n- [ ] code\n` + "```" + `\n~~~~\n- [x] code\n~~~\n- [x] still code\n~~~~\n- [x] after` | `[0,0,false,"real"]`, `[9,0,true,"after"]` (the `~~~` on line 6 is shorter than `~~~~`, so it doesn't close) | `[1,2]` |
| `indented_code` | `text\n\n    - [ ] code\n\n- [ ] item\n\n    - [x] in list` | `[4,0,false,"item"]`, `[6,1,true,"in list"]` | `[1,2]` |
| `not_items` | `> - [ ] quoted\n- [ ]\n-[ ] x\n- [y] x\n- [ ]x\n- [  ] x` | none | `null` |
| `inline_markdown` | `- [ ] see **bold** and [link](https://e.x)  ` | `[0,0,false,"see **bold** and [link](https://e.x)"]` | `[0,1]` |
| `paragraph_closes_list` | `- [ ] a\nPara\n    - [ ] not code: no blank before` | `[0,0,false,"a"]`, `[2,0,false,"not code: no blank before"]` | `[0,2]` |
| `empty` | `` | none | `null` |

  (`nested` items: `[0,0,false,"top"]`, `[1,1,true,"child"]`, `[2,2,false,"grandchild"]`, `[3,0,false,"next"]`. In `paragraph_closes_list`, `Para` closes the list, the 4-space line follows a non-blank line so it is not code, and its depth is 0 because the stack was cleared.)
- [ ] **Step 2: Failing tests.** `tests/test_checklist.py`: `test_shared_case` parametrised over the JSON (ids = `name`): `[[i.line, i.depth, i.checked, i.text] for i in parse(c["text"])] == c["items"]` and `progress(c["text"]) == (tuple(c["progress"]) if c["progress"] else None)`; `test_cases_file_is_shared` (the file is `tests/fixtures/checklist_cases.json` and has ≥ 11 cases, so a rename shows up on both sides). `tests/server/test_server_views.py`: `test_summary_checklist_counts` (write MGMT1's description to `"- [x] a\n- [ ] b"` with `set_description` → `issue_summary(...).checklist == (1, 2)`; MGMT2 → `None`); `test_issue_full_has_checklist` (same file → `issue_full(...).checklist == (1, 2)`).
- [ ] **Step 3:** `uv run pytest -q tests/test_checklist.py tests/server/test_server_views.py` → FAIL (no module `iss.checklist`).
- [ ] **Step 4:** Implement `parse`/`progress` (one pass, the state named in the rule: fence char and length, list open, previous line blank/code, bullet indent stack); `issue_summary` sets `checklist=checklist.progress(r["description"])`. Confirm with `pydantic-outline iss.server.models:IssueSummary`.
- [ ] **Step 5:** All Python checks → pass, no warnings.
- [ ] **Step 6:** Commit `checklists: one rule for task list items; compact issues carry [done, total]`.

---

### Task 2: Move a local issue: operation, undo, CLI (Python, wave 0)

**Files:**
- Modify: `src/iss/oplog.py`, `src/iss/ops.py`, `src/iss/undo.py`, `src/iss/cli.py` (module docstring command list, `cmd_move`, parser)
- Create: `tests/test_move.py`

**Interfaces:**
- Produces:
  - `oplog.OpKind` gains `"move"`. `oplog.Target` gains `to_address: str | None = None`, `to_key: str | None = None`, `to_repo: str | None = None` (move only: where the issue went; `address`/`key`/`repo` are where it was).
  - `ops.move_issue(root_dir: Path, address: str, to: str, *, revision: str | None = None, origin: Origin = "cli", wait: float | None = None, cwd: Path | None = None) -> ItemResult` — `to` as `find_repo` takes it (`workspace/project/repo` or `remote:path` such as `me:notes`). Returns the item at its new path, the new address and the new file revision.
  - Refusals (`Refused`, nothing written or logged): source not local → `"{address} is a GitLab issue: only local issues can be moved"` (also for a GitLab repo's `new-*.md`); target not local → `"{to} is a GitLab repo: issues move only between local repos"`; same repo → `"{address} is already in {repo.key}"`; stale revision → `"{address} changed since revision {rev}; reload it"` (checked in `before_external` and again after list edits, as `edit_issue` does: `"{address} changed outside the app; reload it"`). Unknown repo: `find_repo`'s `UserError("no repo …")`, as `iss new`.
  - The write, inside `session(root_dir, origin, "move", wait=wait, before_external=check_revision)` (no `track_todo`): number = `next_local_iid(root, target)`; column kept if `it.rec["column"] in target.ws.columns.label`, else `target.ws.columns.default` (Call 1); `update_frontmatter(path, {"iid": n, "updated": utc_now()} + column if changed)`; destination `target.dir / f"{n}-{rest}"` where `rest` is the old file name without its `<iid>-` prefix (folder created if missing); every TODO.md line whose link `resolve_link`s to the old key (found **before** the rename, as `delete_issue` finds them) is replaced by `render_line(new_item, root.dir, indent)` (+ `" " + BUBBLE` when the key is in `state.bubbles`); `state.bubbles` renamed; `s.renames[old_key] = new_key` (BOARD.md regen); `note_renames({old_address: new_address})`; report `rep.add(target.key, f"{old} → {new}" + (f", column {a} → {b}" if changed), address=new)`; entry `oplog.new_entry(origin, "move", targets=[Target(address=old, key=old_key, repo=src.key, fields={"column": {"old": a, "new": b}} if changed else {}, to_address=new, to_key=new_key, to_repo=target.key)], addresses=[old, new])`.
  - `undo.UNDOABLE` gains `"move"`. `_plan` gets a `moves: list[_MoveUndo]` part; `_MoveUndo` holds the item at `to_key` (else found by `to_address`), the old path, the old iid, and the column to restore (`fields["column"]["old"]` only when the current column still equals `fields["column"]["new"]`; a later column change is kept).
  - Move undo refusals (Call 2): issue gone → `"{to_address}: no such issue any more"`; old repo not a local repo of the config → `"{address}: repo {repo} is not a local repo any more"`; old path exists → `"{address}: {name} exists again"`; old number taken → `"{address}: number {n} is taken by {names}"` (the texts `_plan_delete` uses). Later edits ride along (Call 2). Writing the undo mirrors the move (front matter `iid`, `updated`, column; rename back; TODO lines re-rendered; bubbles; `s.renames`; `note_renames({to_address: address})`); its undo target swaps the two places.
  - Call 3: `_moved_later(entry, log) -> dict[str, str]` — key → new address for every `move` entry newer than `entry` that no `undo` entry undoes. In `_plan`, a target whose key (for a `move` entry: its `to_key`) is in that map is refused with `"{address}: moved to {new}; undo the move first"` (address = `t.address`, or `t.to_address` for a move). `undo_status` passes its log through, so the Log shows the same reason.
  - CLI: `iss move <address> <to>` (help `"move a local issue to another local repo: iss move me:mgmt#3 work/notes/notes"`); prints `moved {old} → {new}` and, when the column changed, `  column: {a} → {b}`. `address` resolves against `cwd` like `iss delete`.

- [ ] **Step 1: Failing tests** in `tests/test_move.py`. Fixture `two_locals(local_env)`: `lab/workspace.yaml` with `columns: {todo: "status::todo", doing: "status::doing"}` and `lab/proj/project.yaml` with `repos:\n  notes: me:notes\n` (as `test_bulk_column_missing_in_workspace_skipped` builds it); returns `root`.
  - `test_move_keeps_content_and_takes_next_number`: `mgmt#1` "Plan #doing #ops !! [2026-12-20] est:2h" with body `"why\n- [ ] a"` and one filed comment; two notes issues first → `move_issue(root, "me:mgmt#1", "lab/proj/notes")` → `res.address == "me:notes#3"`; `lab/proj/notes/3-plan.md` exists, `work/mgmt/mgmt/1-plan.md` gone; description, comments, title, tags, priority, due, estimate equal; front matter `iid: 3`; `oplog.read(root)[0]` kind `move`, addresses `["me:mgmt#1", "me:notes#3"]`, target `to_key == "lab/proj/notes/3-plan.md"`.
  - `test_move_column_kept_or_default` (Call 1): `doing` stays `doing`; an `on_hold` issue becomes `todo`; the entry's `fields == {"column": {"old": "on_hold", "new": "todo"}}`; report text contains `column on_hold → todo`.
  - `test_move_rewrites_todo_lines`: TODO.md with the issue's root-relative line and a 💬 bubble → after the move the line is `render_line` of the new item with the bubble, other lines byte-identical.
  - `test_move_rewrites_board_relative_todo_line` (Review Focus 1): a line whose link is relative to `work/` (copied from `work/BOARD.md`) → rewritten to the new root-relative link.
  - `test_move_into_repo_without_folder` (Review Focus 4): `lab/proj/notes/` absent → created; number 1 (or above `next_iid`).
  - `test_move_numbers_never_reused`: after move and undo, `new_issue(root, "lab/proj/notes", "x")` gets the number after the moved one.
  - `test_move_by_repo_ref`: `to="me:notes"` works.
  - `test_move_refusals` (parametrised): same repo; a pulled GitLab issue (`a:group/api#1`); a GitLab draft; target `work/example/api`; stale revision → `Refused` with the exact texts above; `no repo x/y/z` → `UserError`. Each: files byte-identical, log unchanged.
  - `test_move_renames_collected`: inside `collect_renames()` → `{"me:mgmt#1": "me:notes#1"}`; the undo of it → `{"me:notes#1": "me:mgmt#1"}`.
  - `test_undo_move_restores_place_number_todo_column` (Calls 1, 2): file back at its old path, byte-identical except `updated`; column back; TODO line back to the old render.
  - `test_undo_move_keeps_later_edits` (Call 2): title edited after the move → undo → old address, new title.
  - `test_undo_move_keeps_later_column_change`: column changed after the move → undo keeps it.
  - `test_undo_move_refused` (parametrised, Call 2): old path recreated; a `1-other.md` taking the number; moved file deleted by hand → exact texts; nothing written.
  - `test_undo_edit_before_move_refused` (Call 3): edit, move, `undo(edit)` → `Refused("me:mgmt#1: moved to me:notes#1; undo the move first")`; `undo_status` gives the same text; after undoing the move, the edit's undo succeeds.
  - `test_undo_move_after_second_move_refused` (Call 3): move A→B, B→C; undo of the first → `"me:notes#1: moved to …; undo the move first"`.
  - `test_old_log_entries_load`: a JSON line of a pre-move `edit` entry (no `to_*`) reads with `to_address is None`.
  - `test_cli_move_prints_old_and_new`: `run("move", "me:mgmt#1", "lab/proj/notes")` → stdout `moved me:mgmt#1 → me:notes#1`, plus the column line in the on_hold case.
- [ ] **Step 2:** `uv run pytest -q tests/test_move.py` → FAIL (`move_issue` missing).
- [ ] **Step 3:** Implement as in Interfaces. Confirm `pydantic-outline iss.oplog:Target`.
- [ ] **Step 4:** All Python checks → pass (the existing undo, ops, local and CLI tests unchanged).
- [ ] **Step 5:** Commit `move: local issue to another local repo, undoable; iss move`.

---

### Task 3: `POST /api/issue/move` and regenerated web types (Python + web, wave 1)

**Files:**
- Modify: `src/iss/server/models.py` (`MoveRequest`), `src/iss/server/routes/issues.py` (`move`)
- Create: `tests/server/test_server_api_move.py`
- Modify (generated): `web/src/api/openapi.json`, `web/src/api/schema.d.ts` (`npm run gen:api` in `web/`)
- Modify: `web/src/api/types.ts` (`MoveRequest` alias; `LogTarget` gains `to_address?`, `to_key?`, `to_repo?: string | null`), `web/src/api/client.ts` (`moveIssue`), `web/src/data/cache.ts` (`SUMMARY_KEYS` gains `"checklist"`)
- Modify (test fixtures): `web/src/data/mutations.test.ts`, `web/src/data/actions.test.ts`, `web/src/data/cache.test.ts`, `web/src/lib/bulk.test.ts`, `web/src/lib/editorDraft.test.ts`, `web/src/views/issue/description.test.ts`

**Interfaces:**
- Consumes: `ops.move_issue` (Task 2), `IssueSummary.checklist` (Task 1).
- Produces:
  - `MoveRequest(BaseModel)`: `address: str`, `to: str`, `revision: str | None = None`.
  - `POST /api/issue/move` → `IssueResponse` (the moved issue, new address and revision, `renamed: {old: new}`), through `ctx.write(lambda: ops.move_issue(ctx.root_dir, req.address, req.to, revision=req.revision, origin="app", wait=math.inf), lambda res: _issue_response(ctx, res))`. Refusals → 409 (app handler), unknown repo → 400.
  - `client.ts`: `export const moveIssue = (req: MoveRequest) => postJson<IssueResponse>("/api/issue/move", req);`
  - `types.ts`: `export type MoveRequest = S["MoveRequest"];` (same style as the other aliases). `IssueSummary["checklist"]` is `[number, number] | null` in the generated type.

- [ ] **Step 1: Failing tests** `tests/server/test_server_api_move.py` (each adds the `lab` workspace and `me:notes` repo of Task 2's fixture to `srv.root`, then `srv.ctx.rescan()`):
  - `test_move_returns_new_issue_and_publishes_rename`: MGMT1 with its revision → 200, `IssueResponse.address == "me:notes#1"`, `renamed == {MGMT1: "me:notes#1"}`; a `renamed` event with the same map; `GET /api/issue?address=me:mgmt#1` → 404; `GET /api/todo` has the Now line with address `me:notes#1`.
  - `test_move_stale_revision_409` (file untouched), `test_move_gitlab_issue_409` (API1), `test_move_unknown_repo_400`.
  - `test_move_logged_and_undoable`: `GET /api/log` newest entry kind `move`, `undoable` true; the undo route → MGMT1 back, `renamed == {"me:notes#1": MGMT1}`.
  - `test_issue_list_has_checklist`: MGMT1 description set to `"- [x] a\n- [ ] b"` → `GET /api/issues` item `checklist == [1, 2]`, others `None`.
- [ ] **Step 2:** `uv run pytest -q tests/server/test_server_api_move.py` → FAIL (404 route).
- [ ] **Step 3:** Implement the model and route. All Python checks → pass.
- [ ] **Step 4:** In `web/`: `npm run gen:api`; add the alias, the client call, `LogTarget` fields and `"checklist"` in `SUMMARY_KEYS` (its compile check fails without it). Add `checklist: null` to the `IssueSummary` fixtures of the six test files listed — **existing test fixtures changed**, reason: the generated type gained a required field; no assertion changes.
- [ ] **Step 5:** `npm run typecheck && npm test && npm run build` → pass.
- [ ] **Step 6:** Commit `api: POST /api/issue/move; compact issues carry checklist; web types regenerated`.

---

### Task 4: Checklist rule and tick in TypeScript (web, wave 1)

**Files:**
- Create: `web/src/lib/checklist.ts`, `web/src/lib/checklist.test.ts`
- Modify: `web/src/lib/markdown.ts` (`renderInline`), `web/src/lib/markdown.test.ts` (new cases only)

**Interfaces:**
- Consumes: `tests/fixtures/checklist_cases.json` (Task 1).
- Produces (`checklist.ts`, pure):
  - `interface ChecklistItem { line: number; depth: number; checked: boolean; text: string }`
  - `parseChecklist(text: string): ChecklistItem[]` — the Global Constraints rule.
  - `checklistProgress(items: ChecklistItem[]): [number, number] | null`
  - `toggleItem(text: string, line: number): string | null` — `null` unless `line` is an item of `parseChecklist(text)`; otherwise the text with only that line's mark changed (`" "` → `"x"`, `"x"`/`"X"` → `" "`), every other byte equal.
  - `checklistFraction(c: [number, number] | null | undefined): number | undefined` — `done / total`, `undefined` for none (List sorting, nulls last).
- Produces (`markdown.ts`): `renderInline(src: string): string` — `md.renderInline` on the same sanitising instance as `renderMarkdown` (raw HTML off, links through `safeLink`, `target="_blank" rel="noopener"`).

- [ ] **Step 1: Failing tests.** `checklist.test.ts`: read the cases with `JSON.parse(readFileSync(new URL("../../../tests/fixtures/checklist_cases.json", import.meta.url), "utf8"))`; `it.each(cases)("shared case %s", …)` asserting `parseChecklist(text).map(i => [i.line, i.depth, i.checked, i.text])` equals `items` and `checklistProgress(...)` equals `progress`. Plus: `toggleItem ticks and unticks only that line` (`"- [ ] a\n  - [X] b\ntext"`, line 1 → `"- [ ] a\n  - [ ] b\ntext"`; line 0 → `"- [x] a\n  - [X] b\ntext"`); `toggleItem returns null when the line is not an item` (line 2, line 9, a line inside a fence); `checklistFraction` (`[1,4]` → 0.25, `null` → undefined). `markdown.test.ts`: `renderInline renders emphasis and safe links without a paragraph` (`"**b** [l](https://e.x)"` → contains `<strong>b</strong>`, `target="_blank"`, no `<p>`); `renderInline drops raw HTML and unsafe links` (`"<img src=x onerror=1> [x](javascript:alert(1))"` → no `<img`, no `javascript:`).
- [ ] **Step 2:** `npm test -- checklist markdown` → FAIL.
- [ ] **Step 3:** Implement.
- [ ] **Step 4:** `npm run typecheck && npm test && npm run build` → pass.
- [ ] **Step 5:** Commit `web: checklist rule and tick (shared cases with Python); inline markdown`.

---

### Task 5: Actions, row menu items and the Log line (web, wave 0)

**Files:**
- Modify: `web/src/lib/actions.ts`, `web/src/lib/actions.test.ts`, `web/src/lib/rowMenu.ts`, `web/src/lib/rowMenu.test.ts` (new cases only), `web/src/lib/log.ts`, `web/src/lib/log.test.ts` (new cases only)

**Interfaces:**
- Produces:
  - `Command` gains `"checklist" | "moveRepo"`.
  - `ACTIONS` gains `{ id: "checklist", commands: ["checklist"], bind: { checklist: k("l") }, keys: "l", label: "Checklist", hint: "checklist", group: "edit", views: ROWS, inHints: false }` (listed in `?`, not on the status line) and `{ id: "moveRepo", commands: ["moveRepo"], bind: {}, keys: "", label: "Move to repo…", hint: "move to repo", group: "edit", views: ISSUE_ROWS, inHints: false, inOverlay: false }`.
  - `RowFacts` gains optional `checklist?: boolean` (the row's issue has items) and `movable?: boolean` (a local issue, and another local repo exists). Views that don't set them get today's menu.
  - `rowItems`: `item("checklist", "checklist")` at the end of the open group when `f.checklist`; `item("moveRepo", "moveRepo")` in the group before the danger group when `f.movable`. Neither in `selectionItems`.
  - `entrySummary` case `"move"`: `` `move ${refOf(addrs[0])} → ${refOf(addrs[1])}` `` (falls back to the default line when `addrs.length < 2`).

- [ ] **Step 1: Failing tests.** `actions.test.ts`: **existing test changed** — the pinned `bindings()` expectation gains `l: "checklist"` in `plain` (reason: one new key; the pin exists to catch unintended changes, this one is intended); new `checklist key is l and listed in the overlay, not the hints` and `Move to repo has no key`. `rowMenu.test.ts`: `checklist and move items only when the facts say so` (board facts with `checklist: true, movable: true` → ids include `checklist` as the last item of the first group and `moveRepo` in the group just before the one holding `delete`; keys column `l` and `""`); the existing pinned board list stays unchanged (facts without the flags). `log.test.ts`: `move entry reads old → new` (addresses `["me:mgmt#5", "me:api#21"]` with a `refOf` that shortens → `"move mgmt#5 → api#21"`).
- [ ] **Step 2:** `npm test -- actions rowMenu log` → FAIL.
- [ ] **Step 3:** Implement.
- [ ] **Step 4:** `npm run typecheck && npm test && npm run build` → pass.
- [ ] **Step 5:** Commit `web: checklist (l) and Move to repo… actions, menu items, Log line for moves`.

---

### Task 6: TODO alignment — tags after the title, slots per section (web, wave 0)

**Files:**
- Modify: `web/src/views/todo/TodoRow.tsx`, `web/src/views/todo/TodoView.tsx`, `web/src/views/todo/todo.css`, `web/src/lib/todo.ts`, `web/src/lib/todo.test.ts` (new cases only), `web/e2e/shell.spec.ts` (one test)
- Create: `web/e2e/todo-align.spec.ts`

**Interfaces:**
- Produces:
  - `web/src/lib/todo.ts`: `type SlotUse = { prio: boolean; due: boolean; est: boolean }`; `sectionSlots(lines: TodoLineView[], secs: Section[]): Map<number, SlotUse>` — line index of every item → its section's use: a slot is used if any item line of the section (issue or plain task) has a value (`priority > 0`, `due`, `est`).
  - `TodoRow` prop `slots: SlotUse` (TodoView passes `sectionSlots(...)` memoised; headings ignore it).
  - Row order: mark, ref, title, `RowMore`, bubble, tags (`span.todo-tags`, no longer a `.todo-slot`: `flex: 0 1 auto; min-width: 0; overflow: hidden`, truncating), a spacer (`span.todo-fill`, `flex: 1 1 0`), then `.todo-slot.todo-prio`, `.todo-due`, `.todo-est`. The title becomes `flex: 0 1 auto` (`.todo-title`), so tags sit right after it. Task 9 inserts the progress between bubble and tags.
  - An unused slot gets class `todo-slot-off` (`width: 0`), still rendered so its field can open; `.todo-slot.todo-slot-off:has(.quick-input)` keeps `width: auto` (opening Due… on a row of a section without dates shows the input).

- [ ] **Step 1: Failing tests.** `todo.test.ts`: `sectionSlots marks a slot used when any item of the section has it` (sections Now: one line with due, one with priority; Someday: tasks without fields → Now `{prio: true, due: true, est: false}`, Someday all false; a plain task with `est` counts). `todo-align.spec.ts` (port 8911, writes nothing): `tags start right after the title` (api#1 row: `tags.left - title.right` < 16 px); `prio, due and est line up within a section` (per heading section, one left and one right edge per used slot); `a section without due dates has no due column` (Someday rows: `.todo-prio`, `.todo-due`, `.todo-est` all width 0); `rows keep their height` (every `.todo-row` height = 22); `Due… on a Someday row opens a visible field and Escape writes nothing` (TODO.md byte-identical).
- [ ] **Step 2: Existing test changed:** `web/e2e/shell.spec.ts` "TODO fields line up in columns" — group rows by the preceding `.todo-heading` and check `todo-prio`, `todo-due`, `todo-est` edges within each section (slots of width 0 skipped); `todo-tags` dropped from the list. Reason: the spec moves tags next to the title and collapses unused slots per section, so "one edge down the whole file" no longer holds; alignment within a section is what the spec keeps.
- [ ] **Step 3:** `npm test -- todo` → FAIL; implement; → PASS.
- [ ] **Step 4:** `npm run typecheck && npm test && npm run build`; `E2E_PORT=8911 npx playwright test e2e/todo-align.spec.ts e2e/shell.spec.ts` → pass.
- [ ] **Step 5:** Commit `web: TODO tags after the title; right slots collapse per section`.

---

### Task 7: Checklist progress, panel and tick (web, wave 2)

**Files:**
- Create: `web/src/data/checklist.ts`, `web/src/data/checklist.test.ts`, `web/src/ui/Checklist.tsx`, `web/src/ui/checklist.css`

**Interfaces:**
- Consumes: `parseChecklist`, `toggleItem` (Task 4); `renderInline` (Task 4); `editIssue` (`data/mutations.ts`); `useIssue` (`data/queries.ts`); `tip`/`keysOf` (Task 5); `IssueSummary.checklist` (Task 3).
- Produces:
  - `tickItem(qc: QueryClient, issue: IssueFull, line: number): Promise<"ok" | "stale" | "error">` — `toggleItem(issue.description, line)`; `null` → invalidate `qk.issue(issue.address)` and return `"stale"` without a request; else `editIssue(qc, { address: issue.address, revision: issue.revision, changes: { description: text }, add_tags: [], remove_tags: [] })`; a 409 → `"stale"` (`editIssue` has already put the current issue in the caches and shown its notice), other errors → `"error"`.
  - `ChecklistProgress(props: { counts: [number, number]; open: boolean; onToggle(): void })` — `button.checklist-progress` with text `` `${done}/${total}` ``, `aria-expanded`, `title={tip("Checklist", "checklist")}`; class `done` when all are checked; height within `var(--row)`; `pointerdown`/`click`/`dblclick` stop propagation (no title edit, no selection, no open).
  - `ChecklistPanel(props: { address: string; onClose(): void })` — reads `useIssue(address)`; renders `div.checklist-panel` (role `group`, label "Checklist") with one `label.checklist-item` per item: `input[type=checkbox]` and a span with `innerHTML={renderInline(text)}`, indented `depth * 1.25em`, each `var(--row)` high; boxes disabled while a tick is in flight; `"stale"` → a one-line `.checklist-note` "changed elsewhere — reloaded, nothing ticked" until the next tick; loading → one "loading…" line; no items any more → "no checklist any more". Escape inside it calls `onClose`.
  - `panelHeight(itemCount: number, row: number): number` — `max(1, itemCount) * row` (List's virtualiser uses it).

- [ ] **Step 1: Failing tests** (`checklist.test.ts`, with the mocked client as `mutations.test.ts` does): `tick sends only that line with the panel's revision` (request body `changes.description` differs from the original in one line; `revision` = the IssueFull's); `stale tick sends nothing and reloads` (line not an item → no request, `qk.issue` invalidated, `"stale"`); `a 409 tick is stale and leaves the current issue in the cache`; `panelHeight`.
- [ ] **Step 2:** `npm test -- data/checklist` → FAIL; implement; → PASS.
- [ ] **Step 3:** `npm run typecheck && npm test && npm run build` → pass (no view uses the components yet).
- [ ] **Step 4:** Commit `web: checklist progress, panel and tick`.

---

### Task 8: Move picker and the move write (web, wave 2)

**Files:**
- Create: `web/src/lib/moveTarget.ts`, `web/src/lib/moveTarget.test.ts`, `web/src/ui/quick/MoveRepoPicker.tsx`
- Modify: `web/src/ui/quick/Picker.tsx` (optional `group`), `web/src/data/mutations.ts` (`moveIssue`), `web/src/data/mutations.test.ts` (new cases only), `web/src/data/actions.ts` (`moveTo`), `web/src/data/actions.test.ts` (new cases only)

**Interfaces:**
- Consumes: `client.moveIssue`, `MoveRequest` (Task 3).
- Produces:
  - `moveChoices(config: ConfigView, from: IssueSummary): MoveChoice[]` with `interface MoveChoice { key: string; label: string; group: string; hint: string }` — every `local` repo of every workspace except `from.repo`, in config order; `label` = repo name, `group` = `workspace/project`, `hint` = `` `column: ${from.column} → ${default}` `` when the target workspace has no column named `from.column` (Call 1), else `""`.
  - `canMove(config: ConfigView, s: IssueSummary): boolean` — `s.local` and `moveChoices(...).length > 0` (views set `RowFacts.movable` from it).
  - `Picker` items gain optional `group?: string`; when set, a dim non-selectable header row is rendered where the group changes (type-ahead still matches label and hint). Existing pickers pass none and render as before.
  - `MoveRepoPicker(props: { config: ConfigView; from: IssueSummary; open: boolean; onPick(key: string): void; onClose(): void })` — placeholder "move to repo", empty "no other local repo".
  - `moveIssue(qc: QueryClient, req: MoveRequest): Promise<Result<IssueResponse>>` — `run(() => api.moveIssue(req), (res) => { setIssueCaches(qc, res); void qc.invalidateQueries({ queryKey: qk.todo }); }, genericError)` (`run` already passes `renamed` to the rename hook, so tabs follow).
  - `moveTo(qc: QueryClient, s: IssueSummary, toKey: string): Promise<boolean>` in `data/actions.ts` — sends `{ address: s.address, to: toKey, revision: s.revision }`; on success `notify(\`moved ${s.short_ref} → ${res.issue.short_ref}\`)`.

- [ ] **Step 1: Failing tests.** `moveTarget.test.ts`: `choices exclude the current repo and GitLab repos, grouped by workspace/project`; `column change noted when the target workspace lacks the column` (`doing` → target default `open` gives `"column: doing → open"`); `canMove false for GitLab issues and when no other local repo exists`. `mutations.test.ts`: `moveIssue drops the old address and adds the new one; todo refetched`. `actions.test.ts`: `moveTo sends the summary revision and says old → new`.
- [ ] **Step 2:** `npm test -- moveTarget mutations actions` → FAIL; implement; → PASS.
- [ ] **Step 3:** `npm run typecheck && npm test && npm run build` → pass.
- [ ] **Step 4:** Commit `web: move picker (local repos by workspace/project) and move write`.

---

### Task 9: TODO — checklist and Move to repo… (web, wave 3)

**Files:**
- Modify: `web/src/views/todo/TodoRow.tsx`, `web/src/views/todo/TodoView.tsx`, `web/src/views/todo/todo.css`
- Create: `web/e2e/checklists-todo.spec.ts`

**Interfaces:**
- Consumes: Tasks 5, 6, 7, 8.
- Produces:
  - `TodoRow` props `unfolded: boolean`, `onChecklist(): void`; renders `ChecklistProgress` between bubble and tags when `props.summary?.checklist` is non-null.
  - `TodoView`: `const [unfolded, setUnfolded] = createSignal<string | null>(null)` (an address; one per view); `ChecklistPanel` rendered right after the unfolded row inside the `<For>`, in a full-width block indented to the title; handlers `checklist` (toggle on the cursor issue row; a row without items → `notify("no checklist on this row")`) and `moveRepo` (opens `MoveRepoPicker` on the cursor row, as `toIssue` opens `RepoPicker`); `escape` folds first when something is unfolded, else does what it does today; the row-menu source sets `checklist: !!summary?.checklist` and `movable: summary ? canMove(config, summary) : false`. A row that disappears folds.

- [ ] **Step 1: Failing e2e** `checklists-todo.spec.ts` (port 8912; `beforeAll`: append `"\n- [ ] first **bold**\n  - [x] nested\n- [ ] third\n` + "```\n- [ ] in code\n```" + `\n"` to api#13's file and put api#13 and mgmt#5 under `## Checklist e2e` with `writeTodo`, each line exactly as `render_line` renders it (copy the line from `work/BOARD.md` / `home/BOARD.md` and make its link root-relative; any other text is read as a list edit); `afterAll`: saved bytes back, TODO restored):
  - `progress shows 1/3 after the title, before the tags; rows keep their height`; rows without a checklist have no `.checklist-progress`.
  - `click on the progress unfolds the items indented; click again, Escape or l folds`; `the row menu's Checklist (l) unfolds`; `one unfolded row per view` (unfolding another row folds the first).
  - `ticking rewrites only that line; the Log shows the edit; Ctrl+Z restores` (file differs from before in one line; Log newest `edit api#13: description`; after Ctrl+Z the description equals the one before the tick — compare the body, not the bytes: a local edit and its undo rewrite `updated:`).
  - `tick after the file changed on disk is refused; the list reloads; the file keeps the other change` (Review Focus 2: write a second line elsewhere in the description after unfolding, tick → `.checklist-note` visible, file has the outside change and no tick).
  - `an editor open on api#13 follows a tick` (open beside, tick in TODO, the editor's description shows `[x] first`).
  - `Move to repo… moves mgmt#5; its TODO line follows; Ctrl+Z moves it back` (picker lists api and web under `work/example`, not mgmt; pick api → TODO line under the heading names the new `api#N` and links `work/example/api/`; Ctrl+Z → line back to `[mgmt#5](home/misc/mgmt/5-…)`, TODO.md equal to what the spec wrote; mgmt#5's file equal except `updated:`).
- [ ] **Step 2:** `npm run build && E2E_PORT=8912 npx playwright test e2e/checklists-todo.spec.ts` → FAIL.
- [ ] **Step 3:** Implement.
- [ ] **Step 4:** `npm run typecheck && npm test && npm run build`; the spec and `e2e/todo-align.spec.ts` on 8912 → pass.
- [ ] **Step 5:** Commit `web: TODO rows show, unfold and tick checklists; Move to repo…`.

---

### Task 10: Board — checklist and Move to repo… (web, wave 3)

**Files:**
- Modify: `web/src/ui/IssueRow.tsx`, `web/src/views/project/BoardMode.tsx`, `web/src/views/project/board.css`
- Create: `web/e2e/checklists-board.spec.ts`

**Interfaces:**
- Consumes: Tasks 5, 7, 8.
- Produces: `IssueRow` props `unfolded?: boolean`, `onChecklist?(): void`; progress right after `RowMore` (before tags) when `s.checklist` is non-null. `BoardMode`: one unfolded address per board tab; `ChecklistPanel` inside the card's `.board-item`, below the `IssueRow`; handlers `checklist`, `moveRepo`, `escape` (folds first) as in Task 9; row-menu facts `checklist`, `movable`; `MoveRepoPicker` anchored on the card. Dragging a card folds it.

- [ ] **Step 1: Failing e2e** `checklists-board.spec.ts` (port 8913; web#13's file gets the same block as Task 9, restored): `card shows 1/3; a folded card is as tall as a card without a checklist`; `click unfolds below the card, inside its column; Escape folds`; `tick from the board writes the line`; `Move to repo… on web#7 moves it to home/misc/mgmt; the board drops it; Ctrl+Z brings it back as web#7`.
- [ ] **Step 2:** `E2E_PORT=8913` run → FAIL; implement; → PASS with `npm run typecheck && npm test && npm run build`, plus `e2e/usability-board.spec.ts` on 8913 (row menu unchanged for cards without the flags).
- [ ] **Step 3:** Commit `web: board cards show, unfold and tick checklists; Move to repo…`.

---

### Task 11: List — checklist, optional column, Move to repo… (web, wave 3)

**Files:**
- Modify: `web/src/views/project/ListMode.tsx`, `web/src/views/project/list.css`
- Create: `web/src/state/listColumns.ts`, `web/e2e/checklists-list.spec.ts`

**Interfaces:**
- Consumes: Tasks 5, 7, 8.
- Produces:
  - `listColumns.ts`: `showChecklistColumn(): boolean` (signal), `setShowChecklistColumn(v: boolean): void`, persisted under `localStorage["iss.list.checklist.v1"]` (`"1"`/absent); default off (Decision 12).
  - `COLS` gains `{ id: "checklist", label: "☑", title: "Checklist done/total" }` after `title`, included only while shown; its `columnDefs` entry `accessorFn: (s) => checklistFraction(s.checklist)`, `sortingFn: "basic"`, `sortUndefined: "last"`. `.list-grid.with-checklist` adds a `4.5em` track after the title track. A `button.list-col-toggle` at the right end of the header row (absolutely positioned, no track) toggles it, title "Show checklist column" / "Hide checklist column".
  - Progress inside the title cell after the title when the column is hidden; in the column when shown (never both).
  - Unfold: `estimateSize: (i) => row + (rows[i].address === unfolded() ? panelHeight(n, row) : 0)`, `virtualizer.measure()` when `unfolded` or its item count changes; the panel renders inside that virtual item below the row. Handlers `checklist`, `moveRepo`, `escape` and menu facts as in Task 9.

- [ ] **Step 1: Failing e2e** `checklists-list.spec.ts` (port 8914; api#19 file gets the block, restored; the column setting cleared in `afterAll`): `progress after the title; the checklist column is hidden by default`; `unfolded panel pushes the next rows down; folding restores the row height` (Review Focus 5: next row's top = row top + 22 + 3 × 22; after folding all rows 22 px); `the column shows done/total and sorts by fraction` (toggle on → api#19 cell `1/3`; sort ascending → rows without a checklist last); `Move to repo… is in the row menu of a local issue`.
- [ ] **Step 2:** `E2E_PORT=8914` run → FAIL; implement; → PASS with `npm run typecheck && npm test && npm run build`, plus `e2e/shell.spec.ts` on 8914 (list rows stay 22 px).
- [ ] **Step 3:** Commit `web: list rows show, unfold and tick checklists; optional checklist column; Move to repo…`.

---

### Task 12: Editor — Move… (web, wave 3)

**Files:**
- Modify: `web/src/views/issue/EditorActions.tsx`, `web/src/views/issue/editor.css`
- Create: `web/e2e/move-editor.spec.ts`

**Interfaces:**
- Consumes: Task 8 (`MoveRepoPicker`, `moveTo`, `canMove`), Task 5 (`moveRepo` command, label).
- Produces: a "Move…" button in `span.ed-actions` between To TODO… and Delete…, shown when `canMove(config, issue)`, `title={tip("Move to repo…", "moveRepo")}`; it opens `MoveRepoPicker` anchored in its own `span.ed-anchor`; `registerCommands(ed.tabId, { moveRepo })` opens it too (row-menu parity). Disabled while the editor has unsaved edits, title "save or discard first" (a move takes the issue's revision; Decision 11). The tab follows the new address through the existing rename path.

- [ ] **Step 1: Failing e2e** `move-editor.spec.ts` (port 8915): open web#8; `Move… lists local repos without web, grouped`; pick `home/misc/mgmt` → the tab's address becomes `me:mgmt#N`, the editor shows the same title and description; Ctrl+Z (global undo) → the tab follows back to `side:web#8`, file at `work/example/web/8-…` again; `Move… is disabled with unsaved edits`.
- [ ] **Step 2:** `E2E_PORT=8915` run → FAIL; implement; → PASS with `npm run typecheck && npm test && npm run build`, plus `e2e/usability-editor.spec.ts` on 8915.
- [ ] **Step 3:** Commit `web: editor Move… to another local repo`.

---

### Task 13: Screenshots, full run, decisions (wave 4)

**Files:**
- Create: `web/e2e/checklists-screens.spec.ts`
- Modify: `docs/superpowers/plans/2026-12-10-web-app-decisions.md` (new section `## Checklists on rows, moving local issues, TODO alignment`)

- [ ] **Step 1:** `checklists-screens.spec.ts`, modelled on `usability-screens.spec.ts` (skip unless `E2E_SCREENS`; fresh layout per theme; `shot(...)` into `checklists-<what>-<theme>.png`; issues folder snapshotted before and compared after): api#13 and web#13 get the Task 9 block, api#13 put on TODO under `## Checklist e2e` (all restored); per theme: `checklists-todo` (TODO with api#13 unfolded), `checklists-board` (work board beside, web#13 unfolded), `checklists-move` (row menu → Move to repo… picker open on a TODO row, nothing picked), `checklists-align` (the whole TODO view folded).
- [ ] **Step 2:** `cd web && E2E_SCREENS=/tmp/iss-screens npx playwright test e2e/checklists-screens.spec.ts` → 8 files; look at each (tags beside titles, no empty right margin in Someday, progress before tags, panel indented, picker grouped).
- [ ] **Step 3: Full run.** `npm run typecheck && npm test && npm run e2e` (every spec, default port) and the four Python checks → all pass; failures reported verbatim and fixed in the task that owns the file.
- [ ] **Step 4:** Decisions section, in the format of "Usability: mouse paths and tag colours": plan and spec paths; Decisions 1–14 in short; the three Calls as built (with the file and test that show each); notes where the build differs from the plan; differences from the spec; known limits; existing tests changed (as listed below, plus any found during the build); the screenshot folder used.
- [ ] **Step 5:** Commit `checklists, move, alignment: screenshots and decisions`.

---

## Decisions

Where the spec leaves a choice ("Left to the builder") or meets the code; each picks the reading closest to the spec's intent (see and tick without opening, move in one undoable action, tighter TODO rows).

1. **The rule is written down once** (Global Constraints) and pinned by one JSON file both suites run, so "the one place the rule is duplicated" cannot drift silently. Depth counts every enclosing bullet (a task under a plain bullet is indented); an item needs text after the box, as GitLab renders it; blockquoted items are not counted.
2. **`IssueSummary.checklist` is required** (`null` when none), so the TS type is `[number, number] | null` and `cache.ts`'s completeness check forces it into `SUMMARY_KEYS`; six test fixtures gain `checklist: null`.
3. **Key `l`** for Checklist: free in the one global key map (`b f l o p q r u v w y z` were free); in `?` and the menu, not on the status line, which is full.
4. **Unfold state is per view tab, one address**; the panel reads the full issue (`useIssue`) when it opens, so ticks carry that revision and the editor's cache is the same entry.
5. **A tick is `editIssue` with only `description`**: Log, Ctrl+Z, sync and the 409 path are the existing ones. On 409 `editIssue` already puts the current issue in the cache (the panel re-renders from it) and shows the server's notice; the panel adds its own line so the refusal is visible where the click was.
6. **List unfold through the virtualiser's size estimate** (row + items × row) instead of an overlay, so the panel pushes rows down as on TODO and Board.
7. **Move re-renders TODO lines itself** (every line that resolves to the issue, found before the rename, as `delete_issue` finds lines), not only through the session's rename map, which handles root-relative links only: a line copied from BOARD.md must not dangle.
8. **Move undo does not replay a TODO diff**: it re-renders the lines that point at the moved issue back, so later TODO edits elsewhere don't block it (Call 2: refused only for a taken number/path or a missing issue).
9. **Log shape:** kind `move`, one target whose `address/key/repo` are the old place and `to_address/to_key/to_repo` the new one (optional fields, old logs load), `addresses = [old, new]` so the issue filter finds it under both. Older entries keep their addresses (Call 3).
10. **Undo restores the old column only if the column is still the one the move set**; a later column change is a later edit and stays (Call 2).
11. **One picker** for row menu and editor, the existing `Picker` with optional group headers; in the editor a "Move…" button beside To TODO… and Delete…, disabled while there are unsaved edits (the move carries the issue's revision; moving under a draft would 409 or orphan it).
12. **List column off by default**, toggled from a header button, remembered in its own localStorage key (not `Settings`, whose tests pin the whole object and whose parser the pre-paint script mirrors).
13. **Collapsed TODO slots stay rendered at width 0**, so Due…/Estimate… on a row of a section without that field still opens its field there.
14. **Unknown target repo is a `UserError` (400)** like `iss new`'s `where`; the other refusals are `Refused` (409).

## Existing tests changed

- `web/src/lib/actions.test.ts` — the pinned `bindings()` map gains `l: "checklist"` (Task 5): one intended new key.
- `web/e2e/shell.spec.ts` "TODO fields line up in columns" — alignment checked within each section for prio/due/est; tags no longer a fixed slot (Task 6): the spec changes the layout this test pinned.
- `web/src/data/{mutations,actions,cache}.test.ts`, `web/src/lib/{bulk,editorDraft}.test.ts`, `web/src/views/issue/description.test.ts` — `IssueSummary` fixtures gain `checklist: null` (Task 3): the generated type gained a required field; no assertion changes.
- No Python test changes.

## Coverage

| spec requirement | task |
|---|---|
| Goal 1 / Checklists: items rule (bullets, `[ ]`/`[x]`/`[X]`, indent, fenced and indented code; GitLab's rule) | 1 (Python), 4 (TS), shared cases |
| Progress `done/total` after the title, before tags: TODO, Board, List; nothing when no items | 3 (data), 7, 9, 10, 11 |
| List optional column "checklist", sortable by fraction | 4 (`checklistFraction`), 11 |
| Unfold: click on progress, row-menu "Checklist" with its key, key on cursor row; fold by Escape/key/click; one per view; folded rows keep height | 5, 7, 9, 10, 11 |
| Tick rewrites only that line; ordinary description edit with the read revision; Log, Ctrl+Z, sync | 4 (`toggleItem`), 7, 9 |
| Refused tick reloads and says so; editor follows | 7, 9 |
| Data: `checklist: [done, total] | null` in the compact list; both sides tested on the same cases | 1, 3, 4 |
| Goal 2 / Move operation under the lock, op-log `move`, undo | 2 |
| Refused: same repo, unknown repo, GitLab side | 2, 3 |
| Target's next number, never reused; content, comments, fields kept | 2 |
| TODO lines rewritten in place | 2 (incl. BOARD-relative links), 9 (browser) |
| Undo: back under old number, TODO restored; refused if number/path taken | 2 |
| `renamed` event; open tabs follow | 2 (`note_renames`), 3, 8, 12 |
| CLI `iss move <address> <workspace/project/repo|me:name>` prints old → new | 2 |
| API `POST /api/issue/move {address, to, revision}` → new issue; revision checked | 3 |
| Web: "Move to repo…" in row menu (local only) and editor; picker grouped, current repo excluded | 5, 8, 9, 10, 11, 12 |
| Goal 3 / Row order: mark, ref, title, progress, tags, then priority, due, estimate | 6, 9 |
| Slot width reserved only if used in the same heading section; aligned within a section | 6 |
| Anti-goal: tick overwriting a changed description | 7, 9 (Review Focus 2) |
| Anti-goal: taller folded rows / layout shift without checklist | 6, 9, 10, 11 |
| Anti-goal: move losing content, dangling TODO lines, reused number | 2 |
| Constraints: existing tests, CLI unchanged except `iss move`, old state/log files load, no warnings | Global Constraints, 2 (`test_old_log_entries_load`), 13 |
| Screenshots dark/light: unfolded checklist on TODO and board, move picker, aligned TODO | 13 |
| **Call 1** column across workspaces (kept if present, else default; picker says "column: a → b"; undo restores) | 2 (`test_move_column_kept_or_default`, `test_undo_move_restores_place_number_todo_column`), 8 (`moveChoices` hint) |
| **Call 2** undo of a move after later edits keeps them; refused only for taken number/path or gone | 2 (`test_undo_move_keeps_later_edits`, `test_undo_move_refused`) |
| **Call 3** undo of an edit made before the move refused "moved to <new address>; undo the move first" | 2 (`test_undo_edit_before_move_refused`, `test_undo_move_after_second_move_refused`) |
| Left to builder: key letter, icons, spacing; editor picker place; List column default | Decisions 3, 11, 12 |

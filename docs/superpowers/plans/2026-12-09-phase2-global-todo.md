# Phase 2: one global TODO.md — Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Replace the per-workspace `TODO.md` with one `TODO.md` at the iss root that spans every workspace and server, keeps the user's headings/order/own lines untouched, fixes links on lines copied from BOARD/INDEX, reports broken links, and treats differing edits to copies of the same issue as a conflict instead of losing one.

**Architecture:** List handling becomes root-wide: one `ingest(root, rep, write)` reads every workspace's `BOARD.md` plus the root `TODO.md`, gathers proposed edits per issue, and applies them (or holds conflicting ones); `regen` per workspace keeps doing BOARD/INDEX, and a new `regen_todo` refreshes the root list. Workspace selection (`iss sync work`) limits only network syncing; list ingest/regen always covers all workspaces, so no edit is ever overwritten unread.

**Tech Stack:** Python 3.9+, `requests`, `pyyaml`, pytest + `tests/fake_gitlab.py`.

**Spec:** `docs/superpowers/specs/2026-12-08-global-list-design.md`, section 3 (global list) and section 5 (plain local tasks). Phase 1 (column/closed, `~~`) is merged; this plan builds on it.

**Run tests with:** `uv run --no-project -q --with requests --with pyyaml --with pytest python -m pytest -q`

## Global Constraints

- The global list is `<root>/TODO.md`. Links in it are root-relative (`work/example/api/1-thing.md`).
- iss never moves, regroups, deletes or rewrites a non-issue line, a heading, or indentation. It rewrites an issue line **in place** only.
- `<workspace>/TODO.md` is no longer generated or read. If one exists, every list run reports `<ws>/TODO.md is no longer used; move its lines to TODO.md` and leaves the file alone.
- List ingest + regen always cover all workspaces, whatever workspaces/remotes a command names (offline, cheap, and the only way a TODO line edit can't be overwritten unread).
- Plain local tasks (lines without an issue link) are never rewritten; `~~` on them means "dropped" and needs no handling.
- Line refs stay `repo#iid` (e.g. `a#3`); the link disambiguates across workspaces.

## Review Focus

1. A TODO line for an issue in a workspace not named on the command line (`iss sync work` with a `lab` issue line edited) must have its edit applied to the issue file, not overwritten. → test in Task 1.
2. The same issue on BOARD.md and in TODO.md with different edits in one run must not silently pick one: conflict, nothing applied, both lines kept as typed. → test in Task 3.
3. A copied line whose relative link matches files in two workspaces must not be guessed. → test in Task 2.
4. Plain lines that look almost like issue lines (`- [ ] see [notes](notes.md)`) must stay untouched when `notes.md` isn't an issue file. → test in Task 2.
5. `sync -n` must still write nothing, including the root TODO.md. → test in Task 1 (extend `test_dry_run_leaves_files_untouched_but_shows_list_edits` to include a root TODO line).

---

### Task 1: Root `TODO.md`, root-wide ingest/regen

**Files:**
- Modify: `iss.py` — `collect` (add `all_items`), `ingest` (l.~938), `regen` (l.~999, drop its TODO.md part), new `regen_todo`, `cmd_sync` (l.~1120), `cmd_status`, `cmd_board`, `cmd_new`, module docstring (l.~9), `cmd_init` message
- Test: `tests/test_iss.py`

**Interfaces:**
- Produces:
  - `all_items(root: Root) -> dict[str, Item]` — `collect` over every workspace.
  - `ingest(root: Root, rep: Report, write: bool = True) -> set[str]` — reads every `ws.dir/"BOARD.md"` and `root.dir/"TODO.md"`; returns the set of held issue keys (empty until Task 3). Heading semantics only on BOARD.md, using that BOARD's workspace; every other rule uses the issue's own workspace (`it.repo.ws`). Line links in TODO.md resolve against `root.dir`.
  - `regen(root: Root, ws: Workspace, renames: dict | None = None, held: frozenset = frozenset())` — BOARD.md + INDEX.md only.
  - `regen_todo(root: Root, renames: dict | None = None, held: frozenset = frozenset())` — creates `TODO.md` with a short header comment if missing; otherwise rewrites issue lines in place via `render_line(it, root.dir, indent)`.
  - `refresh_lists(root: Root, renames: dict | None = None, held: frozenset = frozenset())` — `regen` for every workspace, then `regen_todo`. All commands call this instead of per-workspace `regen`.

- [ ] **Step 1: Write failing tests.** Add a helper fixture extension: a second workspace `lab` (`root/"lab"/workspace.yaml` = `iss.INIT_WORKSPACE`, `root/"lab"/tools/project.yaml` = `repos:\n  cli: b:ops/cli\n`).

```python
def test_global_todo_spans_workspaces(env, capsys):
    root, a, b = env; add_lab(root)
    a.add_issue("group/api", "Api thing", labels=["status::todo"])
    b.add_issue("ops/cli", "Cli thing", labels=["status::todo"])
    run("pull")
    (root / "TODO.md").write_text(
        "# mine\n\n## today\n- [ ] send minutes ! [2026-12-09] #meeting\n"
        "- [x] [api#1](work/example/api/1-api-thing.md) Api thing #todo\n"
        "  - [ ] ~~[cli#1](lab/tools/cli/1-cli-thing.md) Cli thing #todo~~\n")
    run("sync")
    assert a.issue("group/api", 1)["labels"] == ["status::done"]
    assert b.issue("ops/cli", 1)["state"] == "closed"
    t = (root / "TODO.md").read_text()
    assert t.startswith("# mine\n\n## today\n- [ ] send minutes ! [2026-12-09] #meeting\n")
    assert "- [x] [api#1](work/example/api/1-api-thing.md) Api thing #done\n" in t
    assert "  - [ ] ~~[cli#1](lab/tools/cli/1-cli-thing.md) Cli thing #todo~~\n" in t

def test_workspace_todo_is_ignored_and_reported(env, capsys):  # old work/TODO.md: not read, not touched
def test_plain_local_tasks_untouched(env, capsys):             # TODO text byte-identical after `iss board` and `iss sync`
def test_list_edit_in_unselected_workspace_is_kept(env, capsys):
    # `iss sync work` with a `!!` added to the lab issue's TODO line → lab issue file has priority: 2,
    # TODO line still shows `!!`; a later `iss sync lab` pushes priority::medium
```

Extend `test_dry_run_leaves_files_untouched_but_shows_list_edits` with a root `TODO.md` holding an edited issue line; the byte-identical snapshot must still hold.

- [ ] **Step 2: Run** — Expected: the new tests FAIL (root TODO.md not read).
- [ ] **Step 3: Implement** the interfaces above. `cmd_sync`: `ingest(root, rep, write=not dry)`; if not dry `refresh_lists(root)`; network loop unchanged (still limited to selected workspaces/remotes); afterwards `refresh_lists(root, renames)`. `cmd_status`/`cmd_board`/`cmd_new`: `ingest` + `refresh_lists`. `rendered` state: unchanged keys (root-relative issue paths); `regen` keeps owning it.
- [ ] **Step 4: Run** the full suite — Expected: all pass. Port any existing test that wrote `work/TODO.md` (`test_board_and_todo_edits`) to the root `TODO.md` with root-relative links; its assertions otherwise stay.
- [ ] **Step 5: Commit** `git commit -am "lists: one TODO.md at the root across all workspaces"` (+ trailer).

---

### Task 2: Copied lines get their link fixed; broken links reported

**Files:**
- Modify: `iss.py` — new `resolve_link`, used by `ingest` and `regen_todo`
- Test: `tests/test_iss.py`

**Interfaces:**
- Consumes: `all_items` (Task 1).
- Produces: `resolve_link(root: Root, base: Path, link: str, items: dict[str, Item]) -> tuple[str | None, str | None]` returning `(key, problem)`: key = `root.key(base / link)` if that is an item; otherwise try `ws.dir / link` and `ws.dir / project / link` for every workspace/project; exactly one item match → `(key, None)`; none → `(None, "can't find …")`; several → `(None, "matches several issues: …")`. Only called for TODO.md lines (BOARD links are generated).
- `regen_todo` re-renders a resolved line, which rewrites its link root-relative. Unresolved lines are left byte-identical; `ingest` reports each with `TODO.md: <link>: <problem>`.

- [ ] **Step 1: Write failing tests:**

```python
def test_line_copied_from_board_gets_root_link_and_edits_apply(env, capsys):
    # TODO.md gets "- [ ] [api#1](example/api/1-thing.md) Thing #backlog !!" (BOARD-relative)
    # after `iss sync -r a`: link is work/example/api/1-thing.md and priority::medium pushed
def test_line_copied_from_index_gets_root_link(env, capsys):     # link "api/1-thing.md"
def test_ambiguous_copied_link_is_reported_not_guessed(env, capsys):
    # lab workspace also has example/api (add_lab variant); TODO line "(example/api/1-thing.md)"
    # → report contains "matches several", line unchanged, nothing pushed
def test_missing_link_reported_and_plain_md_links_untouched(env, capsys):
    # "- [ ] [x#9](nope/9-x.md) Gone" → report "can't find", line unchanged
    # "- [ ] see [notes](notes.md)" → not issue-shaped (LINE_RE needs the link right after the
    #   checkbox): byte-identical afterwards, no report
    # "- [ ] [notes](notes.md) read these" with an existing non-issue notes.md → issue-shaped but not an
    #   issue: reported "can't find", byte-identical afterwards
```

- [ ] **Step 2: Run** — Expected: FAIL.
- [ ] **Step 3: Implement** `resolve_link`; use it in `ingest` (for TODO.md) and `regen_todo`.
- [ ] **Step 4: Run** full suite — Expected: all pass.
- [ ] **Step 5: Commit** `git commit -am "lists: fix links of copied lines, report broken ones"` (+ trailer).

---

### Task 3: Copies of one issue edited differently = conflict, nothing lost

**Files:**
- Modify: `iss.py` — `ingest` becomes gather-then-apply; `regen` and `regen_todo` honour `held`
- Test: `tests/test_iss.py`

**Interfaces:**
- Consumes: Task 1 signatures (`held` parameters already exist).
- Produces: `ingest` gathers `{key: [(doc, update_dict)]}` over all lines first. Per key: all non-empty updates equal → apply once (report once per doc as today); differing → apply none, report `<key>: edited differently in <docs>; nothing applied, make the copies agree`, add key to the returned `held` set. `regen`/`regen_todo` keep held keys' lines **byte-identical** (BOARD: the raw line stays under the heading it is under now) and do not update `state["rendered"][key]`, so the conflict is re-detected until the copies agree.

- [ ] **Step 1: Write failing tests:**

```python
def test_two_todo_copies_edited_differently_conflict(env, capsys):
    # TODO has the same issue line twice; one gets "!!", the other "!!!"; `iss sync -r a`
    # → "edited differently" in output, GitLab labels unchanged, both lines still as typed;
    # then make both "!!!" → next sync pushes priority::high
def test_same_edit_on_two_copies_applies_once(env, capsys):      # both "!!" → priority::medium, no conflict text
def test_board_and_todo_copies_conflict_keeps_board_line(env, capsys):
    # BOARD line moved under "## doing", TODO copy marked "[x]" → conflict;
    # BOARD.md still has the moved line under "## doing" verbatim; nothing pushed
```

- [ ] **Step 2: Run** — Expected: FAIL.
- [ ] **Step 3: Implement** as specified above.
- [ ] **Step 4: Run** full suite — Expected: all pass.
- [ ] **Step 5: Commit** `git commit -am "lists: differing edits to copies are a conflict, not a coin toss"` (+ trailer).

---

### Task 4: Docs + live check

**Files:**
- Modify: `README.md` (layout tree, "Where to edit" → TODO.md paragraph, commands table `iss board` text), `iss.py` argparse help for `board`
- No new tests (docs); run the suite.

- [ ] **Step 1: README/help:** TODO.md now lives at the root, spans all workspaces, copy lines from any BOARD/INDEX (links get fixed), local tasks are plain lines in the same format, copies of one issue must agree, per-workspace TODO.md is ignored.
- [ ] **Step 2: Run** the suite — Expected: all pass. Commit `git commit -am "README: global TODO.md"` (+ trailer).
- [ ] **Step 3: Live check in `try/`** (git-ignored, against `test-iss1`): write `try/TODO.md` with a heading, a plain local task, a line copied verbatim from `try/test/BOARD.md` with `!!` added, and a line copied from `try/test/iss1/INDEX.md` crossed out. `iss sync`. Verify with `python3 /tmp/claude-1000/s/205057129624/scratchpad/gl.py GET /projects/test-iss1%2Ftest-iss-a/issues/<iid> - state,labels`: priority label pushed, crossed-out issue closed; TODO.md links root-relative, plain task and heading unchanged; second `iss sync` → `nothing to do`. Report results.

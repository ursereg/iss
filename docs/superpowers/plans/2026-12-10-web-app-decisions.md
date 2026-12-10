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

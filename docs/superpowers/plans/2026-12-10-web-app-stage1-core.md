# Web app stage 1: core (local remotes, addresses, operations, lock, log) Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Everything in Part 1 of the web app design: local remotes, issue addresses, an operations layer that returns data (with the CLI printed on top of it, plus `iss delete`), a write lock, and an append-only operation log with undo. Nothing from Part 2: no server, no FastAPI, no web code, no `iss serve`.

**Architecture:** The work in `cli.py`'s `cmd_*` moves into operation functions that take the issues folder (`root_dir: Path`), load a fresh `Root` under the lock, and return dataclasses. One `session()` context manager gives every writing operation the same order (lock, `Root`, apply changes made outside an operation and log them as `external`, the write, `refresh_lists`, save state, append the log entry, unlock). The CLI only parses arguments, calls an operation and prints its `Report`, so its output stays byte for byte the same. Stage 2 calls the same functions from a worker thread (progress callback on `sync`, `wait=math.inf` to queue behind the lock).

**Tech Stack:** Python 3.12, pydantic 2, pyyaml, requests; stdlib `fcntl`, `hashlib`, `difflib`, `uuid`; pytest with `tests/fake_gitlab.py` (never a real server or token).

**Spec:** `docs/superpowers/specs/2026-12-10-web-app-design.md`, Part 1 (sections 1.1 to 1.4) and the Part 1 line of "Testing". Lines marked **(call)** there are decided.

## Global Constraints

- Python 3.12; no new runtime dependency (web extras are stage 2).
- The CLI's output and behaviour don't change except where the design says so: `iss check` lists local remotes, `iss status` mentions repos mapped more than once, `iss delete <address>` is new, comment filing and numbering for local repos, the lock wait message. Every message existing tests look for stays the same text.
- All 156 existing tests keep passing. Changed existing tests: only `tests/test_state.py::test_state_legacy_roundtrip` (Task 7, why given there). Task 1 moves the `env` fixture and helpers out of `tests/test_iss.py` without changing any test function.
- Tests use only the fake GitLab (`tests/fake_gitlab.py`); never a real server or token.
- Key terms: address `<remote>:<path>#<iid>`, `#new-<stem after "new-">` for an issue not yet created in GitLab, suffix `@<workspace>/<project>/<repo name>` only when that `remote:path` is mapped more than once. Short form `<repo name>#<iid>`, `<project>/<name>#<iid>` when two repos share a name.
- The file-path key (`root.key(path)`, e.g. `work/example/api/1-fix.md`) stays the internal key of `state.json` and the lists. No state migration.
- Log: `.sync/oplog.jsonl`, one JSON object per line, last 5000 kept. Origins `app`, `cli`, `sync`, `external`. Kinds `edit`, `bulk`, `new`, `close`, `todo`, `sync-push`, `sync-pull`, `conflict`, `skipped`, plus `delete` and `undo` (see Decisions).
- Lock: `.sync/lock`, held by every writing operation; the CLI waits `lock.LOCK_WAIT = 5.0` seconds, then says who holds it. Dry runs and read-only operations don't take it.
- Checks for every task (run in this order; all must pass before the commit):
  - `uv run pytest -q tests/<the task's test file>.py` first, then the full `uv run pytest -q` (about 2 minutes);
  - `uv run ruff check <changed files>` and `uv run ruff format --check <changed files>`;
  - `uv run ty check`.
- Commit only the task's files (`git add <files>`); run pre-commit on staged files only. Messages as given per task, ending with the attribution line the session gives.

## Review Focus

1. **A lock that outlives its holder.** An operation that raises (a `Refused` edit, a bad config, Ctrl-C) or a process killed with SIGKILL must not leave the folder locked: the next command must get the lock at once. → Task 3 `test_lock_released_after_exception`, `test_lock_released_when_holder_killed`.
2. **Hand-written issue files.** A file made by hand without the `<!-- iss:comments -->` / `<!-- iss:new-comment -->` markers, or with CRLF line ends, must take a description edit, a new comment or a filed comment without losing any other byte. → Task 4 `test_field_edit_on_file_without_markers`, `test_set_description_keeps_crlf_elsewhere`.
3. **TODO.md byte for byte.** A todo operation, a delete or an undo must change only the lines it is about: other headings (`#`, `###`), blank lines, trailing spaces, plain markdown links and the order stay. → Task 8 `test_transforms_touch_only_their_lines`, Task 19 `test_todo_op_keeps_other_lines`.
4. **Dry runs write nothing new.** `iss sync -n` / `iss pull -n` must not create `.sync/lock`, append to the log, file a local comment or number a hand-made local file. → Task 15 `test_dry_run_takes_no_lock_and_logs_nothing`, Task 17 `test_dry_run_files_no_local_comment`.
5. **Undo after the editor moved on.** An app/CLI edit of a title, then a hand edit of the same title in the editor: undo must refuse and name the field, and must not write anything else (all or none). → Task 21 `test_undo_refuses_when_field_moved_on`, Task 22 `test_bulk_undo_all_or_none`.

---

## Parallel work

Tasks touch these files; tasks in one wave touch disjoint files and can run at the same time.

| wave | tasks | after |
|---|---|---|
| 0 | 1 | — |
| A | 2, 3, 4, 5, 6, 7, 8 (all disjoint) | 1 |
| B | 9 | 7 |
| C | 10 | 2, 9 |
| D | 11 | 3, 6, 10 |
| E | 12 → 13 → 14 (ops.py chain); 15 → 16 (remote_ops.py chain, may run beside 13); 19 (todo.py, after 17 for `next_local_iid`, beside 18, 20–21 where files allow); 21 (undo.py, beside 14–19, after 13) | 11 |
| F | 17 (after 14, 16) → 18; 20 (after 14, 19); 22 (after 12, 14, 19, 20, 21) | |
| G | 23 | all |

12 and 14 touch `cli.py` like 15 and 16, so 12 → 14 and 15 → 16 must not overlap with each other: run 12, then 13 beside 15, then 14 beside 16.

---

### Task 1: Shared test fixtures

**Files:**
- Modify: `tests/conftest.py` (add the `env` fixture, unchanged)
- Create: `tests/helpers.py` (`run`, `issue_file`, `fm_edit`, `set_remote`, `todo_lines`, `section` moved verbatim)
- Modify: `tests/test_iss.py:1-52` and the helper definitions at `:1009`, `:1090`, `:1192` (delete them, `from helpers import ...`)

**Interfaces:**
- Produces: fixture `env -> (root: Path, a: FakeGitLab, b: FakeGitLab)` usable from any test file; `helpers.run(*args)`, `helpers.issue_file(root, repo, iid)`, `helpers.fm_edit(path, **kw)`, `helpers.set_remote(root, name, extra)`, `helpers.todo_lines(root)`, `helpers.section(root, heading)`.

- [ ] **Step 1:** Move the code; no test function body changes. `pythonpath = ["tests"]` already makes `helpers` importable.
- [ ] **Step 2:** Run `uv run pytest -q` → `156 passed`. Ruff/ty on `tests/conftest.py tests/helpers.py tests/test_iss.py`.
- [ ] **Step 3:** Commit `tests: share env fixture and helpers across test files`.

---

### Task 2: Report entries with kind and address

**Files:**
- Modify: `src/iss/report.py`
- Test: `tests/test_report.py` (new)

**Interfaces:**
- Produces:
  - `Kind = Literal["info", "warning", "refused", "conflict"]`
  - `@dataclass(frozen=True) class Entry: where: str; msg: str; kind: Kind = "info"; address: str | None = None`; `Entry.as_dict() -> dict[str, str | None]`
  - `Report.entries: list[Entry]`; `Report.add(where, msg, kind: Kind = "info", address: str | None = None)`; `Report.lines` becomes a read-only property `list[tuple[str, str]]` (existing test helper `inbox()` unpacks it); `Report.extend(other: Report)`; `Report.as_dicts() -> list[dict]`; `Report.show()` prints exactly as now.

- [ ] **Step 1: Failing tests** `test_show_prints_same_text` (two wheres, three lines: output `"\nw1\n  a\n  b\n\nw2\n  c\n"`; empty report prints `"nothing to do\n"`), `test_entries_keep_kind_and_address` (`rep.add("w", "m", "conflict", "a:g/api#1")` → `rep.entries[0] == Entry("w", "m", "conflict", "a:g/api#1")`, `rep.lines == [("w", "m")]`), `test_extend_and_as_dicts`.
- [ ] **Step 2:** `uv run pytest -q tests/test_report.py` → FAIL (no `Entry`).
- [ ] **Step 3:** Implement in `src/iss/report.py`.
- [ ] **Step 4:** Checks (Global Constraints) → PASS.
- [ ] **Step 5:** Commit `report: entries carry a kind and an issue address`.

---

### Task 3: Write lock

**Files:**
- Create: `src/iss/lock.py`
- Test: `tests/test_lock.py`

**Interfaces:**
- Produces:
  - `LOCK_WAIT: float = 5.0` (read at call time, so tests monkeypatch it)
  - `class LockHeld(UserError)` (from `iss.errors`)
  - `@contextmanager def hold(root_dir: Path, holder: str, wait: float | None = None) -> Iterator[None]` — `wait=None` means `LOCK_WAIT`; `math.inf` blocks until free (stage 2 queues edits this way).
  - `def holder_info(root_dir: Path) -> str | None`

Approach: `fcntl.flock(fd, LOCK_EX | LOCK_NB)` on `.sync/lock`, retried every 0.1 s until `wait` runs out. The kernel drops the lock when the process dies, so there are no stale locks. Once acquired, truncate the file and write one JSON line `{"holder", "pid", "since"}` (since = local time `HH:MM:SS`); truncate it again before unlocking. Create `.sync/` and `.sync/.gitignore` containing `lock\n` if missing, so `git_commit` never commits the lock file. Timeout message (CLI prints it as `iss: …`, exit 2): `another iss is writing in this folder ({holder}, pid {pid}, since {since}); waited {wait:g}s, try again`. Not re-entrant: an operation never takes it twice.

- [ ] **Step 1: Failing tests**
  - `test_second_holder_waits_then_fails`: inside `with hold(d, "cli sync")`, `hold(d, "app edit", wait=0.2)` raises `LockHeld` whose text contains `cli sync` and `waited 0.2s` (flock locks are per open file, so this works in one process).
  - `test_lock_free_after_release`: two `with hold(...)` blocks in a row succeed; `holder_info(d) is None` afterwards.
  - `test_lock_released_after_exception`: `with hold(...): raise ValueError` → a following `hold(d, "x", wait=0)` succeeds.
  - `test_lock_released_when_holder_killed`: start `subprocess.Popen([sys.executable, "-c", "<hold and sleep 30>"])`, wait until `holder_info(d)` is set, `proc.kill()`, `proc.wait()`, then `hold(d, "x", wait=1)` succeeds.
  - `test_lock_file_ignored_by_git`: after one `hold`, `(d/".sync/.gitignore").read_text() == "lock\n"`.
- [ ] **Step 2:** `uv run pytest -q tests/test_lock.py` → FAIL.
- [ ] **Step 3:** Implement `src/iss/lock.py`.
- [ ] **Step 4:** Checks → PASS.
- [ ] **Step 5:** Commit `lock: one writer at a time in an issues folder`.

---

### Task 4: Field-level edit and revision

**Files:**
- Modify: `src/iss/issuefile.py` (after `update_frontmatter`, line ~299)
- Test: `tests/test_issuefile.py`

**Interfaces:**
- Produces:
  - `def revision(path: Path) -> str` — first 16 hex digits of `sha256(path.read_bytes())`.
  - `def set_description(path: Path, text: str) -> None` — replaces the body from the end of the front matter up to the first of `MARK_COMMENTS`, `MARK_NEW` or the end with `"\n" + text + "\n\n"` (just `"\n" + text + "\n"` when no marker follows). Front matter bytes are not re-dumped.
  - `def set_new_comment(path: Path, text: str) -> None` — replaces what follows the `## New comment` heading line after `MARK_NEW` with `"\n" + text + "\n"` (`"\n"` when empty), as `render_issue` writes it; appends `"\n" + MARK_NEW + "\n## New comment\n\n" + text + "\n"` when the marker is missing.
  - `def append_comment(path: Path, author: str, when: str, body: str) -> None` — inserts `f"\n### @{author} · {when[:16].replace('T', ' ')}\n\n{body}\n"` before `"\n" + MARK_NEW` (or at the end), drops a `\n_none_\n` placeholder in the comments section, adds `MARK_COMMENTS` + `## Comments` first if missing. Same format as `render_issue`'s notes.
  - All three keep every byte outside the replaced part, including `\r\n` elsewhere.

- [ ] **Step 1: Failing tests**
  - `test_set_description_keeps_rest`: a file from `render_issue` with one note and a waiting comment; `set_description(p, "new\ntext")` → `parse_body` gives `("new\ntext", <old comment>)`, front matter and everything from `MARK_COMMENTS` on are byte-identical.
  - `test_set_new_comment_roundtrip`: set, then clear; `read_local(p, ws).new_comment` is the text, then `""`; description unchanged.
  - `test_append_comment_replaces_none`: file with `_none_` → after `append_comment(p, "max", "2026-12-10T09:30:00+00:00", "done")` the comments part is `\n### @max · 2026-12-10 09:30\n\ndone\n` and `_none_` is gone; a second append keeps the first.
  - `test_field_edit_on_file_without_markers`: `---\ntitle: X\n---\nbody only\n` → `set_description`, `set_new_comment`, `append_comment` each keep the others' text (check with `parse_body`).
  - `test_set_description_keeps_crlf_elsewhere`: comments part written with `\r\n` stays byte-identical.
  - `test_revision_changes_with_bytes`: same bytes same revision; one byte changed → different; 16 hex chars.
- [ ] **Step 2:** `uv run pytest -q tests/test_issuefile.py` → FAIL.
- [ ] **Step 3:** Implement.
- [ ] **Step 4:** Checks → PASS.
- [ ] **Step 5:** Commit `issuefile: revision and field-level edits of description and comments`.

---

### Task 5: Text patches that undo cleanly or refuse

**Files:**
- Create: `src/iss/textpatch.py`
- Test: `tests/test_textpatch.py`

**Interfaces:**
- Produces:
  - `Hunk = dict` with keys `start: int` (0-based line in the old text), `old: list[str]`, `new: list[str]` (lines with their line ends, two lines of context included) — plain JSON for the log.
  - `def make_patch(before: str, after: str, context: int = 2) -> list[dict]` (from `difflib.SequenceMatcher(...).get_grouped_opcodes(context)`; `[]` when equal)
  - `def apply_patch(text: str, patch: list[dict], reverse: bool = False) -> str | None` — each hunk must match exactly at its position shifted by the earlier hunks' size change; if not there, at its single occurrence in the text; else the whole patch fails with `None`. Lines split with `keepends=True`, so bytes round-trip.

- [ ] **Step 1: Failing tests** `test_patch_roundtrip` (`apply_patch(after, make_patch(before, after), reverse=True) == before` and forward gives `after`, including a last line without `\n`), `test_reverse_after_lines_added_above` (insert 3 lines at the top of `after`; reverse still applies and keeps them), `test_reverse_refuses_when_changed_lines_moved_on` (edit a line inside the hunk → `None`), `test_ambiguous_context_refuses` (hunk not at its place and present twice → `None`), `test_equal_texts_empty_patch`.
- [ ] **Step 2:** `uv run pytest -q tests/test_textpatch.py` → FAIL.
- [ ] **Step 3:** Implement.
- [ ] **Step 4:** Checks → PASS.
- [ ] **Step 5:** Commit `textpatch: line patches that apply exactly or not at all`.

---

### Task 6: Operation log store

**Files:**
- Create: `src/iss/oplog.py`
- Modify: `src/iss/layout.py:ignore_lines` (add `"/.sync/oplog.jsonl"`)
- Test: `tests/test_oplog.py`

**Interfaces:**
- Produces:
  - `Origin = Literal["app", "cli", "sync", "external"]`
  - `OpKind = Literal["edit", "bulk", "new", "close", "todo", "delete", "undo", "sync-push", "sync-pull", "conflict", "skipped"]`
  - `class Target(BaseModel)`: `address: str`, `key: str` (file-path key), `repo: str` (repo key), `fields: dict[str, dict[str, Any]] = {}` (`{"old": v, "new": v}`; description: `{"diff": list[Hunk], "old_hash": str, "new_hash": str}`), `content: str | None = None` (delete), `revision: str | None = None` (new: the file's revision after creating it), `comment_filed: bool = False`.
  - `class OpEntry(BaseModel)` (`extra="ignore"`): `id: str`, `time: str` (UTC ISO, seconds), `origin: Origin`, `kind: OpKind`, `addresses: list[str] = []`, `targets: list[Target] = []`, `todo_diff: list[dict] | None = None`, `report: list[dict] = []` (`Entry.as_dict()`), `undoes: str | None = None`.
  - `KEEP = 5000`; `def new_entry(origin: Origin, kind: OpKind, **kw) -> OpEntry` (id `uuid4().hex[:12]`; `addresses` filled from targets when not given); `def append(root_dir: Path, entry: OpEntry) -> None` (appends one line; when the file has more than `KEEP + 500` lines, rewrites it via a temp file + `os.replace` keeping the last `KEEP`); `def read(root_dir: Path, limit: int | None = None, before: str | None = None) -> list[OpEntry]` (newest first; `before` = an entry id to page from; a line that doesn't parse is skipped); `def get(root_dir: Path, entry_id: str) -> OpEntry | None`.

- [ ] **Step 1: Failing tests** `test_append_and_read_newest_first`, `test_page_with_before`, `test_trim_keeps_last_5000` (monkeypatch `KEEP = 10`, append 600 → 10 ≤ count ≤ 510, newest kept, `read()[0]` is the last appended), `test_bad_line_skipped`, `test_addresses_from_targets`, `test_oplog_ignored_under_ignore_synced` (with `env`: `ignore_synced: true`, `run("board")` → `"/.sync/oplog.jsonl\n"` in `.gitignore`).
- [ ] **Step 2:** `uv run pytest -q tests/test_oplog.py` → FAIL.
- [ ] **Step 3:** Implement.
- [ ] **Step 4:** Checks → PASS (the existing `.gitignore` tests only check other lines).
- [ ] **Step 5:** Commit `oplog: append-only operation log, last 5000 kept`.

---

### Task 7: Local remotes in the config

**Files:**
- Modify: `src/iss/config.py` (`Remote`, `Repo`, `Root.__init__`), `src/iss/state.py` (`RepoState`)
- Modify: `docs/config.md` (regenerate: `uv run python -m iss.schema > docs/config.md`)
- Modify: `tests/conftest.py` (add `local_env`), `tests/test_config.py`, `tests/test_state.py`

**Interfaces:**
- Produces:
  - `Remote.local: bool = False` ("A remote with no server: issues live only in these files."); `Remote.url: str | None = None`.
  - `Remote._check` (after): if `local`, any of `url, token_env, token_cmd, token, timeout, readonly, new_labels, inbox, watch_groups, inbox_workspace` in `self.model_fields_set` → `ValueError(f"{', '.join(keys)}: not used by a local remote (only username is)")`. If not local and `url is None` → raise `ValidationError.from_exception_data("Remote", [InitErrorDetails(type="missing", loc=("url",), input={})])` so the message stays `iss.yaml: remotes.work.url: Field required` (checked: pydantic re-locates it under `remotes.work.url`; the existing `test_error_names_file_and_key` passes unchanged).
  - `Remote.comment_author() -> str`: `self.username or getpass.getuser()`.
  - `Repo.local: bool = False`, set in `Root.__init__` and `Root.apply_groups` from `self.remotes[spec.remote].local`.
  - `Root.__init__`: a `groups:` entry on a local remote → `UserError(f"{pfile}: group {spec.path}: remote {spec.remote} is local; local remotes have no groups")`; two repos with the same local `remote:path` → `UserError(f"{pfile}: repo {rname}: {ref} is already the repo {other.key}; a local repo's path must be unique")`.
  - `RepoState.next_iid: int | None = Field(None, description="Local repos: the number the next new issue gets.")`
  - Fixture `local_env(env)`: appends `  me: {local: true, username: max}\n` to `iss.yaml`, writes `work/mgmt/project.yaml` = `repos:\n  mgmt: me:mgmt\n`; yields `(root, a, b)`.

- [ ] **Step 1: Failing tests** in `tests/test_config.py`: `test_local_remote_loads` (`me: {local: true}` + repo `me:mgmt` → `repo.local` and `root.remotes["me"].url is None`), `test_local_remote_refuses_server_keys` (each of `token_env: T`, `readonly: true`, `new_labels: project`, `inbox: {assigned: server}`, `watch_groups: [g]`, `inbox_workspace: w`, `url: http://x` → `UserError` naming the key), `test_local_remote_username_default` (no username → `comment_author() == getpass.getuser()`), `test_groups_on_local_remote_refused`, `test_local_path_unique` (same `me:mgmt` in two projects → error; the same GitLab `work:group/api` in two projects stays allowed), `test_gitlab_remote_still_needs_url` (message `remotes.work.url: Field required`).
- [ ] **Step 2: Change existing test** `tests/test_state.py::test_state_legacy_roundtrip`: its expected dump becomes `{**LEGACY, "groups": {}, "repos": {"work/example/api": {**LEGACY["repos"]["work/example/api"], "next_iid": None}}}`. Why: the design keeps the next local number in the repo's state, and this test pins the exact dump of every repo entry ("keys added since come back empty"); the new key comes back as `null`, which is the test's own rule.
- [ ] **Step 3:** `uv run pytest -q tests/test_config.py tests/test_state.py` → FAIL.
- [ ] **Step 4:** Implement; regenerate `docs/config.md`.
- [ ] **Step 5:** Checks → PASS (`test_config_docs_up_to_date` included).
- [ ] **Step 6:** Commit `config: local remotes (local: true), next local issue number in repo state`.

---

### Task 8: TODO.md structure and line transforms

**Files:**
- Create: `src/iss/todo.py` (pure functions only in this task; no `Root`, no writing)
- Test: `tests/test_todo.py`

**Interfaces:**
- Consumes: `iss.lists.parse_line`, `META_RE`.
- Produces:
  - `TODO_HEAD_RE = re.compile(r"^##\s+(.+?)\s*$")` (TODO headings are the user's, several words allowed; `#` and `###` lines are "other").
  - `@dataclass class TodoLine: index: int; kind: Literal["heading", "issue", "task", "other"]; text: str; heading: str | None` (section it is in; for a heading line, its own name)`; parsed: dict | None; key: str | None = None; address: str | None = None` (key/address filled by Task 19).
  - `def parse_todo(text: str) -> list[TodoLine]`
  - `def parse_task(line: str) -> dict | None` — `^(\s*)- \[(.)\] (.*)$` lines that `parse_line` doesn't take; keys `indent, mark, title, struck, tags, priority, due, est` with `parse_line`'s rules for `~~` and trailing meta.
  - `def render_task(t: dict) -> str` — `{indent}- [{mark}] {~~}{title} #tags !… [due] est:x{~~}`.
  - `def insert_line(lines: list[str], heading: str | None, new: str) -> list[str]` — end of the section, before its trailing blank lines (as `inbox.insert_under` does); `heading=None` → end of the file. Unknown heading → `ValueError("no heading “x” in TODO.md")`.
  - `def move_line(lines, i: int, *, before: int | None = None, heading: str | None = None) -> list[str]` (exactly one of `before`, `heading`; `before == len(lines)` = end of file)
  - `def remove_line(lines, i: int) -> list[str]`
  - `def add_heading(lines, name: str, before: str | None = None) -> list[str]` (end of file after one blank line, or right before heading `before` with a blank line after; duplicate name → `ValueError`)
  - `def rename_heading(lines, name: str, new: str) -> list[str]`; `def remove_heading(lines, name: str) -> list[str]` (removes the heading line and one blank line right after it; its lines join the section above). A name that is on several headings → `ValueError("several headings named …")`.
  - Every transform raises `ValueError` with a message for people on a bad index or wrong line kind (`move_line`/`remove_line` take issue and task lines only).

- [ ] **Step 1: Failing tests** `test_parse_todo_kinds` (title, `## inbox`, issue line, task line, `### note`, blank, `[a](x.md)` plain link → kinds and headings right), `test_task_roundtrip` (`render_task(parse_task(l)) == l` for canonical lines such as `- [/] send minutes #meeting ! [2026-12-09] est:1h`; `parse_task("- [ ] send minutes ! [2026-12-09] #meeting")` gives title `send minutes`, tags `["meeting"]`, priority 1, due `2026-12-09`), `test_struck_task`, `test_insert_line_end_of_section_before_blanks`, `test_move_line_before_and_to_heading`, `test_remove_line`, `test_heading_add_rename_remove`, `test_duplicate_heading_refused`, `test_bad_index_or_kind_refused`, `test_transforms_touch_only_their_lines` (a file with trailing spaces, `###`, plain links: every transform's result differs from the input only at the lines it is about — compare with `difflib.ndiff`).
- [ ] **Step 2:** `uv run pytest -q tests/test_todo.py` → FAIL.
- [ ] **Step 3:** Implement.
- [ ] **Step 4:** Checks → PASS.
- [ ] **Step 5:** Commit `todo: TODO.md structure and line transforms`.

---

### Task 9: Issue addresses

**Files:**
- Create: `src/iss/address.py`
- Modify: `src/iss/config.py` (`Root` helpers)
- Test: `tests/test_address.py`

**Interfaces:**
- Consumes: `Root`, `Repo` (Task 7), `lists.Item`, `lists.all_items`.
- Produces in `address.py` (imports `lists.Item` only under `TYPE_CHECKING`; callers pass `items`):
  - `@dataclass class Resolved: key: str | None; address: str | None; candidates: list[str]; problem: str | None`
  - `def repo_address(root: Root, repo: Repo, ident: int | str) -> str` — `f"{repo.ref}#{ident}"`, plus `f"@{repo.key}"` when `repo.ref` is in `root.mapped_more_than_once()` (repo key is `<workspace>/<project>/<name>`).
  - `def key_address(root: Root, key: str, iid: int | None = None) -> str | None` — repo found by the key's folder; ident = `iid`, else the stem's leading number, else `new-<stem after "new-">`. Works for a file that no longer exists (sync renames, deletes).
  - `def item_address(root: Root, it: Item) -> str`
  - `def short_ref(root: Root, it: Item) -> str` — `api#12`; `platform/api#12` when another repo has the same name; `#new-<stem>` ident for new issues.
  - `def resolve(root: Root, text: str, items: Mapping[str, Item], cwd: Path | None = None) -> Resolved` — accepts: a full address (with or without `@suffix`); the short forms above and `<repo key>#<iid>`, when unique; a file path (absolute, relative to `cwd`, or relative to the root); a GitLab URL `<remote url>/<path>/-/issues/<iid>` or `/-/work_items/<iid>` (query/fragment ignored) of a non-local remote. A bare address that fits several mappings returns `key=None` and `candidates` = their suffixed addresses, `problem="fits several repos; use one of the addresses with @"`. Nothing found → `problem="no issue <text>"`.
- Produces on `Root` (design: "two helpers on Root"; they delegate to `address.py` with a function-level import, as `config` must not import `lists`):
  - `Root.mapped_more_than_once() -> dict[str, list[Repo]]` (ref → its non-catch-all repos, only refs with two or more)
  - `Root.address_of(it: Item) -> str`
  - `Root.resolve(text: str, cwd: Path | None = None) -> Resolved`

- [ ] **Step 1: Failing tests** (with `env`, after `a.add_issue` + `run("pull", "-r", "a")`; `local_env` where noted)
  - `test_address_of_issue_and_new_issue`: `a:group/api#1`; after `run("new", "work/example/api", "Write docs")` → `a:group/api#new-write-docs`.
  - `test_local_address`: (`local_env`, a hand-written `work/mgmt/mgmt/2-x.md` with `iid: 2`) → `me:mgmt#2`.
  - `test_address_suffix_only_when_mapped_twice`: add `work/other/project.yaml` with `repos:\n  api2: a:group/api\n` and pull → `a:group/api#1@work/example/api` and `…@work/other/api2`; `resolve("a:group/api#1")` → `key is None`, both in `candidates`; `resolve("a:group/api#1@work/other/api2")` → that file's key.
  - `test_resolve_short_path_and_url`: `api#1`, `example/api#1`, `work/example/api#1`, `work/example/api/1-thing.md`, the absolute path, `f"{a.url}/group/api/-/issues/1"` and `…/-/work_items/1?x=1` all give the same key.
  - `test_short_form_ambiguous_names`: two repos named `api` in projects `example` and `other` → `short_ref` gives `example/api#1`; `resolve("api#1")` → candidates, no key.
  - `test_resolve_unknown`: `a:group/api#99` → `problem == "no issue a:group/api#99"`.
  - `test_key_address_of_missing_file`: `key_address(root, "work/example/api/new-gone.md") == "a:group/api#new-gone"`.
- [ ] **Step 2:** `uv run pytest -q tests/test_address.py` → FAIL.
- [ ] **Step 3:** Implement.
- [ ] **Step 4:** Checks → PASS.
- [ ] **Step 5:** Commit `address: <remote>:<path>#<iid> addresses and resolver`.

---

### Task 10: Kinds and addresses on existing report lines

**Files:**
- Modify: `src/iss/sync.py`, `src/iss/lists.py`, `src/iss/labels.py` (`LabelGate.admit(names, what, address=None)`), `src/iss/inbox.py`, `src/iss/layout.py`
- Test: `tests/test_report.py` (add)

**Interfaces:**
- Consumes: `Report.add(..., kind, address)` (Task 2), `address.repo_address`, `key_address`, `Root.address_of` (Task 9).
- Produces: report entries with these kinds (message text unchanged everywhere):

| kind | call sites |
|---|---|
| `conflict` | `sync.sync_issue` "⚠ unresolved conflict", "⚠ conflict in …" |
| `refused` | `labels.LabelGate.admit` refusals (lines 50, 59, 64); `sync.sync_repo` "not created while its list copies disagree"; `lists.ingest` "no column for [m]; left as is", "edited differently …; nothing applied" |
| `warning` | every other line starting with `✗` or "can't" in `sync.py` (`refresh_groups`, `sync_repo` unreadable/can't fetch, `inbox_server.refused`, "needs username:"); `labels.LabelGate.__init__` lines 27–34; `lists.ingest` old workspace TODO.md, link problems, "~~ doesn't wrap", tag problems; `lists.warn_unknown_tags`; `layout.report_unmapped` (both) |
| `info` | the rest |

  Address set on: every `#{iid}:` line in `sync.py` (`repo_address(root, repo, iid)`), the three new-file lines of `sync_repo` and `create_issue`'s line (new address after creation), `lists.ingest` lines naming an issue, `warn_unknown_tags`, `inbox.apply_inbox` lines. `sync_issue` and `create_issue` already get `root`; `LabelGate.admit` gets `address` from its callers.

- [ ] **Step 1: Failing tests** `test_sync_conflict_entry_has_kind_and_address` (env: conflicting title edit as in `test_three_way_merge_and_conflict`, then run `sync_repo(Root(root), GitLab("a", r.remotes["a"]), repo, True, False, rep, {})` directly with a `Report` the test holds → an entry with `kind == "conflict"`, `address == "a:group/api#1"`), `test_refused_label_entry` (policy refuse, unknown tag → `kind == "refused"`, address set), `test_list_edit_entries_have_addresses` (`ingest` after a BOARD edit → `address == "a:group/api#1"`).
- [ ] **Step 2:** `uv run pytest -q tests/test_report.py` → FAIL.
- [ ] **Step 3:** Implement.
- [ ] **Step 4:** Checks → PASS (full suite proves the texts are unchanged).
- [ ] **Step 5:** Commit `report: kinds and addresses on sync, list and label messages`.

---

### Task 11: Session, external changes, status and refresh operations

**Files:**
- Create: `src/iss/session.py`, `src/iss/ops.py`
- Modify: `src/iss/lists.py` (`ingest(..., applied=None)`, new `repo_of`, `item_at`), `src/iss/errors.py` (`Refused`), `src/iss/cli.py` (`cmd_status`, `cmd_board`)
- Test: `tests/test_ops.py`

**Interfaces:**
- Consumes: `lock.hold` (3), `oplog` (6), `Report` (2), addresses (9).
- Produces:
  - `errors.Refused(UserError)` — an operation refused for a reason people can read; the CLI prints `iss: <reason>`, exit 2.
  - `lists.ingest(root, rep, write=True, applied: dict[str, dict[str, tuple[Any, Any]]] | None = None) -> set[str]` — when given, `applied[key] = {field: (value in the file before, new value)}` for every proposal written (estimate as seconds via `parse_dur`). Return value and messages unchanged.
  - `lists.repo_of(root, path: Path) -> Repo | None`; `lists.item_at(root, path: Path) -> Item | None`.
  - `session.Origin = Literal["cli", "app"]`
  - `@dataclass class External: held: set[str]; targets: list[Target]; renames: dict[str, str]`
  - `def apply_external(root: Root, rep: Report, write: bool = True) -> External` — this task: `ingest` with `applied`; targets = one per applied key with `fields` old/new. (Task 17 adds local comment filing and numbering.)
  - `class Session`: `root: Root`, `rep: Report`, `origin: Origin`, `held: frozenset[str]`, `renames: dict[str, str]`, `entry: OpEntry | None` (set by the operation), `todo_before: str | None`.
  - `@contextmanager def session(root_dir: Path, origin: Origin, what: str, *, wait: float | None = None, rep: Report | None = None, track_todo: bool = False) -> Iterator[Session]` — order: `lock.hold(root_dir, f"{origin} {what}", wait)`; `Root(root_dir)` (fresh, under the lock); `apply_external`; if it changed anything, append an entry `origin="external", kind="edit"` with its targets and report entries right away; if `track_todo`: `refresh_lists` and keep `TODO.md`'s text as `todo_before`; yield; then `refresh_lists(root, renames, held)`; with `track_todo` and an entry: `entry.todo_diff = make_patch(todo_before, todo_after)` when they differ; `root.save_state()`; append `entry`; unlock. On `Refused` the steps after `yield` still run (files may hold applied list edits) and the exception is re-raised; on any other exception only the lock is released.
  - `ops.py`:
    - `@dataclass class OpResult: report: Report; entry_id: str | None = None`
    - `@dataclass class ChangedIssue: address: str; key: str; fields: dict[str, tuple[Any, Any]]` (base value, file value; description as `(None, None)`)
    - `@dataclass class StatusResult(OpResult): changed: list[ChangedIssue]; conflicts: list[str]; waiting_comments: list[str]; new_issues: list[str]; unmapped: list[str]; unknown_tags: list[tuple[str, str]]; never_synced: list[str]; mapped_twice: dict[str, list[str]]` (address lists; `unmapped` folder paths relative to root; `mapped_twice` ref → repo keys)
    - `def status(root_dir: Path, workspaces: list[str] | None = None, *, origin: Origin = "cli", wait: float | None = None) -> StatusResult` — `cmd_status`'s body, building the same report lines in the same order, plus, after `report_unmapped`, one line per ref mapped more than once: `rep.add(ref, f"mapped more than once ({', '.join(keys)}); their copies can differ", "warning")`.
    - `def refresh(root_dir: Path, workspaces: list[str] | None = None, *, origin: Origin = "cli", wait: float | None = None) -> OpResult` — `cmd_board`'s body ("Apply list edits").
    - `def unpushed_fields(root: Root, it: Item) -> list[str]` — `[]` for a local repo; all of `FIELDS` for a new issue (no iid); else `changed_fields(it.rec, base)` with the issue's `.sync/base/<repo>/<iid>.json` (add `issuefile.load_base_one(root, repo, iid) -> dict | None`).
  - `cli.cmd_status(args)`: `ops.status(find_root(), args.workspace).report.show()`; `cmd_board` the same with `ops.refresh`.

- [ ] **Step 1: Failing tests**
  - `test_status_returns_data` (env: pull, edit title in file, add a `new-*.md` via `run("new", …)`, a waiting comment) → `changed[0].fields["title"] == ("Thing", "Changed")`, `waiting_comments == ["a:group/api#1"]`, `new_issues == ["a:group/api#new-…"]`, and `capsys` output of `run("status")` still contains `#1: modified (title: 'Thing' → 'Changed')`.
  - `test_status_mentions_repo_mapped_twice` (second mapping as in Task 9 → `"mapped more than once"` in the output, `mapped_twice["a:group/api"]` has both keys).
  - `test_list_edit_logged_as_external` (BOARD line gets `!!`, `run("board")` → `oplog.read(root)[0]`: `origin == "external"`, `kind == "edit"`, `targets[0].address == "a:group/api#1"`, `fields["priority"] == {"old": 0, "new": 2}`); a second `run("board")` adds no entry.
  - `test_cli_waits_for_lock_then_says_who` (monkeypatch `lock.LOCK_WAIT = 0.2`; inside `lock.hold(root, "app sync")`, `main(["board"]) == 2` and stderr contains `app sync`).
  - `test_refused_op_still_refreshes_and_unlocks` (an op body raising `Refused` inside `session()` after a pending BOARD edit: the edit is in the issue file, `state.rendered` updated, the lock is free).
- [ ] **Step 2:** `uv run pytest -q tests/test_ops.py` → FAIL.
- [ ] **Step 3:** Implement.
- [ ] **Step 4:** Checks → PASS.
- [ ] **Step 5:** Commit `ops: session (lock, external edits, refresh, log); status and board on top`.

---

### Task 12: New issue operation

**Files:**
- Modify: `src/iss/ops.py`, `src/iss/cli.py` (`cmd_new`)
- Test: `tests/test_ops.py`

**Interfaces:**
- Consumes: `session`, `oplog.Target`, `issuefile.revision`.
- Produces:
  - `@dataclass class ItemResult(OpResult): item: Item | None = None; address: str = ""; revision: str = ""`
  - `def find_repo(root: Root, where: str) -> Repo` — `workspace/project/repo` (as today, same `UserError` texts `where must be workspace/project/repo`, `no repo …`) or a repo ref `remote:path` mapped once.
  - `def parse_new_line(ws: Workspace, words: list[str], known: dict[str, str], rep: Report, where: str) -> IssueRecord` — the word loop of `cmd_new`, unchanged.
  - `def new_issue(root_dir: Path, where: str, line: str, *, body: str = "", origin: Origin = "cli", wait: float | None = None) -> ItemResult` — parses with a `Root` loaded before the lock into a `Report` handed to `session(rep=…)`, so the tag problems print before the list-edit lines, as today. Writes the `new-<slug>.md` file as `cmd_new` does; log entry `kind="new"` with one target (`address`, `key`, `repo`, `revision` of the written file).
  - `cmd_new`: `res = ops.new_issue(find_root(), args.where, " ".join([args.title, *(args.extra or [])]), body=args.body or "")`; `if res.report.lines: res.report.show()`; same `created … (pushed to GitLab on next `iss sync`)` line.

- [ ] **Step 1: Failing tests** `test_new_issue_returns_item_and_logs` (`res.address == "a:group/api#new-write-docs"`, `res.item.rec["priority"] == 1`, `oplog.read(root)[0].kind == "new"`, target revision equals `revision(file)`), `test_new_issue_by_repo_ref` (`where="a:group/api"`).
- [ ] **Step 2:** `uv run pytest -q tests/test_ops.py` → FAIL.
- [ ] **Step 3:** Implement.
- [ ] **Step 4:** Checks → PASS (`test_new_issue_and_link_rename`, `test_new_keeps_unsynced_board_edits`, `test_new_with_priority_label_tag_reports_it` guard the CLI).
- [ ] **Step 5:** Commit `ops: new issue returns the item; iss new on top`.

---

### Task 13: Edit operation (field changes, revision, new comment)

**Files:**
- Modify: `src/iss/ops.py`
- Test: `tests/test_ops.py`

**Interfaces:**
- Consumes: `set_description`, `set_new_comment`, `append_comment`, `revision` (4), `make_patch` (5), `Root.resolve` (9), `tag_label`, `label_names` (lists), `norm_due`, `parse_dur`, `fmt_dur` (util).
- Produces:
  - `EDITABLE = ("title", "description", "column", "closed", "tags", "priority", "due", "estimate")`
  - `@dataclass class ChangeSet: fields: dict[str, Any] = {}; add_tags: list[str] = []; remove_tags: list[str] = []; todo_heading: str | None = None; todo_remove: bool = False; delete: bool = False` (the last three are used by Task 20)
  - `def check_changes(root: Root, it: Item, change: ChangeSet, known: dict[str, str]) -> dict[str, Any]` — the new values of the fields that actually change, normalised; raises `Refused` with the reason: open conflict (`it.conflict`) → `"{address}: conflict open; resolve it first"`; unknown field; empty title; column not in the workspace (`"workspace {ws} has no column {c}"`); priority not 0–3; bad due (`norm_due`'s message); estimate: `int` = seconds, `str` = `parse_dur`; tags normalised with `norm_tags`, each through `tag_label` (a priority or column label is refused with its message). Local repos: no other tag check (none exists offline anyway).
  - `def write_changes(root: Root, it: Item, new: dict[str, Any]) -> Target` — front matter fields through `update_frontmatter` (estimate written as `fmt_dur`), description through `set_description`; on a local repo also front matter `updated` = now (UTC ISO). Returns the target with `fields` old/new; description as `{"diff": make_patch(old, new), "old_hash", "new_hash"}` (`sha256` of the text, 16 hex).
  - `@dataclass class EditResult(ItemResult)` (no extra fields)
  - `def edit_issue(root_dir: Path, address: str, changes: Mapping[str, Any], *, add_tags: Sequence[str] = (), remove_tags: Sequence[str] = (), new_comment: str | None = None, revision: str | None = None, origin: Origin = "cli", wait: float | None = None) -> EditResult` — resolve (candidates or not found → `Refused` with the resolver's problem); `revision` given and `!= issuefile.revision(path)` (checked before the external changes are applied) → `Refused(f"{address} changed since revision {revision}; reload it")`; `check_changes`; `write_changes`; `new_comment`: GitLab repo → `set_new_comment` (logged as field `new_comment` old/new); local repo → `append_comment(path, rc.comment_author(), now, text)`, `target.comment_filed = True`. Kind `close` when the only field is `closed`, else `edit`; no change at all → no entry. Returns the re-read item, its address and new revision.

- [ ] **Step 1: Failing tests**
  - `test_edit_fields_and_log` (title, tags add `x`, priority 2 → file has them, log entry `kind == "edit"`, `fields["title"] == {"old": "Thing", "new": "New"}`; `iss sync -r a` then pushes them).
  - `test_edit_description_keeps_comments` (issue with a remote comment; edit description → the `## Comments` part byte-identical; log has `diff` and hashes).
  - `test_edit_refused_on_stale_revision` (take `res.revision`, change the file by hand, edit with the old revision → `Refused` mentioning `changed since`; file unchanged).
  - `test_edit_refusals` (column `nonsense`; priority 5; due `tomorrow`; tag `priority::high`; issue with `conflict:` key → `Refused` each, nothing written, no log entry).
  - `test_close_is_its_own_kind` (`{"closed": True}` → kind `close`).
  - `test_new_comment_waits_for_sync` (GitLab issue: `read_local(...).new_comment == "hi"`; `iss sync -r a` posts it).
  - `test_unpushed_fields_derived` (after edit: `unpushed_fields == ["title"]`; after `iss sync -r a`: `[]`).
- [ ] **Step 2:** `uv run pytest -q tests/test_ops.py` → FAIL.
- [ ] **Step 3:** Implement.
- [ ] **Step 4:** Checks → PASS.
- [ ] **Step 5:** Commit `ops: field-level issue edit with revision check`.

---

### Task 14: Delete operation and `iss delete`

**Files:**
- Modify: `src/iss/ops.py`, `src/iss/cli.py` (new subcommand)
- Test: `tests/test_ops.py`

**Interfaces:**
- Consumes: `todo.parse_todo`, `todo.remove_line` (8), `lists.resolve_link`, `session(track_todo=True)`.
- Produces:
  - `def delete_issue(root_dir: Path, address: str, *, origin: Origin = "cli", wait: float | None = None) -> OpResult` — allowed for a local repo's issue or a file without `iid` (new, not yet in GitLab); anything else → `Refused(f"{address} is a GitLab issue: close it instead (GitLab issues are never deleted)")`. Removes every TODO.md line whose link resolves to the issue (bottom to top), then the file; drops the key from `state.bubbles`. Log entry `kind="delete"`, target with `content` (the file's text) and the TODO diff (session). Report: `rep.add(repo.key, f"deleted {name}", address=…)`, and `rep.add("TODO.md", f"removed {n} line(s) linking to it")` when n > 0.
  - CLI: `iss delete <address>` (help: `delete a local issue, or a new one not yet created in GitLab`) → `ops.delete_issue(find_root(), args.address).report.show()`.

- [ ] **Step 1: Failing tests** `test_delete_new_issue_and_its_todo_line` (new issue copied into TODO.md with another line and a heading around it → after `run("delete", "a:group/api#new-write-docs")` the file is gone, TODO.md equals the old text minus that one line, BOARD.md no longer lists it; log entry has `content` and `todo_diff`), `test_delete_gitlab_issue_refused` (`main(["delete", "a:group/api#1"]) == 2`, message contains `close it instead`, file still there), `test_delete_ambiguous_address_lists_candidates`.
- [ ] **Step 2:** `uv run pytest -q tests/test_ops.py` → FAIL.
- [ ] **Step 3:** Implement.
- [ ] **Step 4:** Checks → PASS.
- [ ] **Step 5:** Commit `ops: delete local and not-yet-created issues; iss delete`.

---

### Task 15: Sync and pull operation with progress

**Files:**
- Create: `src/iss/remote_ops.py`
- Modify: `src/iss/cli.py` (`cmd_sync`)
- Test: `tests/test_remote_ops.py`

**Interfaces:**
- Consumes: `session.apply_external`, `lock.hold`, `oplog`, `key_address`.
- Produces:
  - `@dataclass(frozen=True) class Progress: phase: Literal["remote", "repo", "inbox", "finish"]; remote: str | None = None; repo: str | None = None; done: int = 0; total: int = 0` (`total` = mirrored repos selected for this run, counted before the first remote; `done` = repos finished)
  - `@dataclass class SyncResult(OpResult): renames: dict[str, str]` (old address → new address, from the key renames via `key_address`)
  - `def sync(root_dir: Path, *, push: bool, workspaces: list[str] | None = None, remotes: list[str] | None = None, dry_run: bool = False, new_labels: LabelPolicy | None = None, all_closed: bool = False, progress: Callable[[Progress], None] | None = None, origin: Origin = "cli", wait: float | None = None) -> SyncResult` — `cmd_sync`'s body moved over unchanged in behaviour; `ingest(...)` replaced by `apply_external(root, rep, write=not dry_run)` (its renames go into the first `refresh_lists`). Not dry: holds the lock for the whole run, appends the `external` entry if any, then at the end one entry `kind="sync-push"` (push) or `"sync-pull"`, `origin=origin`, `report=rep.as_dicts()`, addresses = the report entries' addresses; plus one entry `origin="sync", kind="conflict"` per report entry of kind `conflict`, and one `origin="sync", kind="skipped"` per remote skipped (unreachable, token problem) and per report entry of kind `refused` with an address. Dry run: no lock, no log, no file written (as now).
  - `cmd_sync(args, push)`: calls `remote_ops.sync(find_root(), push=push, workspaces=args.workspace, remotes=args.remote, dry_run=args.dry_run, new_labels=getattr(args, "new_labels", None), all_closed=args.all_closed).report.show()`.

- [ ] **Step 1: Failing tests** `test_sync_reports_progress` (two repos on `a` and `b`; collected phases include `("repo", "a", "work/example/api")`, `("repo", "b", "work/example/infra")`, last is `finish` with `done == total == 2`, the `hidden` remote gives a `remote` event and then a `skipped` log entry), `test_sync_logs_push_and_conflict` (local title edit + conflicting remote edit on another issue → entries `sync-push` with the report and `conflict` with `addresses == ["a:group/api#2"]`), `test_sync_returns_renames_as_addresses` (new issue created → `renames == {"a:group/api#new-write-docs": "a:group/api#1"}`), `test_dry_run_takes_no_lock_and_logs_nothing` (`.sync/lock` and `.sync/oplog.jsonl` don't exist after `run("sync", "-n")` on a fresh pull of a folder that never had them — delete them first), `test_pull_logged_as_sync_pull`.
- [ ] **Step 2:** `uv run pytest -q tests/test_remote_ops.py` → FAIL.
- [ ] **Step 3:** Implement.
- [ ] **Step 4:** Checks → PASS (the sync tests in `test_iss.py` guard the output).
- [ ] **Step 5:** Commit `ops: sync/pull operation with progress callback and log entries`.

---

### Task 16: Check, labels and boards as data

**Files:**
- Modify: `src/iss/remote_ops.py`, `src/iss/cli.py` (`cmd_check`, `cmd_labels`, `cmd_boards`)
- Test: `tests/test_remote_ops.py`

**Interfaces:**
- Produces:
  - `@dataclass class RemoteCheck: name: str; url: str | None; local: bool; ok: bool; version: str | None; error: str | None; username: str | None`
  - `def check(root_dir: Path) -> list[RemoteCheck]` — CLI prints the same lines as today from it.
  - `@dataclass class RepoLabels: repo: str; missing: list[str]; project_only: list[str]; created: list[str]`
  - `@dataclass class LabelsResult(OpResult): repos: list[RepoLabels]`
  - `def labels(root_dir: Path, workspaces: list[str] | None = None, remotes: list[str] | None = None, create_group: bool = False) -> LabelsResult` — same report lines; writes no file, takes no lock.
  - `@dataclass class BoardInfo: name: str; id: int | None; scope: list[str]; other_lists: int; columns: dict[str, str | None]; default_column: str; unmarked: list[str]`
  - `@dataclass class BoardsResult: kind: str; path: str; boards: list[BoardInfo]`
  - `def boards(root_dir: Path, path: str, remote: str | None = None) -> BoardsResult` — reads only `iss.yaml`, as now; `column_name` moves here. The CLI prints the same text (open column line with its comment first, labels via `json.dumps`).

- [ ] **Step 1: Failing tests** `test_check_as_data` (`a` ok with version, `hidden` not ok with error), `test_labels_as_data` (missing labels listed per repo), `test_boards_as_data` (the board fixture of `test_boards_command_and_custom_labels` → `columns == {"open": None, "to_do": "To Do", "in_progress": "In Progress"}`, `default_column == "open"`).
- [ ] **Step 2:** `uv run pytest -q tests/test_remote_ops.py` → FAIL.
- [ ] **Step 3:** Implement.
- [ ] **Step 4:** Checks → PASS (`test_boards_command_and_custom_labels`, `test_labels_command_lists_and_creates`, `test_check_says_username_missing` guard the text).
- [ ] **Step 5:** Commit `ops: check, labels and boards return data; CLI prints it`.

---

### Task 17: Local repos I: numbers and comments without a server

**Files:**
- Modify: `src/iss/ops.py` (`new_issue`), `src/iss/session.py` (`apply_external`), `src/iss/remote_ops.py` (pass the renames), `src/iss/cli.py` (`cmd_new` message)
- Test: `tests/test_local.py` (new)

**Interfaces:**
- Consumes: `RepoState.next_iid`, `Remote.comment_author` (7), `append_comment`, `set_new_comment`, `update_frontmatter` (4).
- Produces:
  - `ops.next_local_iid(root: Root, repo: Repo) -> int` — `max(max iid of the repo's files + 1, state.next_iid or 1)`, and stores `next_iid = n + 1` in `root.state.repos[repo.key]`.
  - `new_issue` on a local repo: file `<iid>-<slug>.md` written by `render_issue` with meta `iid`, `author = comment_author()`, `updated = now`; no `new-` stage. `cmd_new` prints `created <path> (<address>)` for a local repo; the GitLab message is unchanged.
  - `apply_external` gains, for every local repo of every workspace (whatever the command selected): (a) each issue with text under `## New comment` → `append_comment(path, comment_author(), now, text)`, `set_new_comment(path, "")`, `updated` = now, report `#{iid}: comment filed` (address set), target with `comment_filed=True`; (b) each hand-made `new-*.md` → `next_local_iid`, front matter `iid`, `author`, `updated`, renamed to `<iid>-<slug>.md`, rename recorded in `External.renames` (so TODO.md links follow), report `{old name} → {new name}: numbered #{iid}`. With `write=False` (dry run) neither happens; it reports `would file comment` / `would number` instead.
  - Callers that refresh after `apply_external` pass its `renames` (session and `remote_ops.sync`).

- [ ] **Step 1: Failing tests** (`local_env`)
  - `test_local_new_issue_numbered_at_once` (`run("new", "work/mgmt/mgmt", "Plan Q1 #mgmt")` → `1-plan-q1.md` with `iid: 1`, `author: max`; BOARD.md line `[mgmt#1]`; output says `me:mgmt#1`; no `#tag` warning even though `mgmt` was never a label).
  - `test_numbers_never_reused_after_delete` (new #1, #2; `delete me:mgmt#2`; new → #3).
  - `test_comment_filed_by_board_sync_and_pull` (text under `## New comment` → after `run("board")` it is under `## Comments` as `### @max · …`, the New comment part is empty, log has an `external` entry with `comment_filed`; same via `run("sync", "-r", "me")` and `run("pull")`).
  - `test_edit_files_local_comment_at_once` (`ops.edit_issue(root, "me:mgmt#1", {}, new_comment="noted")` → under `## Comments` right away).
  - `test_hand_made_local_file_numbered_and_todo_link_follows` (a `new-idea.md` written by hand and linked from TODO.md → after `run("board")` it is `<n>-idea.md`, TODO.md links the new name).
  - `test_dry_run_files_no_local_comment` (`run("sync", "-n")` leaves the file byte-identical).
- [ ] **Step 2:** `uv run pytest -q tests/test_local.py` → FAIL.
- [ ] **Step 3:** Implement.
- [ ] **Step 4:** Checks → PASS.
- [ ] **Step 5:** Commit `local repos: numbers at creation, comments filed without a sync`.

---

### Task 18: Local repos II: nothing to push, no server

**Files:**
- Modify: `src/iss/remote_ops.py` (`sync`, `check`, `labels`, `boards`), `src/iss/ops.py` (`status`), `src/iss/layout.py` (`ignore_lines`), `src/iss/lists.py` (`warn_unknown_tags`), `src/iss/cli.py` (`cmd_check` printing)
- Test: `tests/test_local.py`

**Interfaces:**
- Produces:
  - `sync`: local repos never enter `by_remote`; no `GitLab` object is built for a local remote; `-r me` is accepted and does only the local half (`apply_external`, lists). Progress `total` excludes local repos.
  - `status`: for local repos no `modified` line, no `never synced` line, no `new issue` line; never in `changed`.
  - `check`: a local remote → `RemoteCheck(local=True, ok=True, url=None, …)`; CLI prints `✓ {name}  local` and no username line for it.
  - `labels`: skips local repos. `boards`: `-r <local>` → `UserError(f"{name} is a local remote; it has no boards")`; the one-remote default counts only non-local remotes.
  - `ignore_lines`: skips `r.local` folders (`/<ws>/<project>/<repo>/` not listed); `INDEX.md` of a project still listed.
  - `warn_unknown_tags`: skips local repos.

- [ ] **Step 1: Failing tests** (`local_env`) `test_local_issue_never_modified_or_unpushed` (edit a local file's title → `run("status")` output has no `mgmt` line about it; `ops.status(...).changed` has no `me:` address; `unpushed_fields == []`), `test_sync_r_local_touches_no_server` (`a.calls` unchanged by `run("sync", "-r", "me")`; exit 0), `test_full_sync_skips_local_repo` (no request for `mgmt` path to any fake; local file byte-identical), `test_check_lists_local_remote` (`✓ me  local` in output, no `me: no username` line), `test_boards_refuses_local_remote`, `test_ignore_synced_keeps_local_issues_tracked` (`/work/mgmt/mgmt/` not in `.gitignore`, `/work/example/api/` still is), `test_local_list_edits_apply` (copy the BOARD line to TODO.md, change mark to `[/]` → file `column: doing`).
- [ ] **Step 2:** `uv run pytest -q tests/test_local.py` → FAIL.
- [ ] **Step 3:** Implement.
- [ ] **Step 4:** Checks → PASS.
- [ ] **Step 5:** Commit `local repos: never pushed, never synced, kept in git`.

---

### Task 19: TODO operations

**Files:**
- Modify: `src/iss/todo.py`
- Test: `tests/test_todo.py`

**Interfaces:**
- Consumes: Task 8 transforms; `session(track_todo=True)`; `Root.resolve`, `key_address`; `lists.render_line`, `resolve_link`, `all_items`; `issuefile.revision`; `ops.find_repo`, `ops.next_local_iid` (Tasks 12, 17), `issuefile.render_issue`.
- Produces:
  - `@dataclass class TodoStructure: lines: list[TodoLine]; revision: str` (revision of `TODO.md`, `""` if missing)
  - `@dataclass class TodoResult(OpResult): structure: TodoStructure | None = None`
  - `def todo_read(root_dir: Path) -> TodoStructure` — read-only, no lock, never writes (the server only re-reads, design 1.3); issue lines get `key` and `address`.
  - Writing operations, all `(…, *, revision: str | None = None, origin: Origin = "cli", wait: float | None = None) -> TodoResult`; `revision` given and not the current one → `Refused("TODO.md changed since revision …; reload it")`; a transform's `ValueError` → `Refused`; log entry `kind="todo"`, `todo_diff` from the session, `addresses` = the issue lines touched:
    - `todo_add(root_dir, address, heading: str | None = None, …)` — the issue's line rendered by `render_line(it, root.dir)`; an issue that already has a line → `Refused(f"{address} is already in TODO.md")`.
    - `todo_move(root_dir, line: int, *, before: int | None = None, heading: str | None = None, …)`
    - `todo_remove(root_dir, line: int, …)` (the issue file is untouched)
    - `todo_add_heading(root_dir, name: str, *, before: str | None = None, …)`, `todo_rename_heading(root_dir, name: str, new: str, …)`, `todo_remove_heading(root_dir, name: str, …)`
    - `todo_add_task(root_dir, text: str, heading: str | None = None, …)` — line `- [ ] {text}` (text in task syntax, normalised by `render_task(parse_task(...))`)
    - `todo_edit_task(root_dir, line: int, *, mark: str | None = None, title: str | None = None, struck: bool | None = None, tags: list[str] | None = None, priority: int | None = None, due: str | None = None, est: str | None = None, …)` — only plain task lines; an issue line → `Refused("line N is an issue: edit the issue")`.
  - `todo_task_to_issue(root_dir, line: int, repo: str, *, revision: str | None = None, origin: Origin = "cli", wait: float | None = None) -> TodoResult` — `repo` as `find_repo` takes it; a non-local repo → `Refused(f"{repo} is not a local repo")`; a line that is not a plain task → `Refused(f"line {line} is not a plain task")`. Creates the issue as `new_issue` does on a local repo (number from `next_local_iid`, `author`, `updated`) from `parse_task`: title, tags, priority, due, estimate (`parse_dur`), column = `ws.columns.for_mark(mark, ws.marks)` or `ws.columns.default` when the workspace has no column for the mark, `closed` = struck. Replaces the task line in place with `render_line(item, root.dir, indent)` (same index, same indent). One log entry `kind="new"` with the target (`address`, `key`, `repo`, `revision` of the written file) and the session's `todo_diff`.
  - A missing TODO.md is created with `TODO_HEADER` first (as `regen_todo` does).

- [ ] **Step 1: Failing tests** `test_todo_read_structure` (headings, an issue line with `address == "a:group/api#1"`, a task line), `test_todo_add_under_heading_and_refuse_twice`, `test_todo_move_and_remove`, `test_todo_headings`, `test_todo_tasks_add_and_edit` (cross out a task → `- [ ] ~~send minutes~~`), `test_todo_stale_revision_refused`, `test_todo_op_keeps_other_lines` (file with `###`, trailing spaces, a plain link: after each op `difflib.ndiff` shows only the op's line(s)), `test_todo_op_logged_with_diff`, `test_task_to_local_issue` (`local_env`; task `- [/] call vendor #mgmt !! [2026-12-20] est:1h` under `## week` → `work/mgmt/mgmt/1-call-vendor.md` with `column: doing`, `tags: [mgmt]`, `priority: 2`, `due: '2026-12-20'`, `estimate: 1h`; TODO.md has `[mgmt#1](work/mgmt/mgmt/1-call-vendor.md)` at the same index and every other line byte-identical; one log entry `kind == "new"` with `todo_diff`), `test_task_to_issue_mark_without_column_uses_default` (mark `h` in a workspace without `on_hold` → default column), `test_task_to_issue_refusals` (repo `work/example/api` → `not a local repo`; an issue line or a heading → `not a plain task`; nothing written, no log entry).
- [ ] **Step 2:** `uv run pytest -q tests/test_todo.py` → FAIL.
- [ ] **Step 3:** Implement.
- [ ] **Step 4:** Checks → PASS.
- [ ] **Step 5:** Commit `todo: callable TODO.md operations with log entries`.

---

### Task 20: Bulk edit

**Files:**
- Modify: `src/iss/ops.py`
- Test: `tests/test_ops.py`

**Interfaces:**
- Consumes: `ChangeSet`, `check_changes`, `write_changes` (13), delete internals (14), `todo.insert_line`, `todo.remove_line` (8).
- Produces:
  - `@dataclass class PartResult: address: str; ok: bool; reason: str | None = None`
  - `@dataclass class BulkResult(OpResult): results: list[PartResult]`
  - `def bulk_edit(root_dir: Path, addresses: Sequence[str], change: ChangeSet, *, origin: Origin = "cli", wait: float | None = None) -> BulkResult` — one session with `track_todo=True`; per address, in order: resolve; field changes through `check_changes`/`write_changes`; `todo_heading` → add a line unless the issue is already listed; `todo_remove` → remove its lines; `delete` → as `delete_issue` (GitLab issues skipped: `"GitLab issue: close it instead"`). A `Refused` for one issue is caught: that issue is skipped and listed (`PartResult(ok=False, reason=…)` and a `refused` report entry); the rest go through. One log entry `kind="bulk"` with every applied target and one `todo_diff`; no entry if nothing applied.

- [ ] **Step 1: Failing tests** `test_bulk_move_column_skips_issue_with_conflict` (three issues, one with `conflict:` → two moved, one `PartResult(ok=False)` naming the conflict, one log entry with two targets), `test_bulk_column_missing_in_workspace_skipped` (issue in a workspace without that column), `test_bulk_add_remove_tags`, `test_bulk_send_to_todo_and_remove`, `test_bulk_delete_skips_gitlab_issues`.
- [ ] **Step 2:** `uv run pytest -q tests/test_ops.py` → FAIL.
- [ ] **Step 3:** Implement.
- [ ] **Step 4:** Checks → PASS.
- [ ] **Step 5:** Commit `ops: bulk edit, one log entry, skipped issues listed`.

---

### Task 21: Undo of field edits, close and reopen

**Files:**
- Create: `src/iss/undo.py`
- Test: `tests/test_undo.py`

**Interfaces:**
- Consumes: `oplog.get`, `oplog.read`, `session`, `write_changes`, `unpushed_fields`, `textpatch.apply_patch`, `lists.item_at`.
- Produces:
  - `@dataclass class UndoResult(OpResult): undone: str = ""`
  - `def undo(root_dir: Path, entry_id: str, *, origin: Origin = "cli", wait: float | None = None) -> UndoResult` — `Refused` when: the entry is not in the log (`"not in the log any more"`); its origin is not `app`/`cli`; its kind is not undoable (`external`, `sync-*`, `conflict`, `skipped`, `undo`: `"sync results and conflict resolutions can't be undone; git has the state before each sync"` for sync kinds); a later entry has `undoes == entry_id` (`"already undone"`). Plan first, write after: every part is checked before anything is written.
  - `def undoable(root_dir: Path, entry: OpEntry) -> str | None` — the same checks without the lock and without writing; `None` = can undo, else the reason (for stage 2's Log).
  - Field parts (`edit`, `close`): the file is found by the target's `key` (then by `address`); per field the current value must equal the entry's `new` (description: `sha256` of the current description == `new_hash`, then `apply_patch(desc, diff, reverse=True)`), else `Refused(f"{address}: {field} has changed since (now {value!r})")`; on a GitLab issue a field not in `unpushed_fields` → `Refused(f"{address}: {field} is pushed already; no undo after a sync")`; local issues have no pushed limit. `new_comment` on a GitLab issue: current text must equal `new`, put back `old`; `comment_filed` → `Refused(f"{address}: a filed comment can't be taken back")`. Writes through `write_changes`.
  - The undo is logged: `kind="undo"`, `undoes=entry_id`, targets with old/new swapped.

- [ ] **Step 1: Failing tests** `test_undo_edit_restores_fields` (title + priority edit → undo → both back; log has `undo` entry with `undoes`), `test_undo_close_reopens`, `test_undo_refuses_when_field_moved_on` (edit title, then change it by hand → `Refused` naming `title`; priority not touched either), `test_undo_refused_after_push` (edit, `run("sync", "-r", "a")`, undo → `pushed already`), `test_undo_local_edit_after_any_time` (local issue: edit, `run("board")`, undo works), `test_undo_twice_refused`, `test_undo_sync_entry_refused`, `test_undoable_matches_undo`.
- [ ] **Step 2:** `uv run pytest -q tests/test_undo.py` → FAIL.
- [ ] **Step 3:** Implement.
- [ ] **Step 4:** Checks → PASS.
- [ ] **Step 5:** Commit `undo: field edits, close and reopen while not pushed`.

---

### Task 22: Undo of TODO operations, new, delete and bulk

**Files:**
- Modify: `src/iss/undo.py`
- Test: `tests/test_undo.py`

**Interfaces:**
- Produces, in the planning step of `undo`/`undoable`:
  - `todo`: `apply_patch(todo_text, entry.todo_diff, reverse=True)`; `None` → `Refused("TODO.md has changed where this operation was; can't undo it cleanly")`. Written with the result, byte for byte.
  - `new`: the file at the target's key must exist and `revision(file) == target.revision` (else `"{address} has changed since it was created"`; missing → `"{address} is pushed or moved already"`); no TODO.md line may link to it (`"{address} is in TODO.md; remove that line first"`). Removes the file; a local repo's `next_iid` is left as is.
  - `new` with a `todo_diff` (from `todo_task_to_issue`): the `new` checks above (except the TODO.md-link check, since the diff takes the line back) plus `apply_patch(todo_text, todo_diff, reverse=True)`; either failing refuses the whole undo (`"{address} has changed since it was created"` / the `todo` message). Removes the file and restores the task line byte for byte.
  - `delete`: no file at the target's key, and for a local repo no other file with the same iid (`<iid>-*.md`); writes `target.content` back at the same path (same number); then reverses `todo_diff` (refused as for `todo` if it doesn't apply).
  - `bulk`: every part of the entry (field parts as Task 21, deletes as above, its one `todo_diff`) is planned first; one refusal refuses the whole undo with all reasons joined by `; ` and prefixed `nothing undone: `.

- [ ] **Step 1: Failing tests** `test_undo_todo_move` (byte-identical TODO.md after undo), `test_undo_todo_refused_when_lines_changed`, `test_undo_new_removes_file`, `test_undo_new_refused_after_change`, `test_undo_task_to_issue` (`local_env`: undo → file gone, TODO.md byte-identical to before; a second run where the issue's title was edited first → refused and nothing changed; a third where the issue line in TODO.md was moved → refused and the file kept), `test_undo_delete_restores_file_and_todo_line` (local issue #2 in TODO.md: delete, undo → same file name and bytes, TODO.md byte-identical to before the delete), `test_bulk_undo_all_or_none` (bulk priority change on two issues, hand-edit one of them → `Refused` starting `nothing undone:` and the other issue unchanged too; revert the hand edit → undo restores both).
- [ ] **Step 2:** `uv run pytest -q tests/test_undo.py` → FAIL.
- [ ] **Step 3:** Implement.
- [ ] **Step 4:** Checks → PASS.
- [ ] **Step 5:** Commit `undo: TODO operations, new, delete and bulk (all or none)`.

---

### Task 23: Docs and decisions

**Files:**
- Modify: `README.md` (Layout: `.sync/` holds the lock and `oplog.jsonl`; Commands: `iss delete <address>`; new section "Local issues" with the `remotes: me: {local: true}` / `repos: mgmt: me:mgmt` example and what differs; "Issue addresses"; "Keeping the issues folder in your notes repo": local issue folders are committed, `.sync/oplog.jsonl` ignored)
- Modify: `docs/superpowers/plans/2026-12-10-web-app-decisions.md` (append `## Stage 1: core` with the Decisions below and the changed test)

- [ ] **Step 1:** Write both; keep README's tone (short, second person).
- [ ] **Step 2:** Checks (full suite; ruff/ty unaffected) → PASS.
- [ ] **Step 3:** Commit `docs: local issues, addresses, iss delete, lock and log`.

---

## Decisions

Places where the design leaves a choice; each picks the reading closest to the design and its purpose.

1. **Modules.** `ops.py` holds the issue operations (the design's name); `session.py` (shared write order), `todo.py`, `remote_ops.py` (sync/pull/check/labels/boards) and `undo.py` sit beside it so that `todo.py` and `ops.py` don't import each other and tasks can run in parallel. Module layout is left to the builder.
2. **Operations take `root_dir`, not a `Root`.** Each writing operation loads a fresh `Root` after taking the lock, so `state.json` is never read before another writer finished. Stage 2 passes its folder; reading config again is cheap.
3. **`url` stays "Field required" for GitLab remotes.** The check raises a pydantic `ValidationError` located at `url`, so the existing message and test stay as they are, and the JSON schema no longer marks `url` as required (editors accept `me: {local: true}`).
4. **A local remote allows only `local` and `username`.** The design names the refused keys; `url` and `timeout` are refused too, because they only mean something for a server. `query:` and `watch:` on a local repo are accepted and do nothing ("an ordinary repo"; project-wide `watch: true` must keep working in a project that mixes repos).
5. **`updated` on local issues** is set to the current time whenever an operation writes one (new, edit, filed comment, numbering), so BOARD.md's "recently closed" window works for them as it does for GitLab issues. Hand edits don't touch it.
6. **Local comment time and author:** UTC ISO time, shown as `YYYY-MM-DD HH:MM` like GitLab comments; author `username:` or the OS user.
7. **Log kinds `delete` and `undo` added** to the design's list, which has no kind for 1.3's delete or for the logged undo. **Origin `sync`** is used for the entries a sync produces on its own (`conflict` per conflicting issue, `skipped` per skipped remote or refused issue); the sync run itself has the caller's origin (`cli`/`app`) and kind `sync-push`/`sync-pull`, so a terminal `iss sync` shows as `cli`.
8. **External entries** have kind `edit` (list edits, filed comments, numbering together), one entry per writing operation that found such changes.
9. **The revision is checked before pending list edits are applied**, against the bytes the caller saw; the list edits then apply field by field as usual.
10. **New comment in an edit** replaces the waiting `## New comment` text on a GitLab issue (the app's box shows and edits that text); on a local issue it is filed at once (2.5: "for local repos, filed at once"). A filed comment can't be undone (comments are append-only), so an entry with one is refused by undo.
11. **Undo of a description** checks that the description still equals the value the operation set (hash) and then reverses the stored line diff.
12. **Undo of a new issue** is refused while TODO.md links to it, so no dangling line is left.
13. **TODO operations address lines by index plus the TODO.md revision** (optional, refused if stale), like issue edits. Headings are `## ` lines (several words allowed, as `## New import`), addressed by name; duplicate names are refused. Removing a heading keeps its lines (they join the section above). Moving a line moves that line only, not indented lines under it. `todo_add` refuses an issue already in TODO.md (as the inbox does; a bulk "send to TODO" skips and lists it). "Turn a plain task into a local issue" (2.5) is in stage 1 as `todo_task_to_issue` (stages 3–4 are frontend only and stage 2 exposes only what stage 1 provides): local repos only, the task's mark picks the column when the workspace maps it, else the default column; logged as kind `new` with a `todo_diff`, so its undo removes the file and restores the task line, refused if either has moved on.
14. **Lock:** `fcntl.flock` on `.sync/lock` (Linux and macOS, where iss runs; released by the kernel when a process dies). `.sync/.gitignore` with `lock` keeps it out of iss's commits. Dry runs and reads (`todo_read`, `check`, `labels`, `boards`) take no lock; `iss status` does, since it rewrites lists and state today. A failed operation (`Refused`) still refreshes lists and saves state before unlocking, so list edits it applied are not seen again as new.
15. **No CLI `undo`/`log` command.** The design offers undo in the app's Log and gives the CLI only `iss delete`; `undo()` is a callable for stage 2 and tests.
16. **`iss delete` does not ask for confirmation** (the app's confirmation is a UI matter; the operation is logged and undoable). Its output: `deleted <file>` under the repo, and `removed N line(s) linking to it` under TODO.md.
17. **`iss check` prints `✓ <name>  local`** for a local remote, and no "no username" line for it (its author falls back to the OS user).
18. **`iss new` on a local repo prints `created <path> (<address>)`**, since "pushed to GitLab on next sync" would be false.
19. **Estimates in edits:** an `int` is seconds, a `str` goes through `parse_dur` (where a bare number means hours, as in files).
20. **Changed existing test:** `tests/test_state.py::test_state_legacy_roundtrip` expects `"next_iid": null` in the repo entry (the design keeps the next local number in the repo's state; the test pins the exact dump).

## Coverage

| design bullet | task |
|---|---|
| 1.1 `Remote.local`; `url` required unless local; refused keys; `username` allowed, default OS user | 7 (author used in 17) |
| 1.1 local repo is an ordinary repo (files, columns, BOARD/INDEX/TODO); `groups:` error; path unique per remote | 7, 18 (`test_local_list_edits_apply`) |
| 1.1 number at creation, `max + 1`, next number in repo state, never reused | 7 (state), 17 |
| 1.1 `## New comment` filed by `board`, `sync`, `pull`, app on save | 17 (13 files at once on edit) |
| 1.1 never "not pushed", not an edit to push, not `is:unpushed`, never conflicts | 13 (`unpushed_fields`), 18 |
| 1.1 tags free | 17 (`test_local_new_issue_numbered_at_once`), 18 |
| 1.1 `iss check` lists local; `iss sync -r me` does the local half | 18 |
| 1.1 `ignore_synced` keeps local issue folders | 18 |
| 1.2 address `<remote>:<path>#<iid>` | 9 |
| 1.2 `#new-<stem>`; address changes after the creating sync, renames reported | 9, 15 |
| 1.2 short form, `<project>/<name>#<iid>` on name clash | 9 |
| 1.2 Root helpers: address of item, item for address (short form, path, GitLab URL) | 9 |
| 1.2 mapped more than once: suffix, always accepted; bare address → candidates; log stores address and repo key; `iss status` mentions it | 9, 6 (`Target.key/repo`), 11 |
| 1.2 file-path key stays internal, no migration | 9 (no state change), Global Constraints |
| 1.3 operations return data; CLI keeps parsing and printing | 11–16, 19, 20 |
| 1.3 table: status | 11 |
| 1.3 table: refresh lists (`board`) | 11 |
| 1.3 table: new issue | 12, 17 |
| 1.3 table: delete issue | 14 |
| 1.3 table: edit issue (fields, new comment, expected revision) | 13 |
| 1.3 table: bulk edit, per-issue result | 20 |
| 1.3 table: todo read structure and line/heading/task operations | 8, 19 |
| 2.5 (call) turn a plain task into a local issue (op needed by stage 2) | 19, 22 (undo) |
| 1.3 table: sync/pull with progress callback; report entries, renames | 15 |
| 1.3 table: check, labels, boards as data | 16 |
| 1.3 Report entries: kind and address; `show()` unchanged | 2, 10 |
| 1.3 write order: ingest, write, refresh_lists, save state | 11 (session) |
| 1.3 delete only local / not-yet-created; removes TODO lines; `iss delete` | 14 |
| 1.3 revision = hash of file bytes; stale edit refused | 4, 13 |
| 1.3 lock under `.sync/`, any writer; CLI waits, says who | 3, 11 |
| 1.3 changes outside an operation: only re-read; pending until next write or "Apply list edits"; `external` entry; local new comment and hand-made `new-*.md` at next write or `board` | 11, 17, 19 (`todo_read` never writes) |
| 1.3 field-level edit of description and new comment | 4 |
| 1.4 `.sync/oplog.jsonl`, id, time, origin, kind | 6, 11 |
| 1.4 addresses; fields old/new; description as line diff; sync report entries | 6, 13, 15 |
| 1.4 bulk is one entry | 20 |
| 1.4 pushed state derived from `.sync/base` | 13 |
| 1.4 undo for app/cli, logged | 21 |
| 1.4 undo field edits/close/reopen, GitLab not pushed; local without pushed limit | 21 |
| 1.4 undo TODO operations by reverse diff, refuse if not clean | 5, 22 |
| 1.4 undo new issue (incl. task turned into issue); undo delete (content and TODO lines, same number) | 22 |
| 1.4 undo bulk all or none; no undo for conflicts and sync | 21, 22 |
| 1.4 CLI writes to the log | 11, 12, 14, 15 |
| 1.4 last 5000 entries; ignored under `ignore_synced` | 6 |
| Testing (Part 1): fake GitLab; local remotes, addresses, each 1.3 operation, revision refusal, lock, log and undo | 3, 6, 9, 11–22 |

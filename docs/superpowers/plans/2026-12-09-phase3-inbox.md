# Phase 3: inbox — Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** After a sync, things that need the user's attention show up in the root `TODO.md`: new lines under `## inbox` (or `## New import` on a first run) for issues assigned to them, new issues in watched repos/groups, and mentions; `💬` on lines already in the list when someone else comments or mentions them.

**Architecture:** Syncing collects `InboxEvent`s (remote, project path, iid, reason, first-run flag) from three sources: per-issue comparison with the base snapshot in `sync_issue` (mirrored and catch-all repos), and per-remote server queries (`assigned: server`, `watch_groups`, `mentions: server`). After all syncing, `apply_inbox` resolves each event to an issue file and either flags its TODO lines with 💬 (state `bubbles`) or appends a new line under the right heading. Issues found by server queries in repos that aren't mirrored are synced into catch-all repos `<inbox_workspace>/_assigned/<remote>/<path>/`, remembered in `state["catchall"]` and rebuilt by `Root` as ordinary `Repo`s with `catchall=True`.

**Tech Stack:** Python 3.9+, `requests`, `pyyaml`, pytest + `tests/fake_gitlab.py`.

**Spec:** `docs/superpowers/specs/2026-12-08-global-list-design.md`, section 4.

**Run tests with:** `uv run --no-project -q --with requests --with pyyaml --with pytest python -m pytest -q`

## Global Constraints

- Remote config: `username:` (string), `inbox: {assigned: mirrored|server, mentions: mirrored|server}` (default both `mirrored`), `inbox_workspace:` (existing workspace name; required when any `server` value or `watch_groups` is set, else `UserError`), `watch_groups: [group, …]`.
- Watch: repo long form `{remote, path, watch: true}`; top-level `watch: true` in `project.yaml` watches all its repos.
- No `username` → triggers "assigned" and "mentioned" are off for that remote; `iss check` prints `<remote>: no username: set, so assigned/mention triggers are off`.
- Comments whose author is the remote's `username` never trigger anything.
- Headings: `## inbox` for later finds, `## New import` for first-run finds. Missing heading → inserted before the first `## ` heading of TODO.md, or appended at the end if there is none. New lines go at the end of the section (before trailing blank lines).
- An issue with any line in TODO.md never gets another line; instead it is flagged and every TODO line of it ends with ` 💬`. A flagged issue whose TODO line no longer has `💬` (user deleted it) is unflagged by `ingest`. 💬 is shown only in TODO.md.
- New-line triggers (assigned, watched-new, mentioned) need the issue open. Comment → 💬 only (no new line if not in TODO).
- First run (no `inbox` marker in the repo's state; no stored set for a server query) → events on current state with `first=True` → `## New import`. Markers are not written on a dry run.
- Server refusal of `/issues?scope=assigned_to_me` or `/todos` (401/403) → reported once per sync per remote with the missing permission, and that trigger falls back to `mirrored`. Verified on gitlab.com: `/todos` needs *Todo: Read*; server-wide assigned needs user-level *Work Item: Read*.
- Report section `TODO.md`: `+ <link text> (<reasons>)` for new lines, `💬 <link text> (<reasons>)` for flags; dry run: `would add …` / `would flag …`.
- Catch-all issues are kept (refreshed each sync) while assigned to the user, open in a watched group, or linked from TODO.md; otherwise their file stays and is no longer refreshed.

## Review Focus

1. A trigger must fire once: a second sync with no remote change adds nothing and re-flags nothing (including after the user deleted 💬 or the inbox line). → tests in Tasks 3 and 4.
2. The user's own comment (posted through iss or in the web UI with `username` set) must not flag 💬. → Task 3.
3. A dry run must write no inbox line, no 💬, and no first-run marker (so the real run still floods). → Task 3.
4. A struck (closed) line with 💬 must still parse as struck, and 💬 must never leak into the title pushed to GitLab. → Task 2.
5. A catch-all issue must not be listed by its whole project (only the hits are synced), and must appear in the inbox workspace's BOARD/INDEX and be resolvable from TODO links. → Task 4.

---

### Task 1: Config, fake GitLab, client

**Files:** `iss.py` (Root config validation, `Repo.watch`, `Repo.catchall`, `GitLab.assigned_issues/group_issues/todos`, `cmd_check`), `tests/fake_gitlab.py`, `tests/test_iss.py`.

**Interfaces — produces:**
- `Repo(..., query, watch: bool = False, catchall: bool = False)`.
- `GitLab.assigned_issues() -> list[dict]` (`GET /issues?scope=assigned_to_me&state=opened`), `GitLab.group_issues(group) -> list[dict]` (`GET /groups/:id/issues?state=opened&include_subgroups=true`), `GitLab.todos() -> list[dict]` (`GET /todos?state=pending`, then keep `action_name in (mentioned, directly_addressed)` and `target_type == "Issue"`).
- `issue_ref(js) -> tuple[str, int]` (project path, iid) from `references.full`.
- Fake: issues get `references.full`, `assignees` (helper `assign(path, iid, *users)`), routes `/issues`, `/groups/:g/issues`, `/todos`; helper `add_todo(path, iid, action="mentioned")`; flags `todos_forbidden`, `assigned_forbidden`; fake's own user is `me`.

- [ ] Tests: `test_inbox_config_validation` (server value without `inbox_workspace` → exit 2; unknown `inbox_workspace` → 2; bad value `inbox: {assigned: all}` → 2), `test_watch_flags_parsed` (repo long form and project top-level), `test_client_inbox_queries` (assigned / group incl. subgroup / todos filtered), `test_check_says_username_missing`. Run → FAIL; implement; run → PASS; commit `inbox: config, fake GitLab and client queries`.

### Task 2: 💬 and inbox lines in TODO.md

**Files:** `iss.py` (`parse_line`, `regen_todo`, `ingest`, new `InboxEvent`, `apply_inbox`), tests.

**Interfaces — produces:**
- `parse_line` returns `bubble: bool`; all `💬` removed before the rest is parsed.
- `state["bubbles"]: list[str]` (issue keys).
- `@dataclass InboxEvent: remote: str, path: str, iid: int, reason: str, first: bool`.
- `apply_inbox(root, events: list[InboxEvent], rep, dry) -> None` — dedupes by issue, joins reasons, finds the issue file (mirrored or catch-all repo dir, glob `<iid>-*.md`), skips events whose file doesn't exist.

- [ ] Tests: `test_inbox_line_added_under_new_heading` (no heading → inserted before first `##`, line renders like a board line), `test_inbox_appends_to_existing_section_end`, `test_issue_in_todo_gets_bubble_not_second_line`, `test_bubble_cleared_by_user_stays_cleared`, `test_struck_line_with_bubble_still_closed_and_title_clean`, `test_first_run_goes_to_new_import`. These call `apply_inbox` directly with hand-made events after a pull. Run → FAIL; implement; PASS; commit `inbox: 💬 flags and inbox lines in TODO.md`.

### Task 3: Triggers in mirrored repos

**Files:** `iss.py` (`sync_repo`, `sync_issue`, `cmd_sync`), tests.

**Interfaces — consumes** Task 2. **Produces:** `sync_repo(..., events: list[InboxEvent] | None = None)`; repo state `inbox: true` after the first non-dry run.

Rules (per issue, `me` = remote username or None): first run → open and (watched, or `me` in assignees, or `@me` in description or in any comment not by me). Later → open and B is None and L is None and repo watched → `new issue`; open and `me` newly in assignees → `assigned to you`; `@me` newly in description or in a new comment not by me → `mentioned you`; any new comment not by me → `new comment` (💬 only).

- [ ] Tests: `test_watched_repo_first_run_floods_then_new_issue_to_inbox`, `test_assigned_to_me_goes_to_inbox_once`, `test_comment_on_listed_issue_flags_bubble_once`, `test_own_comment_never_flags`, `test_mention_in_comment_adds_unlisted_issue`, `test_no_username_no_assigned_trigger`, `test_dry_run_writes_no_inbox_and_keeps_first_run`. Run → FAIL; implement; PASS; commit `inbox: triggers in mirrored repos`.

### Task 4: Server scope and catch-all repos

**Files:** `iss.py` (`Root` rebuilds catch-all repos from `state["catchall"]`, `inbox_server(root, gl, rname, push, dry, rep, renames, events)` called from `cmd_sync` per reachable remote after its mirrored repos; catch-all repos skipped by the normal repo loop and by `iss labels`), tests.

**Interfaces:** `sync_repo(..., listing: dict[int, dict] | None = None)` — when given, it replaces the open/closed listing. Remote state `state["inbox_remote"][remote] = {"assigned": [refs], "groups": {group: [refs]}, "todos": [todo ids]}`; a missing entry = first run for that query.

- [ ] Tests: `test_assigned_server_downloads_unmirrored_to_catchall` (file under `work/_assigned/a/<path>/`, line in `## New import`, appears in BOARD), `test_catchall_only_hits_synced_not_whole_project`, `test_catchall_kept_while_in_todo_then_dropped`, `test_watch_group_new_issue_to_inbox`, `test_todos_mention_and_forbidden_fallback`, `test_assigned_server_forbidden_reported_once_falls_back`. Run → FAIL; implement; PASS; commit `inbox: server-wide assigned, watched groups, mentions; catch-all repos`.

### Task 5: Docs and live check

- [ ] README: inbox section (config, triggers, headings, 💬, catch-all, token permissions). Commit.
- [ ] Live in `try/` against `test-iss1` (username `ursereg`): set `username`, `watch: true` on project iss1 → sync floods `## New import`; second sync adds nothing; comment on a listed issue via API (posted as the token owner = me → no 💬, check), new issue via API → `## inbox`; `watch_groups: [test-iss1]` + `inbox_workspace: test`; `assigned: server` and `mentions: server` → expect refusal reported with fallback (token lacks user-level permissions). Report results.

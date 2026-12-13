# Assignees on rows and in the filter

Status: approved in conversation (2026-12-13), small change. Branch `web-app`.

## Intent

Assignees are only visible inside one issue (the facts line). The user wants to see who an issue
is assigned to from the board, List and TODO, and above all whether it is them.

## Design

- **Data:** the compact issue list (`IssueSummary`) gains `assignees: list[str]` (GitLab
  usernames; empty for local issues). Read-only, as today.
- **"Me":** per issue, the `username:` of the issue's remote (`RemoteView.username`, already in
  the config). No username → nothing is "me". Local issues have no assignees.
- **Rows** (TODO issue rows, Board cards, List rows): an issue assigned to me shows a small
  `@me` marker after the title (before checklist progress and tags), in an accent colour that
  passes 4.5:1 in both themes. Issues assigned only to others show nothing on the row; the
  full list of assignees is in the row's tooltip and in Preview/editor as today. No taller
  rows, no shift on rows without the marker.
- **List:** an optional "assignee" column (off by default, toggled like the checklist column),
  showing usernames with `me` in place of the user's own; sortable.
- **Filter:** `@me`, `@<username>`, negation `-@me`; `@none` for unassigned. Same grammar as the
  other filter terms; listed in the filter help.
- **Unchanged:** assignees stay read-only (not synced back), CLI output unchanged.

## Approaches

Marker for me only (chosen: dense, answers "is it mine" at a glance) / all assignees on every row
(wider rows, mostly noise on a team board) / filter only (no glance answer).

## Constraints

Existing tests stay green; no new dependencies; pytest warnings are errors. Checks: pytest, ruff,
ty; typecheck, test, build, e2e. Screenshot (dark/light) of a board with `@me` markers.

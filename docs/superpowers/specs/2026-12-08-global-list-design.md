# iss: one personal list across all trackers — design

Date: 2026-12-08 · Status: draft for review

## Intent

iss mirrors whole GitLab projects (several servers, some behind VPNs that are often
down) into markdown files, and syncs both ways when asked. What the user actually works
from is **one personal list** that spans every project and server, ordered and grouped
the way they like, holding GitLab issues next to small tasks that live in no tracker
("send minutes from Monday's meeting"). The boards and per-issue files are background.

The experiment so far (a single `iss.py`, tested against a real gitlab.com group
`test-iss1`, see `try/`) showed the sync engine works. It also showed that iss's current
notion of "status" mixes three things the user keeps apart. This design fixes that model
and builds the personal list on top of it.

## Goals

1. A separate, explicit model for the three things a line can say:
   - **column**: where the issue is on the team's board (a GitLab label), shown by the
     checkbox mark and a `#column` tag;
   - **closed**: GitLab's open/closed state, shown by crossing the line out;
   - **plan**: the user's own `##` headings and line order, never sent anywhere.
2. One `TODO.md` at the iss root, spanning all workspaces and servers.
3. An inbox: iss adds lines to the list for things that need the user's attention.
4. Local tasks: plain lines with the same syntax; optionally a task with its own notes file.

## Non-goals

- Forgejo/Gitea support (later; the source layer in phase 4 is where it will plug in).
- A board across all projects sorted by column. Per-workspace `BOARD.md` stays.
- Editing assignees, milestones, or existing comments.
- Background or automatic syncing.

## Anti-goals (would make it a failure even if it works)

- iss doing something to GitLab a colleague wouldn't expect from the normal UI
  (e.g. stripping labels when closing).
- iss rearranging, regrouping or rewriting the user's headings, order, indentation or
  own lines.
- The list getting flooded by everything that happens in mirrored projects.
- Losing a user edit silently (found twice in testing: `iss new` and `sync -n`).
- Any write to a `readonly` remote.

## Constraints

- Plain files, git-tracked; works offline; each server skipped on its own when unreachable.
- Python 3.9+, `requests` + `pyyaml`; single file `iss.py` through phase 3.
- Tokens are often fine-grained GitLab tokens with only *Work Item* read/create/update
  (+ optionally *Label* read). They **cannot** read `/version`, `/user`, or
  `/projects/:id`. iss must not need those. Consequence: the user's username per server
  comes from config.
- gitlab.com facts verified in testing: a new comment does not change an issue's
  `updated_at` (only `user_notes_count`); `updated_after` is inclusive; adding a label
  that doesn't exist creates it; `scope: assigned_to_me` works, `assignee_username: me`
  matches nothing.

## Approaches considered

- **A. Change `iss.py` in place, step by step.** Fast, keeps the tested sync engine.
  Weak once a second source exists (GitLab calls are spread through the sync code).
- **B. First split out a "source" layer** (GitLab = one implementation; local, later
  Forgejo = others), then build features on it. Right structure, slower, guesses the
  interface before a second source exists.
- **C. A first, then B when local tasks with files arrive.** ← **chosen.** The list is in
  the user's hands after the first phases; the source interface is shaped by a real
  second source (local tasks) rather than guessed.

## The design

### 1. Status model: column + closed (phase 1)

An issue record gets two fields instead of `status`:

- `column`: a column name (string), from board labels;
- `closed`: bool, from GitLab `state`.

They are independent: `[x]` (done) and still open is normal; a closed issue keeps its
column.

**Marks are the user's, defined once in `iss.yaml`** — an ordered mapping from a mark
character to the columns it covers. The first column listed is the one used when the
user changes a line's mark:

```yaml
marks:
  " ": [backlog, todo]
  "/": [doing]
  "h": [on_hold]
  "x": [done]
```

This is also the default when `iss.yaml` has no `marks:`.

**Columns → labels are per workspace**, in `workspace.yaml`, in board order (that order
is used to resolve several board labels on one issue: the one furthest along wins, as
today):

```yaml
columns:
  backlog: "backlog"
  todo: "To Do"
  doing: "Doing"
  on_hold: "On hold"
  done: "Done"
default_column: backlog     # open or closed issue with no board label lands here
```

A column may map to `null` (GitLab's "Open" list: no label). At most one column may be
`null`; if present and `default_column` is absent, it is the default.

Validation at load: every column in a workspace must appear in exactly one mark; unknown
columns in a mark are fine (a workspace simply doesn't have them).

**Reading from GitLab:** `closed = state == "closed"`; `column` = furthest board label in
column order, else `default_column`. Board labels are not tags. Closed issues keep showing
their column.

**Writing to GitLab:**
- column changed → remove every other board label of this workspace, add the new column's
  label (nothing to add for a `null` column). Same as dragging between lists today.
- closed changed → `state_event: close|reopen`, **labels untouched** (like the Close button).
- Mark changed on a line → column = the mark's first column that this workspace has. If
  the workspace has none of the mark's columns: refuse that edit for that line and report
  it (`a#3: this workspace has no column for [h]`).
- A `#column` tag on the line beats the mark (to pick `todo` instead of `backlog`).

The 3-way merge treats `column` and `closed` as two separate scalar fields.

`iss boards` prints the new `columns:` format. `flow:` in existing `workspace.yaml` files
is no longer read; iss stops with a clear error pointing to `iss boards`. (Only `try/`
uses it; no automatic migration.)

### 2. Line format (all lists, phase 2)

```
- [m] [ref](path.md) Title #column #tag … ! [YYYY-MM-DD] est:2h
- [m] ~~[ref](path.md) Title #column #tag … ! [YYYY-MM-DD] est:2h~~      ← closed
```

- `m` is the column's mark.
- Crossed out = closed. The `~~` must wrap **everything after the checkbox**; iss always
  writes it that way. A partly crossed-out line (one word) is not "closed", so a stray
  `~~` can't close an issue.
- `ref` may carry markers: `⚠` (unresolved conflict, existing), `💬` (new activity, below).
- Editing on a line: mark, `#column`, tags, `!`, date, `est:`, title, adding/removing the
  `~~` — all pushed on the next sync, as today.

### 3. The global list `TODO.md` (phase 2)

- Lives at the iss root. Links are relative to the root. Covers all workspaces; each line
  is resolved to its workspace through its link (root-relative path → repo → workspace),
  and edits are applied with that workspace's columns.
- Per-workspace `TODO.md` files are no longer generated or read.
- **Headings, order, indentation and non-issue lines are the user's.** iss never moves,
  regroups or deletes a line. On every sync/board run it refreshes issue lines **in
  place** (title, mark, column, tags, date, strike-through, markers), keeping indentation.
- An issue may appear more than once (e.g. under two headings); all copies are refreshed.
  If copies are edited differently in one run, that's a conflict on the list: nothing is
  applied for that issue and it's reported.
- **Getting issue lines in** (builder's call, made during review): the user copies a line
  from a `BOARD.md` or `INDEX.md`. Those links are relative to *their* folder, so in
  `TODO.md` they point nowhere. iss resolves a link it can't find at the root by trying
  each workspace folder and each project folder; if exactly one issue file matches, the
  link is rewritten root-relative as part of refreshing that issue line. Several or no
  matches → left alone and reported. The inbox (phase 3) is the second way in.
- Deleting an issue line removes it from the list only. Nothing happens in GitLab.
- A line whose link points to a missing file is left alone and **reported** (today it is
  silent).
- When GitLab closes an issue, its line gets crossed out and stays where it is until the
  user deletes it.

### 3b. Labels must exist (phase 2b, agreed 2026-12-09)

iss never creates labels itself, but GitLab silently creates a **project-level** label
whenever an issue gets a name that doesn't exist (verified on gitlab.com). That spreads
duplicate priority/column labels over projects (group boards can only use group labels)
and turns typos (`#bakend`) into labels. So:

- **Known labels:** each sync fetches, per repo, the labels the project can use (its own +
  ancestor groups': `GET /projects/:id/labels`), and caches them in `.sync/state.json`.
  If the token can't read labels, iss reports it once per remote and behaves as today
  (no check).
- **Policy per remote** in `iss.yaml`: `new_labels: refuse | project | group`, default
  `refuse`. One-run override: `iss sync --project-labels` / `--group-labels`.
  - `refuse`: an issue whose push (or creation) would add an unknown label is not pushed;
    the report names the label, the repo, and the three ways out. Other issues sync.
    Local edits stay local and are tried again next sync.
  - `project`: today's behaviour (GitLab creates it at project level).
  - `group`: iss first creates the label in the repo's parent group
    (`POST /groups/:id/labels`; needs Maintainer + token *Label: Create*). If that is
    refused, the issue isn't pushed and the report says why.
  - Dry run reports what each policy would do.
- **Offline warning:** `iss status` / `iss board` warn about tags not in the cached list.
- **Priority and column labels are not tags.** A line tag that equals one of the
  workspace's priority or column labels (`#priority::high`, `#status::doing`) is not
  applied; the report says to use `!`s or the mark/`#column` instead. *(Builder's call,
  proposed in conversation, not explicitly confirmed.)*
- **`iss labels [workspace…] [-r remote] [--create-group]`:** for each mirrored repo, lists
  column and priority labels that are missing, and those that exist only at project level;
  `--create-group` creates the missing ones in the repo's parent group.

### 4. Inbox (phase 3)

- iss adds lines under a `## inbox` heading in `TODO.md` (appended to the end of that
  section; heading created at the top of the file if missing). The user moves or deletes
  them.
- **An issue already anywhere in `TODO.md` never gets a second line.** Instead its existing
  line(s) get `💬`. The user clears `💬` by deleting it from the line; iss remembers.
- **Scope (user's decision: both, configurable).** Triggers always cover mirrored repos.
  Per remote, the user can widen them to the whole server:
  ```yaml
  remotes:
    work:
      username: jdoe
      inbox: {assigned: server, mentions: mirrored}   # each: mirrored (default) | server
      inbox_workspace: work                           # where server-wide finds are stored
  ```
  - `assigned: server`: one extra request per sync, `GET /issues?scope=assigned_to_me&state=opened`
    (works with Work Item read). Hits in repos that aren't mirrored are downloaded into a
    catch-all folder of `inbox_workspace`, e.g. `work/_assigned/<remote>/<group-path>/<iid>-slug.md`,
    and from then on synced like any issue (using that workspace's columns). An issue
    stays there while it's assigned to the user, open in a watched group, or has a line in `TODO.md`; after that its
    file is no longer refreshed. *(Folder layout and the "stays while" rule: builder's
    call made during review; adjust freely.)*
  - `mentions: server`: uses GitLab's to-do list (`GET /todos?action=mentioned,directly_addressed`),
    which may need a token permission beyond Work Item. If refused, iss reports it once per
    sync and falls back to `mirrored`. The builder verifies the needed permission on gitlab.com.
  - `inbox_workspace` is required when either is `server`; iss stops with a clear error otherwise.
- Triggers, each evaluated as a change between the last-synced snapshot and GitLab, so a
  thing fires once:
  1. **Assigned to you:** your username newly in `assignees`.
  2. **New issue in a watched repo or group:** issue not seen before. Watching can be set at
     three levels (user's request: "every open issue in watched repo or group of repos"):
     - one repo: `watch: true` on the repo in `project.yaml` (long form);
     - all repos of an iss project: `watch: true` at the top of `project.yaml`;
     - a whole GitLab group, including repos that aren't mirrored: `watch_groups: [mygroup]`
       on the remote in `iss.yaml`. One request per group per sync,
       `GET /groups/:id/issues?state=opened&include_subgroups=true` (verified to work with a
       Work Item read token on gitlab.com). Hits in repos that aren't mirrored go to the
       catch-all folder, like `assigned: server` (so `inbox_workspace` is required here too).
  3. **New comment** on an issue that's in the list → `💬` on its line (no new line).
  4. **Mentioned:** `@username` in a new comment, or newly in the description.
     Issue not in the list → new inbox line; in the list → `💬`.
- Username per server: `username:` on each remote in `iss.yaml` (tokens can't read
  `/user`). Without it, triggers 1 and 4 are off for that server and `iss check` says so.
- Comments posted by you (your username) never trigger anything.
- **First run (user's decision: flood, but separately).** When there is no snapshot to
  compare against — a repo's first sync, the first sync after phase 3 ships, or the first
  `server` query for a remote — every trigger fires on current state (open issues only:
  assigned to you, mentioning you, every open issue of a watched repo). Those lines go
  under `## New import` instead of `## inbox` (heading created at the top if missing;
  later imports are appended to it), so the user can triage or delete them as a block.
  iss records per repo/remote that the first run happened (`.sync/state.json`), so it
  fires once.
- The sync report lists what was added to the inbox.

### 5. Local tasks (plain: phase 2; with files: phase 4)

- **Plain lines** in `TODO.md`: `- [m] Title #tag ! [YYYY-MM-DD]`. Same marks, priority and
  date syntax, crossed out = dropped. Nothing is synced. iss doesn't rewrite them.
  Later features (e.g. an overdue/today view) read them.
- **With a file (phase 4):** a "local" source: files under `local/` at the root
  (`local/<n>-slug.md`, same front matter + body as issues, no comments sections), lines
  link to them like issues (`[local#12](local/12-send-minutes.md)`). Columns come from the
  marks (column = mark's first column unless `#column` says otherwise). Created with
  `iss new local "Title …"`. Never synced anywhere.
- Phase 4 is also when the source layer is split out (approach C): GitLab and local behind
  one interface (list, get, update, create, comments). Its exact shape is decided then,
  from the two real sources.

### 6. Unchanged

Per-issue files, per-workspace `BOARD.md` (headings = columns; moving a line between
headings changes column; closed issues shown crossed out within `closed_days`), project
`INDEX.md`, `.sync/` snapshots, git commits around syncs, `readonly` remotes, per-server
skipping, conflict handling for issue files.

## Phases

1. Status model (column + closed, marks, columns, `iss boards` output). Tests + run on `try/`.
2. Line format with strike-through, global `TODO.md`, plain local tasks, missing-link report.
2b. Labels must exist (section 3b).
3. Inbox and `💬`.
4. Source layer split + local tasks with files.

Each phase ends with the test suite green and a run against the `test-iss1` group.

## Left to the builder

- Internal names, code organisation within `iss.py` (phases 1–3).
- Where exactly `💬` state is stored (`.sync/state.json` is the natural place).
- Exact wording of report lines and error messages.
- How the fake GitLab in `tests/` grows to cover assignees and mentions.

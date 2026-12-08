# iss: GitLab issues as markdown, synced when you ask

One file per issue, plus a board and your own TODO list, all written as
Hexfield-style task lines. You work offline in your editor and run `iss sync`
when the VPN is up.

```
- [/] [api#12](example/api/12-fix-login.md) Fix login timeout #doing #backend !! [2026-12-10] est:3h
```

## Install

```sh
pip install requests pyyaml          # Python 3.9+; git is used if present
cp iss.py ~/.local/bin/iss && chmod +x ~/.local/bin/iss
iss init ~/issues                    # starter config + example workspace, git init
```

Create a GitLab personal access token with the `api` scope and put it in the
environment variable named in `iss.yaml` (or use `token_cmd: "pass show gitlab/work"`).

## Layout

```
~/issues/
  iss.yaml                         remotes: GitLab servers
  work/                            workspace
    workspace.yaml                 kanban flow + priority labels for this workspace
    BOARD.md                       generated board, editable
    TODO.md                        your list, your order
    platform/                      project
      project.yaml                 repos:  api: work:group/api
      INDEX.md                     generated: open issues per repo, tag index
      api/12-fix-login.md          one file per issue
  .sync/                           snapshots of the last sync (don't edit)
```

A workspace can mix repos from several GitLab servers. Each server is checked
on its own: if one is behind a VPN that's down, it's skipped and the rest still sync.

## Commands

| command | network | what it does |
|---|---|---|
| `iss status` | no | local changes, conflicts, comments waiting to be posted |
| `iss board` | no | apply edits made on BOARD/TODO lines, regenerate BOARD/TODO/INDEX |
| `iss new work/platform/api "Title #tag !! [2026-12-20] est:2h"` | no | new local issue, created in GitLab on next sync |
| `iss check` | yes | which servers are reachable right now |
| `iss boards <group-or-repo> [-r remote]` | yes | print existing GitLab boards as `flow:` config |
| `iss pull [workspace] [-r remote]` | yes | fetch and merge; never writes to GitLab |
| `iss sync [workspace] [-r remote] [-n]` | yes | pull, then push your changes, comments and new issues. `-n` = dry run: reports what would happen, writes no file |

`pull` and `sync` commit to git before and after, so `git log` / `git diff HEAD~1`
show what each sync did, and `git revert` undoes it locally.

## Where to edit

**The issue file.** Front matter: `title`, `status`, `tags`, `priority` (0–3),
`due`, `estimate`. The body is the description. Under `## New comment` you write a
comment; it's posted on the next sync and then shows up under `## Comments`. Fields
like `url`, `author` and `updated`, and the comments list, are read-only and are
refreshed from GitLab.

**BOARD.md.** Move a line under another `## column` to change its status. You can
also edit the title, `#tags`, `!`/`!!`/`!!!`, `[YYYY-MM-DD]` or `est:` right on the
line. Order within a column is kept; new items go to the bottom.

**TODO.md.** Your file. Copy issue lines into it from the board, order and group
them under your own headings, and add plain notes. iss refreshes the issue lines
and syncs your edits to them (`[x]` closes the issue, `[/]` moves it to the first
in-progress column, a status tag like `#testing` sets that status). It never
touches your other lines.

## Mapping to GitLab

| markdown | GitLab |
|---|---|
| `status` / `#doing` / the board column | label `status::doing` (configurable per column); a `closed: true` column closes the issue |
| `[ ]` `[/]` `[x]` | follows from the status (`mark: "/"` columns show `[/]`) |
| `#tag` | label (spaces in labels become `_`: `#front_end` ↔ `front end`) |
| `!` `!!` `!!!` | `priority::low/medium/high` (configurable) |
| `[2026-12-10]` | due date |
| `est:3h` | time estimate (GitLab counts 1d = 8h) |

Each workspace has its own flow in `workspace.yaml`, so one can use
backlog/todo/doing/done while another uses something else.

### Using your existing GitLab boards

A GitLab board is an ordered list of labels, plus the built-in **Open** list
(no board label) and **Closed** list. To match a board you already have:

```sh
iss boards mygroup -r work         # group board(s); or a repo path for project boards
```

This prints each board as a `flow:` block to paste into `workspace.yaml`. It keeps
the exact label names ("To Do", "In Progress", "QA::Testing"…) and turns them into
short status names (`to_do`, `in_progress`) for your `#tags`. Open becomes
`{name: open, label: null}`. On premium, a board can be limited to certain labels,
a milestone or an assignee; the tool prints that scope so you can copy it into a
repo `query:` filter.

**Free vs premium:** labels work the same on both tiers. On free, though, scoped
labels (`a::b`) don't stop an issue from carrying two board labels. iss handles
this either way:
- With more than one board label, the issue counts as being in the column
  furthest along the flow, and the sync report warns about it.
- When you change the status, all other board labels are removed, just like
  dragging the card on the GitLab board.

## Conflicts

Each sync compares three versions: the last-synced snapshot, your file, and GitLab.

- If only one side changed a field, that change wins, with no questions asked.
- Tags merge as sets, so your additions/removals and theirs both apply.
- Comments are append-only and never conflict.
- If both sides changed the description, it's merged line by line (`git merge-file`).
- If both sides changed the same field: nothing is pushed for that issue. The
  file gets `conflict: {title: 'GitLab has: …'}`, and for the description,
  `<<<<<<<` markers. The board shows `⚠`. Edit the file to the value you want,
  delete the `conflict:` line and the markers, and run `iss sync`.

Your files are never overwritten with remote changes that clash with yours.

## Notes and limits

- Each pull lists all open issues, plus issues closed in the last `closed_days` (30).
  Comments are only downloaded for issues whose update time or comment count changed.
  (GitLab doesn't bump an issue's update time when someone comments.)
- Repo filter, e.g. only issues assigned to you:
  `web: {remote: work, path: group/web, query: {scope: assigned_to_me}}`
- Not synced: assignees, milestones, and attachments (they're shown read-only),
  and editing or deleting existing comments.
- Issue files keep their name if the title changes, so links stay valid.
- A file that fails to parse (bad YAML, unknown status) is reported and skipped;
  everything else still syncs.
- `readonly: true` on a remote: iss never writes to it (only GET requests), and
  `sync` acts as `pull` for it. Pair it with a `read_api` token for a second lock.
- YAML reads `on`, `off`, `yes` and `no` as booleans, so don't use them as remote names.

## Tests

```sh
pip install pytest && python -m pytest -q    # runs against a fake in-memory GitLab
```

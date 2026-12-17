# iss: GitLab issues as markdown, synced when you ask

One file per issue, plus a board and your own TODO list, all written as
Hexfield-style task lines. You work offline in your editor and run `iss sync`
when the VPN is up.

```
- [/] [api#12](example/api/12-fix-login.md) Fix login timeout #doing #backend !! [2026-12-10] est:3h
```

## Install

```sh
uv tool install .                    # or: pip install .   (Python 3.12+; git is used if present)
(cd web && npm ci && npm run build)   # the web app, into src/iss/static/ (Node 22.12+); before installing with [web]
uv tool install '.[web]'             # instead, for the web app (`iss serve`): adds FastAPI, uvicorn, watchfiles
iss init ~/issues                    # starter config + example workspace, git init
```

Create a GitLab personal access token with the `api` scope and put it in the
environment variable named in `iss.yaml` (or use `token_cmd: "pass show gitlab/work"`).

The environment can override the token of one remote, whatever `iss.yaml` says:
`ISS_TOKEN_<REMOTE>` holds the token itself, `ISS_TOKEN_<REMOTE>_FILE` the path of a file
that holds it (a container secret, e.g. `/run/secrets/nsf_token`; this keeps the token out of
the process environment and `docker inspect`). `<REMOTE>` is the remote's name in capitals,
with anything but letters and digits turned into `_`: `ISS_TOKEN_NSF` for `nsf`,
`ISS_TOKEN_MY_WORK` for `my-work`. With one of them set, `token_env`, `token_cmd` and
`token:` of that remote are not used (`token_cmd` is not run); setting both, or a file that
is missing or empty, is an error. So `iss.yaml` can keep `token_cmd: secret-tool …` for the
host while a container gets the token from a secret.

### Token permissions

> **Note:** taken from GitLab's fine-grained token documentation and not yet tried against a
> real server; corrections welcome.

A classic token needs `api`, or `read_api` for a remote with `readonly: true`.

A fine-grained token (GitLab 19.2+; beta from 18.10) needs, in GitLab's
*Category › Resource: permission* terms, per tab of *Add resource permissions*:

| Tab | Permission | Used for |
|---|---|---|
| Group and project | Project Planning › Work Item: Read, Create, Update | issues, comments (posting one is *Create*), boards, new issues, edits, estimates |
| Group and project | Project Planning › Label: Read | checking tags against labels |
| Group and project | Project Planning › Label: Create *(optional)* | `--group-labels`, Dock: Labels (also needs Maintainer on the group) |
| Group and project | Projects › Project: Read *(optional)* | listing the projects of groups named in `project.yaml` |
| User | Project Planning › Work Item: Read *(optional)* | `assigned: server` |
| User | Notifications › Todo: Read *(optional)* | `mentions: server` |
| Global | System Access › Metadata: Read | `iss check` (server version) |

Under *Group and project access*, choose the groups and projects you mirror. Delete,
Subscribe and Promote are never used. For a read-only start, grant only the Read permissions
and set `readonly: true` on the remote. A missing permission comes back as a 403 naming it
(e.g. `[Work Item: Read]`); the token can never do more than your own role allows.

## Layout

```
~/issues/
  iss.yaml                         remotes: GitLab servers
  TODO.md                          your list across all workspaces, your order
  work/                            workspace
    workspace.yaml                 board columns + priority labels for this workspace
    BOARD.md                       generated board, editable
    platform/                      project
      project.yaml                 repos:  api: work:group/api   (or groups: [work:group])
      INDEX.md                     generated: open issues per repo, tag index
      api/12-fix-login.md          one file per issue
  .sync/                           snapshots of the last sync, write lock, operation log (don't edit)
  .schema/                         JSON Schema of the YAML files, for your editor
```

A workspace can mix repos from several GitLab servers. Each server is checked
on its own: if one is behind a VPN that's down, it's skipped and the rest still sync.

A project can mirror a whole GitLab group: `groups: [work:group]` in `project.yaml`.
Every repo in it is synced, subgroups included and archived repos left out, in a folder
named by its path below the group (`group/sub/web` → `platform/sub/web/`). The list of
repos is refreshed on each pull and kept in `.sync/state.json`, so offline commands
know it. A repo also listed under `repos:` keeps that entry (and its folder name). If two
repos would get the same folder, the later one is skipped and reported; give one of them
another name under `repos:`.
A folder that no repo maps to any more (removed from the config, or archived or moved
out of a group) is left as it is and reported by `status`, `pull` and `sync`.

Every key of the YAML files is described in [docs/config.md](docs/config.md). Editors that
use yaml-language-server (e.g. VS Code's YAML extension) complete and check them against
`.schema/`: the files `iss init` writes start with a `# yaml-language-server: $schema=…` line
pointing there; add the same line to older files. Unknown keys are errors.

## Commands

| command | network | what it does |
|---|---|---|
| `iss status` | no | local changes, conflicts, comments waiting to be posted |
| `iss board` | no | apply edits made on BOARD/TODO lines, refresh BOARD/TODO/INDEX (all workspaces) |
| `iss new work/platform/api "Title #tag !! [2026-12-20] est:2h"` | no | new local issue, created in GitLab on next sync (in a [local repo](#local-issues): numbered at once) |
| `iss delete <address>` | no | delete an issue of a local repo, or a new one not yet created in GitLab, and its TODO.md lines; GitLab issues are refused (close them). See [Issue addresses](#issue-addresses) |
| `iss check` | yes | which servers are reachable right now (and which have no `username:`); local remotes show as `local` |
| `iss boards <group-or-repo> [-r remote]` | yes | print existing GitLab boards as `columns:` config |
| `iss pull [workspace] [-r remote]` | yes | fetch and merge; never writes to GitLab |
| `iss sync [workspace] [-r remote] [-n]` | yes | pull, then push your changes, comments and new issues. `-n` = dry run: reports what would happen, writes no file. `--project-labels` / `--group-labels`: see Labels |
| `iss pull --all-closed` | yes | also fetch closed issues older than `closed_days` (once, e.g. after a fresh checkout); BOARD.md still shows only recent ones |
| `iss schema` | no | rewrite `.schema/` (after upgrading iss) |
| `iss labels [workspace] [-r remote] [--create-group]` | yes | which column/priority labels each repo is missing, or has only at project level; `--create-group` creates them in the repo's group |
| `iss serve [--host ADDR] [--port N] [--open] [--allow-origin URL]` | when asked | run the local [web app](#web-app) on 127.0.0.1 (needs `iss[web]`) |

`-r remote` limits the command to that remote of `iss.yaml` (repeatable on `pull`, `sync`
and `labels`); a name that is not in `iss.yaml` is an error, nothing runs.

`pull` and `sync` commit to git before and after, so `git log` / `git diff HEAD~1`
show what each sync did, and `git revert` undoes it locally. If the issues folder is
inside another repo, those commits go there and contain only the issues folder.

### One writer at a time, and the log

Every command that writes (`status`, `board`, `new`, `delete`, `pull`, `sync`) holds
`.sync/lock` while it runs. A second one waits up to 5 seconds, then stops and says who
holds the lock (`another iss is writing in this folder (cli sync, pid 4242, since
14:03:12); waited 5s, try again`). The lock goes away with the process, even if it's
killed, so there's never a stale lock to delete. Dry runs (`-n`), `check`, `labels` and
`boards` don't take it.

What they change is appended to `.sync/oplog.jsonl`, one JSON line per operation: when,
from where, which issues by [address](#issue-addresses), and each field's old and new value.
`iss new` and `iss delete` add a line (a delete keeps the file's content); `pull` and `sync`
add their report, plus a line per conflict and per skipped remote or refused issue. Edits
you typed on BOARD/TODO lines, comments filed and files numbered in local repos are
logged as `external` by whichever command applied them. Only the last 5000 entries are
kept. The CLI doesn't read the log; it's there for the web app's history and undo.

## Web app

```sh
iss serve                            # http://127.0.0.1:8765 for the issues folder you're in
iss serve --port 8800 --open         # another port; open the browser once it runs
```

`iss serve` needs the `web` extra (see [Install](#install)); without it, it says how to
install it and exits. It serves the app and a JSON API (`/api/...`, described at
`/openapi.json`) from one process until Ctrl+C.

The app itself needs the `npm run build` line of [Install](#install); `iss serve` says so when it is missing.

- It binds `127.0.0.1` unless `--host` says otherwise. Every request
  (API, events, files) must carry `Host: 127.0.0.1:<port>` or `localhost:<port>`, and an
  `Origin`, if sent, must be the server's own; anything else gets 403. That keeps other
  web pages and DNS rebinding away from the local API.
- `--host ADDR` is for a container: run `iss serve --host 0.0.0.0` in it and publish the
  port to the host's loopback only (`127.0.0.1:10042:8765`). The server can't know the
  published port, so with a `--host` that isn't loopback the port in `Host` may be any;
  the name must still be `127.0.0.1` or `localhost`, and an `Origin` must be that same
  `Host`'s. There are still no logins: a port published on another address answers
  nobody (403), and must not be relied on to stay that way.
- One server per issues folder: a second `iss serve` there stops and names the first one's
  URL and pid (held in `.sync/serve/lock`). A port already in use is refused before start.
- At start it reads every issue, TODO.md and the log into memory, then follows changes
  through a file watcher: edits made in your editor, by the CLI or by git show up in the
  app within a moment, over one event stream (`/api/events`).
- It only reads files it didn't write. A change on disk never makes it write anything;
  it writes only when you do something in the app, through the same operations as the
  CLI, under the same `.sync/lock` (logged with origin `app`). An app action waits for a
  running CLI command or sync instead of giving up after 5 seconds.
- Lines you edit on BOARD.md or TODO.md are not applied when you save them: the app
  shows them as pending until you press "Apply list edits" (or until the next command
  or app action that writes, which applies them first, as the CLI always has).
- Network only when you ask: sync (one at a time; Ctrl+C waits for a running one to
  finish), check, labels and boards. At start it also checks which servers are reachable,
  for the top bar.
- Config files are shown, not edited, with every `token:` value replaced by `***`;
  tokens never leave the server. A config broken by hand doesn't stop it: the app shows
  the error and recovers when you fix the file.
- The frontend is built into the package (`src/iss/static/`, not in git). If it is
  missing, `iss serve` says so and still serves the API.
- `--allow-origin http://localhost:5173` (repeatable, loopback origins only) also accepts
  requests from a frontend dev server.

### In a container

The `Dockerfile` builds the frontend and the package, and runs `iss serve --host 0.0.0.0`
on port 8765:

```sh
docker build -t iss .
docker run -d --name iss --user "$(id -u):$(id -g)" \
  -v ~/notes:/notes -e ISS_ROOT=/notes/issues \
  -v ~/.secrets/nsf_token:/run/secrets/nsf_token:ro -e ISS_TOKEN_NSF_FILE=/run/secrets/nsf_token \
  -p 127.0.0.1:8765:8765 iss
```

- Mount the git repo that holds the issues folder, not only the folder: `pull` and `sync`
  commit to it. Run as the user who owns it.
- Your `~/.gitconfig` is not in the container: set `GIT_AUTHOR_NAME`, `GIT_AUTHOR_EMAIL`,
  `GIT_COMMITTER_NAME` and `GIT_COMMITTER_EMAIL`, or the commits are by `iss <iss@localhost>`.
- Publish the port to `127.0.0.1` only. The host's `iss` commands work alongside: the
  write lock is shared through the mounted folder.

## Local issues

A remote with `local: true` has no server: its issues live only in your files. Use it
for your own tasks that should sit on a board next to GitLab issues.

```yaml
# iss.yaml
remotes:
  me: {local: true}           # optional: username: for comments, else your OS user
```

```yaml
# project.yaml
repos:
  mgmt: me:mgmt
```

A local repo is an ordinary repo: one file per issue, columns, BOARD.md, INDEX.md and
TODO.md work as usual. What differs:

- `iss new` gives the issue its number at once (one above the highest, never reused, even
  after a delete; the next number is kept in `.sync/state.json`). A `new-*.md` file you make
  by hand is numbered and renamed by the next command that writes (`iss board` will do).
- Text under `## New comment` is filed under `## Comments` by the next command that
  writes, with your `username:` (or OS user) and the time.
- Nothing is ever pushed: no "not pushed", no conflicts, and tags are free (no label check).
  `iss sync` and `iss pull` leave local repos to the list edits, numbering and comments
  above; `iss check` lists the remote as `✓ me  local`.
- `iss delete` removes a local issue (and its TODO.md lines).
- A local remote takes only `local` and `username`; server keys (`url`, tokens, `timeout`,
  inbox settings…) are refused. It has no `groups:`, and each `me:<path>` names one repo
  across all workspaces.

## Issue addresses

Each issue has an address: `<remote>:<path>#<number>`, e.g. `work:group/api#12` or
`me:mgmt#3`. A new issue not yet created in GitLab is `#new-…` after its file name
(`api/new-fix-login.md` → `work:group/api#new-fix-login`); its address changes once a sync
has created it. If the same `remote:path` is mapped in two places, the address gets the
repo's folder as a suffix, `work:group/api#12@work/platform/api`.

`iss delete` takes an address. It also accepts the short forms `api#12`, `platform/api#12` and `work/platform/api#12`, the
file's path in the issues folder, or the issue's GitLab URL. An address without the
`@` suffix works as long as only one of the copies has that issue; otherwise iss lists
the full addresses to choose from. `iss new` takes `remote:path` in place of
`workspace/project/repo` when that repo is mapped only once.

## Keeping the issues folder in your notes repo

Put the folder inside your notes repo (`iss init ~/notes/issues` doesn't create a
second repo there) and set `ignore_synced: true` in `iss.yaml`. iss then keeps a
marked block in the folder's `.gitignore` listing what iss can rebuild:

| committed | ignored, rebuilt by iss |
|---|---|
| `iss.yaml`, `workspace.yaml`, `project.yaml` | issue folders (`iss pull`) |
| `TODO.md`, `BOARD.md` (your order) | `INDEX.md`, `.sync/base/` (`iss pull`) |
| `.sync/state.json` (inbox memory, list edits, next local numbers) | `.schema/` (`iss schema`) |
| inbox finds from repos you don't mirror (`_assigned/`) | `.sync/oplog.jsonl` (the operation log) |
| local repos' issue folders (nothing can rebuild them) | |

After a fresh checkout, `iss pull` downloads every open issue again;
`iss pull --all-closed` also brings back older closed ones. Edits, new issues and
comments you haven't synced live only in the ignored files, so run `iss sync`
before you leave a machine. Folders committed before you turned the option on stay
tracked until you run `git rm -r --cached` on them once. Keep the token out of the
committed `iss.yaml`: use `token_env` or `token_cmd`, not `token:`.

## Where to edit

**The issue file.** Front matter: `title`, `column`, `closed`, `tags`, `priority`
(0–3), `due`, `estimate`. The body is the description. Under `## New comment` you
write a comment; it's posted on the next sync and then shows up under `## Comments`.
Fields like `url`, `author` and `updated`, and the comments list, are read-only and
are refreshed from GitLab.

**BOARD.md.** Move a line under another `## column`, or change its mark, to move it
to another column. Cross the whole line out (`- [ ] ~~[api#3](…) Title #todo~~`) to
close the issue; remove the `~~` to reopen it. You can also edit the title, `#tags`,
`!`/`!!`/`!!!`, `[YYYY-MM-DD]` or `est:` right on the line. Order within a column is
kept; new items go to the bottom.

**TODO.md** (at the top, next to `iss.yaml`). Your one list across every workspace
and server. Copy issue lines into it from any BOARD.md or INDEX.md: their links are
relative to that file, so iss finds the issue and rewrites the link to the full path
(if the link fits issues in two workspaces, it asks you to use the full path).
Order and group lines under your own headings, and add your own tasks as plain
lines in the same format (`- [ ] send minutes ! [2026-12-09] #meeting`; crossing one
out means dropped). iss refreshes the issue lines in place and syncs your edits to
them (marks, `#column` tags, crossing out, `!`, dates, titles). It never moves,
regroups or rewrites your headings or other lines, and a link it can't resolve is
reported and left alone.

The same issue can appear more than once (in TODO.md twice, or on BOARD.md and in
TODO.md). If you edit the copies differently, nothing is applied for that issue and
the report says so; the lines stay as you typed them until they agree.

Lists are always read and refreshed for all workspaces, even when you sync only one
(`iss sync work`), so an edit on a line is never overwritten. A `TODO.md` inside a
workspace folder is from an older version: it's no longer read, and the report
reminds you to move its lines.

## Column, closed, and marks

Two separate things, like in GitLab:

- **Column**: where the issue sits on the team's board, i.e. which board label it has.
  Shown as the checkbox mark and a `#column` tag.
- **Closed**: GitLab's open/closed state. Shown by crossing the line out.

`[x]` means "in a done column", not closed: an issue can be done and still open.
Closing or reopening never touches labels (like GitLab's Close button).

**Marks are yours**, defined once in `iss.yaml`. When you change a mark, the
first column listed for it is used (add `#todo` on the line to pick another):

```yaml
marks:              # this is the default
  " ": [backlog, todo]
  "/": [doing]
  "h": [on_hold]
  "x": [done]
```

**Columns are per workspace**, in `workspace.yaml`, in board order:

```yaml
columns:
  open: null          # no board label (GitLab's Open list)
  todo: "To Do"
  doing: "In Progress"
  done: "Done"
default_column: open  # issues without a board label
```

Every column needs a mark. If a workspace has none of a mark's columns (say
`[h]` without an on-hold column), that edit is refused and reported; the rest of
the line still syncs. Old `flow:` configs are refused with a pointer to `iss boards`.

## Mapping to GitLab

| markdown | GitLab |
|---|---|
| `#doing` / the mark / the board heading | the column's board label; other board labels are removed |
| `~~…~~` around the whole line | issue closed (remove it to reopen); labels untouched |
| `#tag` | label (spaces in labels become `_`: `#front_end` ↔ `front end`) |
| `!` `!!` `!!!` | `priority::low/medium/high` (configurable) |
| `[2026-12-10]` | due date |
| `est:3h` | time estimate (GitLab counts 1d = 8h) |

### Using your existing GitLab boards

A GitLab board is an ordered list of labels, plus the built-in **Open** list
(no board label) and **Closed** list (that's the closed state, not a column). To
match a board you already have:

```sh
iss boards mygroup -r work         # group board(s); or a repo path for project boards
```

This prints each board as a `columns:` block to paste into `workspace.yaml`. It keeps
the exact label names ("To Do", "In Progress", "QA::Testing"…) and turns them into
short column names (`to_do`, `in_progress`) for your `#tags`. Open becomes
`open: null`. It also lists columns that have no mark yet in `iss.yaml`. On
premium, a board can be limited to certain labels, a milestone or an assignee; the
tool prints that scope so you can copy it into a repo `query:` filter.

**Free vs premium:** labels work the same on both tiers. On free, though, scoped
labels (`a::b`) don't stop an issue from carrying two board labels. iss handles
this either way:
- With more than one board label, the issue counts as being in the column
  furthest along the board, and the sync report warns about it.
- When you change the column, all other board labels are removed, just like
  dragging the card on the GitLab board.

### Labels must exist

GitLab silently creates a **project-level** label when an issue gets one that doesn't
exist, so a typo like `#bakend` becomes a new label. iss checks first (one extra request
per repo per sync) and, by default, **pushes nothing for an issue that would add an
unknown label**; the report names it. Other issues sync normally, and your edit stays in
the file for next time. Ways out:

- create the label in GitLab (best at group level, so group boards can use it), or fix the tag;
- `iss sync --project-labels`: let GitLab create it in the project, for this run;
- `iss sync --group-labels`: iss creates it in the repo's group first
  (needs Maintainer and a token with *Label: Create*);
- per remote in `iss.yaml`: `new_labels: refuse | project | group` (default `refuse`).

Removing labels, or keeping ones the issue already has, is never refused. If the token
can't read labels, iss says so and doesn't check. `iss status` / `iss board` warn offline
about tags that weren't labels at the last sync. Priority and column labels typed as tags
(`#priority::high`, `#status::doing`) are not applied: use `!`s and the mark instead.
`iss labels` checks that the column and priority labels exist at group level.

## Inbox: what needs your attention

After a sync, iss adds lines to `TODO.md` for things you should look at, and marks lines
already there with 💬:

| Trigger | Result |
|---|---|
| issue newly **assigned to you** | new line |
| **new issue** in a watched repo or group | new line |
| you're **@mentioned** in a new comment or the description | new line, or 💬 if already listed |
| **new comment** on an issue in `TODO.md` | 💬 |

New lines go at the end of `## inbox` (created above your first `##` heading if missing).
The first time a trigger runs (a newly watched repo, a username just set), everything that
matches right now goes under `## New import` instead, so you can triage or delete it as a
block. Each thing fires once: deleting a line or a 💬 is remembered. Your own comments never
trigger anything. A `sync -n` reports what it would add.

```yaml
# iss.yaml
remotes:
  work:
    username: jdoe                  # needed for "assigned" and "mentioned"; tokens can't read /user
    inbox: {assigned: server, mentions: server}   # each: mirrored (default) | server
    watch_groups: [team]            # every new issue in this group, mirrored or not
    inbox_workspace: work           # where server-wide finds are stored
```

```yaml
# project.yaml: watch all repos of this project, or one repo
watch: true
repos:
  api: {remote: work, path: group/api, watch: true}
```

By default (`mirrored`) triggers cover only the repos you mirror. `server` and
`watch_groups` also find issues elsewhere on the server; those are downloaded into
`<inbox_workspace>/_assigned/<remote>/<group/path>/` and synced like any issue while they're
assigned to you, open in a watched group, or linked from `TODO.md`. Only the found issues
are downloaded, never their whole project. Token permissions (fine-grained tokens):
`assigned: server` needs *Work Item: Read* at **user** level, `mentions: server` needs
*Todo: Read*; if refused, iss says so and uses the mirrored repos.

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
- A file that fails to parse (bad YAML, unknown column) is reported and skipped;
  everything else still syncs.
- `readonly: true` on a remote: iss never writes to it (only GET requests), and
  `sync` acts as `pull` for it. Pair it with a `read_api` token for a second lock.
- YAML reads `on`, `off`, `yes` and `no` as booleans, so don't use them as remote names.

## Development

```sh
uv sync                          # creates .venv with the dev tools
uv run pre-commit install        # ruff, ruff format and ty on every commit
uv run pytest -q                 # tests, against a fake in-memory GitLab (run by hand); includes
                                 # the server tests (the dev group has the web packages)
uv run python -m iss.schema > docs/config.md   # after changing a config model
```

The web app (`web/`, Vite + SolidJS + TypeScript; Node 22.12+):

```sh
cd web && npm run dev            # http://localhost:5173; Vite proxies /api to port 8765, so run
                                 # `iss serve --allow-origin http://localhost:5173` in the issues folder
npm run typecheck                # tsc
npm test                         # vitest unit tests
npm run e2e                      # build, then the browser test; needs the cached Playwright Chromium
                                 # headless shell (build 1255, for @playwright/test 1.65.2), no download
npm run gen:api                  # after changing src/iss/server/models.py: regenerate the API types
```

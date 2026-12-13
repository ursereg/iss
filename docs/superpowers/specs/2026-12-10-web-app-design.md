# iss web app: design

Date: 2026-12-10. Status: draft, waiting for approval. Reviewed once by a fresh reader; its questions are answered below.

Mockups: https://claude.ai/artifact/XST22SEj57AL4QqMyh2dPY (the frame titled
"Chosen: tabs, split groups, bottom dock" is the agreed layout; "Editing an issue, with
operation log" shows the editor and the log; the A/B/C frames are the rejected alternatives).

Lines marked **(call)** are decisions made while writing this up, not things the user said.
They stand unless corrected.

## Intent

The user works in GitLab and likes its model, but two things are missing there:

1. **One list of their own.** They want to browse issues from the boards of several GitLab
   servers, put the ones they will work on onto their own TODO, and work through them there.
   `iss` already has this as `TODO.md`; the app makes it the main screen.
2. **Their own tasks next to the real issues.** Small management items that belong to no
   GitLab project, but need more than a line (a pasted instruction, notes over time).

And one complaint about GitLab's UI: its elements are too large. The app must show far more
per screen, so that 100+ issues are workable.

It is still a complete front end for `iss`: everything the CLI can do is reachable.

## Goals

- TODO-first: the cross-server TODO list is always one click or key away, and sending an
  issue from a board to the TODO is a single action.
- Dense: 22 px rows, 12 px type, no cards, no padding beyond what separates things.
- Complete: browse, search, create, edit, close, comment, bulk-edit, sync, resolve conflicts,
  check labels, see what happened.
- Local issues: full issues that never go to GitLab, in one or more local repos.
- The markdown files stay the only source of truth. The editor workflow and the CLI keep
  working, at the same time as the app.

## Non-goals

- More than one user, logins, or running it on a server. It binds to `127.0.0.1`.
- Creating or reconfiguring boards, lists or labels in GitLab from the app, beyond what
  `iss labels --create-group` does today. "Managing boards" means working the issues on them. **(call)**
- Editing `iss.yaml` / `workspace.yaml` / `project.yaml` in the app. They are shown read-only;
  the editor with the YAML schema is the better tool. **(call)**
- Syncing assignees, milestones or attachments. `iss` doesn't, so they stay read-only.
- Phone layout. It should not break on a narrow window, but it is designed for a desktop.

## Anti-goals

- A second copy of the truth (a database, a cache that can disagree with the files after a restart).
- Rewriting `TODO.md` beyond the lines the user changed: their order, headings and other
  lines must survive byte for byte, as they do with the CLI today.
- Losing an edit made in the editor because the app wrote over it, or the reverse.
- Large UI elements, modal flows for one-field edits, a Save button.

## Constraints

- Python 3.12, existing dependencies stay; web dependencies are an optional extra.
- Works offline: no CDN fonts or scripts at run time.
- `uv run pytest -q` stays green throughout; the CLI's output and behaviour don't change
  except where this document says so.

## Approaches considered

**Screen layout.** Three were mocked up:

- A: TODO fixed on the right, one source pane (board or list) on the left, detail at the bottom.
- B: separate pages (TODO, Boards, Search, Sync) behind a left rail.
- C: one table of every issue, TODO as a filter.

The user chose a fourth, combining them: a **panel model**. A top bar only (no left rail).
The main area holds views as tabs; a tab can be put beside another, so one or two (sometimes
three) tab groups are visible with movable borders. A bottom dock holds the secondary things.
A was too rigid (one source), B hides the TODO while browsing, C demotes the TODO's order.

**Local issues.** Either a per-repo `local: true` flag, or a remote that has no server. The
user's own framing, "like we have GitLabs, and more than one", is the second: a local remote.
It also avoids a special case wherever a repo's remote is looked up.

**Backend state.** Parse the files on every request, or keep a parsed index in memory and
watch the folder. The index was chosen: several hundred files per request is too slow for a
UI that refilters on every key, and the watcher is needed anyway to show editor and sync
changes live. The index is rebuilt from the files at start, so it is not a second truth.

**Styling.** A styled component library (too large by default, the user's main complaint)
or unstyled primitives with own CSS. Chosen: Kobalte primitives plus plain CSS on a small
token set. **(call, user did not object when it was proposed)**

## Part 1: changes to iss itself

### 1.1 Local remotes

```yaml
# iss.yaml
remotes:
  work: {url: https://gitlab.example.com, token_env: GL_TOKEN}
  me:   {local: true}
```
```yaml
# project.yaml
repos:
  mgmt: me:mgmt
```

- `Remote` gains `local: bool = False`. `url` is required unless `local`. With `local`, the
  token keys, `readonly`, `new_labels`, `inbox`, `watch_groups` and `inbox_workspace` are
  refused as errors, and `username` is allowed (used as the comment author; default: the OS user).
- A repo on a local remote is an ordinary repo: same issue files, the workspace's columns,
  marks and priorities, BOARD.md, INDEX.md, TODO.md. `groups:` on a local remote is an error.
  The `path` is only a name; it must be unique per remote.
- Local repos need no network, so nothing waits for `sync`: **(call)**
  - a new issue gets its number when it is created (`max(existing) + 1`, the next number kept
    in the repo's state so numbers are never reused after a delete);
  - text under `## New comment` is moved under `## Comments` (author, time) by `iss board`,
    `iss sync`, `iss pull`, and by the app on save.
- There is no snapshot to compare with, so a local issue never shows "not pushed", never
  counts as an edit to push, is not matched by `is:unpushed`, and never conflicts.
- Tags are free: no "labels must exist" check, no unknown-tag warning.
- `iss check` lists a local remote as local. `iss sync -r me` is accepted and does the local half.
- With `ignore_synced: true`, local repos' issue folders are **not** ignored: nothing can
  rebuild them. (Today all issue folders are ignored.)

### 1.2 Issue addresses

An issue's address is `<remote>:<path>#<iid>`, e.g. `work:group/api#12`, `me:mgmt#2`. This
is `Repo.ref` plus GitLab's own `#iid`. It does not change when a folder is renamed or a repo
moves between projects, which the current file-path key does.

- An issue not yet created in GitLab has the address `<remote>:<path>#new-<file stem after "new-">`.
  After the sync that creates it, the address changes; sync already reports these renames.
- Short form for display: `<repo name>#<iid>` (`api#12`), as BOARD.md shows today. If two
  repos share a name, the app shows `<project>/<name>#<iid>`.
- Two helpers on `Root`: address of an item, and item for an address (also accepting the
  short form when unique, a file path, and a GitLab issue URL of a known remote).
- **One GitLab repo mapped more than once** (the same `remote:path` in two workspaces or
  projects, e.g. with different `query:` filters) stays allowed; the user doesn't do it now
  but wants the door open. Each mapping has its own files, so the bare address would name
  two of them. Then, and only then, the address takes the mapping as a suffix:
  `work:group/api#12@work/platform/api` (`@<workspace>/<project>/<repo name>`).
  - The suffix form is always accepted, and is what the app shows and links for such repos.
  - A bare address that fits several mappings is not guessed: the resolver returns the
    candidates, and go-to offers them.
  - Log entries store the address and the repo key side by side, so an old entry still
    resolves after a second mapping is added later.
  - `iss status` mentions repos mapped more than once, since their copies can differ.
- The file-path key stays the internal key of `state.json` and the lists. Addresses are for
  the API, the log and people. **(call: no state migration)**

### 1.3 Callable operations

Today `cli.py`'s `cmd_*` functions parse arguments, do the work and print. The work moves
into a module the API can call (`ops.py` **(call on the name)**); `cli.py` keeps argument
parsing and printing. Each operation returns data, not text:

| operation | returns |
|---|---|
| status | changed issues with their changed fields, conflicts, waiting comments, unmapped folders, unknown tags |
| refresh lists (`board`) | report entries |
| new issue | the created item |
| delete issue (address) | report entries |
| edit issue (address, field changes, optional new comment, expected revision) | the item, report entries |
| bulk edit (addresses, one change set) | per-issue result |
| todo: read structure; add line, move line, remove line, add/rename/remove heading, add/edit plain task | the new structure |
| sync / pull (workspaces, remotes, dry run, label mode, all closed; progress callback) | report entries, renames |
| check, labels, boards | what they print today, as data |

- `Report` entries gain a kind (info, warning, refused, conflict) and, where they concern one
  issue, its address. `show()` prints the same text as now.
- Every operation that writes follows the order `cmd_new` uses today: `ingest` pending list
  edits, write, `refresh_lists`, save state.
- **Delete** exists only for local issues and for new issues not yet created in GitLab;
  anything else is refused (GitLab issues are closed, never deleted, as now). It removes the
  file and the TODO.md lines that link to it, in one operation. Closing stays the normal way
  to finish a local issue. The CLI gets it too: `iss delete <address>`.
- **Revision.** An issue's revision is a hash of its file's bytes. An edit carries the revision
  it was based on and is refused if the file has changed since.
- **Lock.** A lock file under `.sync/` is held by any writing operation, CLI or server, so the
  two never interleave. A CLI command that finds it held waits a few seconds, then says who holds it.
- **Changes made outside an operation** (a save in the editor, a hand-made file). The server
  only re-reads; it never writes because a file changed, so it cannot write over a file the
  user has open. **(call)** Consequences:
  - Edits typed on BOARD.md / TODO.md lines stay pending until the next writing operation or
    an explicit "Apply list edits" (what `iss board` does). The app shows that edits are
    waiting, and shows TODO lines as they are in the file.
  - When a writing operation applies them through `ingest`, that is logged as its own entry
    with origin `external`, separate from the operation that triggered it.
  - The same holds for a `## New comment` typed into a local issue and a hand-made `new-*.md`
    in a local repo: handled at the next writing operation or `iss board`.
- **Field-level edit.** `update_frontmatter` exists for front matter; the description and the
  new comment need the same: replace one part of the file, leave the rest untouched.

### 1.4 Operation log

`.sync/oplog.jsonl`, append-only, one JSON object per operation:

- id, time, origin (`app`, `cli`, `sync`, `external` for a change the watcher saw that no
  operation made), kind (edit, bulk, new, close, todo, sync-push, sync-pull, conflict, skipped);
- the addresses it touched; for edits, per address the fields with old and new value
  (description as a line diff); for sync, the report entries.
- A bulk edit is one entry.
- **Pushed state is derived**, not stored: an edit is "not pushed" while the issue still
  differs from its `.sync/base` snapshot in that field.
- **Undo** is offered for `app` and `cli` operations. It is itself logged. What it covers: **(call)**
  - field edits, close and reopen, on GitLab issues that are not pushed: writes the old values
    back if each field still holds the value the operation set; otherwise it refuses and says
    which field has moved on. After a push there is no undo. (Proposed to the user, not objected to.)
  - the same on local issues, with no "pushed" limit: undoable as long as the fields still
    hold the values the operation set and the entry is still in the log.
  - TODO operations (add, move, remove a line; heading changes; plain-task edits): the entry
    stores the change as a diff of `TODO.md`; undo applies it in reverse and refuses if it no
    longer applies cleanly. This keeps the rest of the file byte for byte.
  - new issue: removes the file, if it has not been pushed and has not changed since.
  - delete: the entry stores the file's content and the removed TODO lines (as a diff, like
    other TODO operations); undo puts both back, with the same number.
  - a bulk operation: all of its parts, or none, with the reason.
  - not undoable: conflict resolution and anything sync did. Git has the snapshot from before each sync.
- The CLI writes to the log too, so a terminal `iss sync` shows in the app.
- Kept to the last 5000 entries. Ignored by git under `ignore_synced`. **(call)**

## Part 2: the web app

### 2.1 Running it

- `iss serve [--port N] [--open]`. Binds `127.0.0.1` only. Installed with `iss[web]`
  (FastAPI, uvicorn, watchfiles). Without the extra, `iss serve` says how to install it.
- The built frontend lives inside the Python package and is served by the same process.
  It is not committed; `npm run build` in `web/` produces it, and the README's install steps
  gain that line. If it is missing, `iss serve` says so. **(call)**
- A browser page on another site must not be able to call a local write API: the server
  checks the `Host` and `Origin` headers and rejects anything not its own address. **(call)**
- One server per issues folder; it holds the lock only while writing.

### 2.2 Server

- **Index.** At start, parse everything once (`all_items`, TODO structure, config). A file
  watcher updates the changed entries, debounced.
- **Events.** One server-sent-events stream: issue changed, lists changed, config changed,
  log entry added, sync progress. The browser patches its cache from these.
- **API** (JSON; shapes left to the builder):
  - config: workspaces, projects, repos, columns, marks, priorities, remotes (never tokens);
  - issues: all, in a compact form (address, short ref, title, column, closed, tags, priority,
    due, estimate, updated, conflict, not-pushed fields, TODO heading, comment count, new-comment flag);
  - one issue in full: the above plus description, comments, read-only fields, base values
    of changed fields, revision;
  - edit one issue; bulk edit; new issue;
  - text search over titles, descriptions and comments;
  - TODO: structure, and the todo operations of 1.3;
  - sync: start (one at a time), state; check; labels; boards;
  - log: page through, undo one entry.
- **Sync** runs in a worker thread and reports progress through the callback of 1.3.
  While it runs, edits are queued behind the lock, not refused.
- A config file that fails to load: the server stays up and serves the error, so the app can
  show it instead of a blank page.

### 2.3 Frontend stack

- `web/`: Vite, SolidJS, TypeScript. TanStack Query for server state (fed by the event
  stream), TanStack Table and Virtual for lists, TanStack Router for URLs.
- Kobalte for menus, dialogs, comboboxes, tabs. Plain CSS with tokens (colours, row height,
  type size) as custom properties.
- Font: IBM Plex Sans Condensed for the UI, IBM Plex Mono for the markdown editor, bundled
  (`@fontsource`), not fetched.
- Themes: dark is the designed default; light is a full second palette for bright
  surroundings. Follows the OS, with a toggle that is remembered.
- A density setting (row 20 / 22 / 26 px), default 22. **(call)**

### 2.4 The panel model

```
 iss  [work] [oss] [home]  go to…  filter…          work ok  oss down  5 to push  Pull Sync
┌ TODO ┬ home board ┐ │ ┌ work board ┬ work list ┬ api#12 × ┬ mgmt#2 × ┐
│ tab group 1        │ │ tab group 2                                    │
├────────────────────┴─┴────────────────────────────────────────────────┤
│ [Preview] [Log] [Sync] [Conflicts 1] [Labels]            bottom dock  │
└───────────────────────────────────────────────────────────────────────┘
 key hints                                                    last sync
```

- **Top bar:** workspace switch (sets the default scope of new project views), go-to box
  (address, short ref, or pasted GitLab URL), filter for the focused view, per-remote state
  (reachable, skipped, local), count of edits to push, Pull, Sync, theme.
- **Main area:** tab groups side by side, at most three, borders draggable. A tab is one view.
  Tabs can be moved between groups or split off to the side. No floating or stacked panels.
- **Bottom dock:** one tab strip, resizable, hideable.
- The arrangement (groups, tabs, sizes, dock tab) is remembered in the browser. First start:
  TODO on the left, the first workspace's board on the right, Preview in the dock.
- Every view has a URL, so a tab can be reopened or bookmarked.

### 2.5 Views

**TODO.** `TODO.md` as it is: headings, issue lines, plain task lines, in file order.
- Row: mark, short ref (coloured by remote), title, tags, new-comment flag, priority, due, estimate.
- Edit in place: click or key on mark, priority, due, estimate, tags, title. Cross out to
  close an issue or drop a plain task.
- Reorder by drag or `Alt+↑/↓`; move to a heading; add, rename, remove a heading; add a plain task.
- Remove a line from the TODO (the issue itself is untouched).
- Turn a plain task into a local issue (pick the local repo). **(call)**

**Project view.** Issues of a scope: a workspace, a project, a repo, or all. Several can be open.
- Board mode: the workspace's columns left to right, one row per issue; drag or `m` to move
  between columns; a dot marks issues already on the TODO. A scope spanning workspaces with
  different columns shows List mode only. **(call)**
- List mode: a virtualised table with sortable columns (ref, title, tags, column, priority,
  due, estimate, updated, on-TODO heading), checkboxes, and the bulk bar.
- Shows open issues, plus recently closed as BOARD.md does; a toggle shows all closed.
- Send to TODO: `t` or drag onto a TODO heading in another group; goes to the chosen heading,
  or the last one used.

**Issue editor.** One issue as a tab.
- Title; column; tags (with completion from the repo's known labels, unknown ones flagged as
  `iss` flags them); priority; due; estimate; close/reopen.
- Description as markdown source, with preview and side-by-side.
- Comments read-only, a new-comment box (posted on next sync; for local repos, filed at once).
- Read-only: assignee, milestone, author, updated, link to GitLab, path of the file.
- Delete, for local issues and new issues not yet pushed only, behind a confirmation.
- "Not pushed yet" strip: each field that differs from the last sync, old value shown, with
  Revert per field and a diff for the description.
- Every change is written when the field is left (description: after a pause in typing). No Save button.
- If the file changes underneath (editor, sync), the editor reloads the fields the user is
  not typing in, and for the one they are, shows both versions and lets them choose.

**Dock: Preview.** The selected issue of the focused view: header, the quick fields
(editable), start of the description, latest comment. Enter opens it as an editor tab.

**Dock: Log.** The operation log, newest first; filters (all, not pushed, sync, this issue);
Undo where allowed; Resolve on conflict lines.

**Dock: Sync.** Start sync or pull (all, one workspace, one remote, dry run, with closed,
label mode), live progress, the last report with links to the issues it names.

**Dock: Conflicts.** Issues with a `conflict:` key or merge markers. Per field: mine,
GitLab's, or an edited value; choosing writes the file and removes the conflict entry, as the
README tells the user to do by hand.

**Dock: Labels.** What `iss labels` reports; a button for `--create-group` per remote.

**New issue.** A small dialog from any view (`n`): repo (default from the focused view),
the same one-line syntax as `iss new` (`Title #tag !! [date] est:2h`), optional description.

### 2.6 Filter and search

- The filter box narrows the focused view, as you type, in the browser.
- Syntax follows the task lines: free words (title), `#tag`, `!`/`!!`/`!!!`, `col:doing`,
  `remote:work`, `repo:api`, `due<2026-12-15`, `due:none`, `is:closed`, `is:conflict`,
  `is:unpushed`, `is:todo`, `@me`, `@username`, `@none` (unassigned), `-` in front to negate.
- A search view (a project view with scope "all") adds full-text search over descriptions
  and comments, done by the server.

### 2.7 Bulk edit

On a selection in List mode or the TODO (checkbox, `x`, shift-range, select all filtered):
move to column, add tag, remove tag, set priority, set due date, set estimate, close, reopen,
send to TODO under a heading, remove from TODO, delete (local and not-yet-pushed issues only;
others in the selection are skipped and listed).

- One request, one log entry, one undo.
- Applied per issue with `iss`'s own rules; an issue that can't take the change (its
  workspace has no such column, a conflict is open) is skipped and listed, the rest go through.

### 2.8 Keyboard

Everything has a key; the status line shows the ones for the focused view. `j`/`k` move, `x`
select, `Enter` open as tab, `t` send to TODO, `m` move to column, `e` edit title, `c`
close/reopen, `n` new, `/` filter, `g` go to, `Ctrl+\` split tab aside, `Ctrl+1..3` focus
group, `Ctrl+J` toggle dock, `Ctrl+Z` undo last own operation. Single-letter keys are off
while a text field has focus.

### 2.9 Visual tokens

From the mockups, as the starting point (the mockup link is private to the user):

| token | dark | light |
|---|---|---|
| background | `#171b22` | `#eef0f3` |
| panel | `#1e232c` | `#ffffff` |
| raised / hover | `#272d38` | `#f3f5f8` |
| line | `#343b49` | `#cfd4dc` |
| text | `#d9dee7` | `#1a202b` |
| dim text | `#939cad` | `#566070` |
| link, focus, remote 1 | `#86b6f2` | `#1b5fc4` |
| priority, not pushed, local remote | `#e3ad55` | `#8f5400` |
| done, remote 2 | `#6cc5a4` | `#0f6e52` |
| on hold, conflict, new comment | `#b49cf0` | `#6541c2` |
| selection | `#2b3a55` | `#dbe7fb` |

Row 22 px, type 12 px (status line 11 px, issue title in the editor 14 px), controls 20 px
high with 3 px radius, 1 px lines, 4 px draggable borders. Marks are 11 px squares showing
the user's own mark character. Short refs are coloured by remote.

## Testing

- Part 1: pytest against the fake GitLab, as now. New: local remotes, addresses, each
  operation of 1.3, revision refusal, the lock, the log and undo.
- Server: FastAPI's test client over a temporary issues folder and the fake GitLab.
- Frontend: unit tests for the filter parser, TODO operations and the layout state; a small
  browser test of the main loop (open, send to TODO, edit, bulk edit, undo).

## Order of work

Each is its own plan and can be used when done:

1. Core: local remotes; addresses; operations module with the CLI on top; lock; operation log.
2. Server: `iss serve`, index, watcher, events, API.
3. Frontend shell: panel model, themes, TODO view, project views, Preview, filter, send to TODO.
4. Frontend rest: issue editor, bulk edit, Log and undo, Sync, Conflicts, Labels, new issue, search.

## Left to the builder

- API paths and JSON shapes; module layout inside `src/iss` and `web/`.
- The drag-and-drop library; the markdown renderer for the preview.
- Exact colours and spacing, starting from the mockups' tokens.
- How the lock is implemented on the platforms `iss` runs on.

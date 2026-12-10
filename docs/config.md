# Configuration reference

<!-- generated from the pydantic models in src/iss: `uv run python -m iss.schema > docs/config.md` -->

Unknown keys are errors; leave a key out to get its default. `iss init` and `iss schema` write JSON Schema files to `.schema/` for editor autocompletion.

## iss.yaml

iss.yaml, at the top of the issues folder.

| key | type | default | description |
|---|---|---|---|
| `remotes` | mapping string → [Remote](#remote) | `{}` | GitLab servers, by a name you choose. |
| `defaults` | [Defaults](#defaults) | (defaults) | Defaults for every workspace. |
| `ignore_synced` | boolean | `false` | Keep a block in .gitignore listing what iss can rebuild (issue folders, INDEX.md and .sync/base/ by `iss pull`, .schema/ by `iss schema`), for an issues folder kept inside a notes repo. |
| `marks` | mapping string → list of string | `{" ": ["backlog", "todo"], "/": ["doing"], "h": ["on_hold"], "x": ["done"]}` | Checkbox mark -> board columns. When you change a line's mark, the first column listed for it that the workspace has is used. |

### Remote

A GitLab server, or a local remote (`local: true`) with no server.

| key | type | default | description |
|---|---|---|---|
| `local` | boolean | `false` | A remote with no server: issues live only in these files. |
| `url` | string or null | `null` | Base URL of the server, e.g. https://gitlab.example.com. Required unless `local: true`. |
| `token_env` | string or null | `null` | Environment variable that holds the access token. |
| `token_cmd` | string or null | `null` | Shell command that prints the access token, e.g. "pass show gitlab/work". |
| `token` | string or null | `null` | The access token itself (prefer token_env or token_cmd). |
| `timeout` | number | `10` | Seconds before the server counts as unreachable (VPN off). |
| `readonly` | boolean | `false` | Never write to this server: `sync` only pulls. |
| `username` | string or null | `null` | Your username here; needed for the assigned and mentioned inbox triggers. |
| `new_labels` | `refuse` or `project` or `group` | `"refuse"` | When an edit would add a label the project doesn't have: `refuse` to push it, let GitLab create it in the `project`, or create it in the repo's `group` first. |
| `inbox` | [Inbox](#inbox) | (defaults) | Where the inbox looks for things that need you. |
| `watch_groups` | list of string | `[]` | Groups whose every new issue goes to the inbox, mirrored or not. |
| `inbox_workspace` | string or null | `null` | Workspace that stores inbox finds from repos that aren't mirrored; needed for `server` inbox settings and watch_groups. |

### Defaults

| key | type | default | description |
|---|---|---|---|
| `closed_days` | integer | `30` | Closed issues: the first pull fetches this far back; the board shows them this long. |

### Inbox

| key | type | default | description |
|---|---|---|---|
| `assigned` | `mirrored` or `server` | `"mirrored"` | Issues newly assigned to you: `mirrored` = only in mirrored repos, `server` = anywhere on the server (needs Work Item: Read at user level). |
| `mentions` | `mirrored` or `server` | `"mirrored"` | Comments or descriptions that @mention you: `mirrored` = only in mirrored repos, `server` = anywhere on the server (needs Todo: Read). |

## workspace.yaml

workspace.yaml, in each workspace folder.

| key | type | default | description |
|---|---|---|---|
| `columns` | mapping string → string or null | `{"backlog": "status::backlog", "todo": "status::todo", "doing": "status::doing", "on_hold": "status::on_hold", "done": "status::done"}` | Board columns in board order: column name (used as #tag) -> GitLab label, or null for the one column without a label (like GitLab's Open list). Every column needs a mark. |
| `default_column` | string or null | `null` | Column of issues without a board label. Default: the null column, else the first one. |
| `priority` | mapping integer → string | `{"1": "priority::low", "2": "priority::medium", "3": "priority::high"}` | `!` `!!` `!!!` (1-3) -> GitLab label. |
| `closed_days` | integer or null | `null` | Overrides defaults.closed_days for this workspace. |

## project.yaml

project.yaml, in each project folder.

| key | type | default | description |
|---|---|---|---|
| `repos` | mapping string → [RepoSpec](#repospec) | `{}` | Folder name -> repo, as `<remote>:<group/path>` or the long form. |
| `groups` | list of [RepoSpec](#repospec) | `[]` | GitLab groups whose every repo (subgroups included, archived skipped) is mirrored here, in folders named by the path below the group. `query` and `watch` apply to each of them; a repo also listed under `repos:` keeps that entry. |
| `watch` | boolean | `false` | New issues in every repo of this project go to the inbox. |

### RepoSpec

A repo in project.yaml, long form. Short form: `<remote>:<group/path>`.

| key | type | default | description |
|---|---|---|---|
| `remote` | string | **required** | Name of a remote in iss.yaml. |
| `path` | string | **required** | Project path on that server, e.g. group/api. |
| `query` | mapping string → string or integer or boolean or list of string or integer or null | `{}` | Extra filter for the GitLab issues API, e.g. {scope: assigned_to_me}. |
| `watch` | boolean | `false` | New issues in this repo go to the inbox. |

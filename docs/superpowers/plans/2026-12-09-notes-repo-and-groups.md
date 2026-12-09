# Issues folder inside a notes repo, and GitLab groups — Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** The iss root can live inside another git repo (e.g. a notes repo) that commits only config and user-owned files, with a fresh checkout rebuilt by `iss pull`; and a project folder can mirror every repo of a GitLab group.

**Architecture:** `vcs.py` finds the enclosing repo with `git rev-parse` and commits only the iss root's paths. A new `layout.py` knows which folders iss owns: it reports issue folders no repo maps to and keeps a marked block in the root `.gitignore`. `project.yaml` gets `groups:`; the projects of each group are fetched during pull/sync, stored in `state.json` (`groups`), and turned into ordinary `Repo`s by `Root`, so offline commands see them. `iss pull/sync --all-closed` drops the closed-issue window for one run.

**Tech Stack:** Python 3.12, pydantic 2, requests, pyyaml, pytest + `tests/fake_gitlab.py`, git CLI.

**Spec:** no separate document; the decisions agreed in conversation are listed under Global Constraints.

**Run tests with:** `.venv/bin/python -m pytest -q` (baseline: 135 passed). Regenerate the config reference with `.venv/bin/python -m iss.schema > docs/config.md` after any config model change (`test_config_docs_up_to_date` checks it).

## Global Constraints

- Nothing iss does deletes a user folder or file. Unmapped folders are reported, never removed.
- Auto-commits: when the iss root is inside any git work tree (its own or a parent's), `pull`/`sync` commit before and after, staging and committing **only paths under the iss root**. Changes the user staged outside the iss root stay staged and are not committed. No work tree, or no `git` binary → no commit, as today.
- `iss init <dir>`: runs `git init` only when `<dir>` is not already inside a git work tree; otherwise prints `inside the git repo at <top>; iss commits its own folder there`.
- `--all-closed` exists on `pull` and `sync`; it fetches closed issues with no `updated_after` for that run only. The BOARD.md closed cutoff (`closed_days`) is unchanged by it.
- `project.yaml` `groups:` is a list of the same specs as `repos:` values (`<remote>:<group/path>` or long form `{remote, path, query, watch}`); `query` and `watch` apply to every repo found in it.
- Group listing: subgroups included, archived projects skipped (`GET /groups/:id/projects?include_subgroups=true&archived=false&with_issues_enabled=true`).
- Folder of a group repo: its path relative to the group, as nested folders (`group/a/api` in group `group` → `<project>/a/api/`); link text and INDEX headings use that relative name (`a/api#12`).
- Precedence: explicit `repos:` entries first, then `groups:` in listed order; a remote+path already mapped is skipped. Two different paths wanting the same folder name in one project folder → `UserError` naming both and suggesting an explicit `repos:` entry with another name.
- Stored listing: `state.json` `groups: {"<remote>:<group path>": [project paths, sorted]}`. Never listed → the group contributes no repos and `iss status` reports `group <remote>:<path> not listed yet; run iss pull`. A listing that fails (ApiError) is reported and the stored list is kept.
- Unmapped folder: a directory under a workspace's project folder (one with `project.yaml`), other than the project folder itself, that directly contains `*.md` files and is not the `dir` of any repo. Reported by `status`, `pull` and `sync` as `<rel path>/: not mapped to any repo; not synced (move or delete it)`.
- `.gitignore` block: opt-in with `iss.yaml` `ignore_synced: true` (default `false`). Root `.gitignore`, between `# >>> iss: generated, edits here are overwritten` and `# <<< iss`, one anchored path per line, sorted: `/.schema/`, `/.sync/base/`, every non-catch-all repo dir (`/<ws>/<project>/<name>/`), every project's `/<ws>/<project>/INDEX.md`. Not listed: `iss.yaml`, `workspace.yaml`, `project.yaml`, `TODO.md`, `BOARD.md`, `.sync/state.json`, catch-all folders (`_assigned/`; their issues aren't always re-fetched). Written by `board`, `status`, `pull`, `sync` (not on a dry run) only when it changes; with `ignore_synced: false` an existing block is removed. Text outside the markers is never touched.

## Review Focus

1. A parent repo with unrelated staged changes: an iss pull must not commit them nor unstage them. → Task 1 test.
2. Fresh checkout (no issue folders, no `.sync/base/`, `state.json` present): `iss pull` downloads every open issue and reports them as new, no crash on missing dirs. → Task 5 test.
3. A group project archived or moved after it was mirrored: no crash, folder kept and reported as unmapped. → Task 4 test.
4. `iss new work/proj/a/api "…"` for a nested group repo must find the repo (today it splits on every `/`). → Task 3 test.
5. Dry-run `pull` with a new group member: reports what it would download, writes no `state.json` and no `.gitignore`. → Task 3 and Task 5 tests.

---

### Task 1: Commits inside a parent repo

**Files:**
- Modify: `src/iss/vcs.py`
- Modify: `src/iss/cli.py:394-406` (`cmd_init`)
- Test: `tests/test_iss.py`

**Interfaces:**
- Produces: `git_top(path: Path) -> Path | None` in `vcs.py` (resolved `git rev-parse --show-toplevel` run in `path`; `None` when git is missing or it fails). `git_commit(root, msg)` keeps its signature.

- [ ] **Step 1: Write the failing tests**

```python
def test_commits_into_parent_repo_only_own_paths(tmp_path, monkeypatch, env):
    # env's root is tmp_path/"issues" with its own .git from init: replace it by a parent repo
    root, a, b = env
    shutil.rmtree(root / ".git")
    subprocess.run(["git", "init", "-q", str(tmp_path)], check=True)
    (tmp_path / "note.md").write_text("mine\n")
    subprocess.run(["git", "-C", str(tmp_path), "add", "note.md"], check=True)
    a.add_issue("group/api", "Fix login")
    run("pull")
    log = subprocess.run(["git", "-C", str(tmp_path), "log", "--name-only", "--format=%s"],
                         capture_output=True, text=True).stdout
    assert "iss: pull" in log and "issues/work/example/api/1-fix-login.md" in log
    assert "note.md" not in log
    staged = subprocess.run(["git", "-C", str(tmp_path), "diff", "--cached", "--name-only"],
                            capture_output=True, text=True).stdout
    assert staged.strip() == "note.md"

def test_init_inside_repo_does_not_nest(tmp_path, capsys):
    subprocess.run(["git", "init", "-q", str(tmp_path)], check=True)
    run("init", str(tmp_path / "issues"))
    assert not (tmp_path / "issues" / ".git").exists()
    assert "inside the git repo at" in capsys.readouterr().out
```

(add `import subprocess` to the test module.)

- [ ] **Step 2: Run to verify they fail**

Run: `.venv/bin/python -m pytest -q tests/test_iss.py -k "parent_repo or does_not_nest"`
Expected: FAIL (no commit in the parent repo; nested `.git` created).

- [ ] **Step 3: Implement**

`git_commit`: return if `git_top(root.dir)` is None; otherwise `git -C root.dir add -A -- .`, check `diff --cached --quiet -- .`, and `commit -q -m msg -- .` (pathspec form = `--only`, so other staged paths are left alone). Keep the fallback identity. `cmd_init`: after creating files, `top = git_top(d)`; `git init` only when `top is None`, else print the message from Global Constraints.

- [ ] **Step 4: Run the full suite**

Run: `.venv/bin/python -m pytest -q`
Expected: all pass (`test_full_flow` still sees `root/.git`).

- [ ] **Step 5: Commit** — `vcs: commit into an enclosing repo, only the iss folder`

### Task 2: `--all-closed`

**Files:**
- Modify: `src/iss/cli.py` (argument on `pull`/`sync`, pass to `sync_repo`)
- Modify: `src/iss/sync.py:21-75` (`sync_repo`)
- Test: `tests/test_iss.py`

**Interfaces:**
- Produces: `sync_repo(..., listing=None, all_closed: bool = False)`; `args.all_closed`.

- [ ] **Step 1: Write the failing test**

```python
def test_all_closed_fetches_old_closed_but_board_hides_them(env, capsys):
    root, a, b = env
    a.add_issue("group/api", "Ancient", state="closed")
    a.issue("group/api", 1)["updated_at"] = "2024-01-01T00:00:00.000Z"
    run("pull")
    assert not list((root / "work" / "example" / "api").glob("1-*.md"))
    run("pull", "--all-closed")
    assert issue_file(root, "api", 1).exists()
    assert "Ancient" not in (root / "work" / "BOARD.md").read_text()
```

- [ ] **Step 2: Run to verify it fails** — `-k all_closed`; expected: argparse error / FAIL.
- [ ] **Step 3: Implement** — `--all-closed` flag (help: `fetch every closed issue, not only the closed_days window`); in `sync_repo`, when `all_closed`, list closed issues without `updated_after`.
- [ ] **Step 4: Run the full suite** — all pass.
- [ ] **Step 5: Commit** — `pull/sync: --all-closed fetches every closed issue once`

### Task 3: `groups:` in project.yaml

**Files:**
- Modify: `src/iss/config.py` (`ProjectConfig.groups`, `Repo.group`, `Workspace.groups`, `Root` expansion, `GroupRef`)
- Modify: `src/iss/state.py` (`SyncState.groups`)
- Modify: `src/iss/gitlab.py` (`group_projects`)
- Modify: `src/iss/sync.py` (`refresh_groups`)
- Modify: `src/iss/cli.py` (`cmd_sync` calls `refresh_groups` per remote; remotes that only have groups are included; `cmd_new` splits `where` with `split("/", 2)`; `cmd_status` reports unlisted groups)
- Modify: `tests/fake_gitlab.py` (`archived` per project, `add_project(path)`, `archive(path)`, route `GET /groups/:g/projects`)
- Modify: `docs/config.md` (regenerate)
- Test: `tests/test_iss.py`, `tests/test_state.py`

**Interfaces:**
- Produces:
  - `ProjectConfig.groups: list[RepoSpec]` (description: `GitLab groups whose every repo (subgroups included, archived skipped) is mirrored here, in folders named by the path below the group.`).
  - `@dataclass GroupRef: project: str; spec: RepoSpec` with `ref -> "<remote>:<path>"`; `Workspace.groups: list[GroupRef]`.
  - `Repo(..., group: str | None = None)` (the group ref it came from).
  - `Root.apply_group(ws: Workspace, g: GroupRef, paths: list[str]) -> list[Repo]` — replaces the repos of `g` in `ws.repos` with one per path (precedence and collision rules from Global Constraints), returns them.
  - `SyncState.groups: dict[str, list[str]]` (description: `Group ref -> project paths found at the last listing.`).
  - `GitLab.group_projects(group: str) -> list[str]` — sorted `path_with_namespace`.
  - `refresh_groups(root, gl, remote: str, wss: list[Workspace], rep: Report) -> None` in `sync.py` — lists each group of that remote, stores the list in `root.state.groups` (in memory; saved only on non-dry runs by the existing `save_state`), calls `apply_group`, reports `+ <name> (new in group <ref>)` and `- <name> left group <ref> (archived or moved); folder kept`.

- [ ] **Step 1: Write the failing tests**

```python
def test_group_mirrors_subgroups_skips_archived(env, capsys):
    root, a, b = env
    (root / "work" / "example" / "project.yaml").write_text("groups:\n  - a:grp\n")
    a.add_issue("grp/api", "Top")
    a.add_issue("grp/sub/web", "Nested")
    a.add_issue("grp/old", "Gone"); a.archive("grp/old")
    run("pull")
    proj = root / "work" / "example"
    assert next((proj / "api").glob("1-*.md")) and next((proj / "sub" / "web").glob("1-*.md"))
    assert not (proj / "old").exists()
    assert "[sub/web#1](example/sub/web/1-nested.md)" in (root / "work" / "BOARD.md").read_text()
    run("new", "work/example/sub/web", "Offline new")  # nested name found offline, from state
    assert "new in group a:grp" in capsys.readouterr().out

def test_group_explicit_repo_wins_and_collision_is_an_error(env, capsys):
    root, a, b = env
    (root / "work" / "example" / "project.yaml").write_text(
        "repos:\n  api: a:grp/api\ngroups:\n  - a:grp\n  - a:other\n")
    a.add_issue("grp/api", "One"); a.add_issue("other/api", "Two")
    assert main(["pull"]) == 2
    assert "grp/api" in capsys.readouterr().err or "other/api" in capsys.readouterr().out

def test_group_listing_dry_run_and_unlisted_status(env, capsys):
    root, a, b = env
    (root / "work" / "example" / "project.yaml").write_text("groups:\n  - a:grp\n")
    a.add_issue("grp/api", "Top")
    run("status")
    assert "group a:grp not listed yet; run iss pull" in capsys.readouterr().out
    run("pull", "-n")
    assert "would download" in capsys.readouterr().out
    assert "groups" not in json.loads((root / ".sync" / "state.json").read_text()) or \
        not json.loads((root / ".sync" / "state.json").read_text())["groups"]
```

In `tests/test_state.py`: extend the round-trip test so `groups` survives save/load. Check how `main` reports a `UserError` (exit code and stream) in an existing test before fixing the asserts of the collision test, and make them exact.

- [ ] **Step 2: Run to verify they fail** — `-k group`; expected FAIL (unknown key `groups`).
- [ ] **Step 3: Implement** the interfaces above. `Root.__init__` builds `GroupRef`s from each `project.yaml` (unknown remote → same `UserError` as repos) and calls `apply_group` with `state.groups.get(ref, [])`. In `cmd_sync`, `by_remote` also gets a key for every remote named by a selected workspace's groups; right after `gl.check()` succeeds, call `refresh_groups`, then recompute that remote's repo list from `ws.repos`. Fake route returns `[{"path_with_namespace": p, "archived": bool}]` for projects under the group (subgroups when `include_subgroups=true`), filtered by `archived=false`, paginated with `listing`-style headers.
- [ ] **Step 4: Regenerate `docs/config.md`; run the full suite** — all pass.
- [ ] **Step 5: Commit** — `project.yaml: groups mirror every repo of a GitLab group`

### Task 4: Report unmapped folders

**Files:**
- Create: `src/iss/layout.py`
- Modify: `src/iss/cli.py` (`cmd_status`, `cmd_sync` call the report for the selected workspaces)
- Test: `tests/test_iss.py`

**Interfaces:**
- Produces: `unmapped_dirs(ws: Workspace) -> list[Path]` (rule in Global Constraints, sorted), `report_unmapped(root: Root, wss: list[Workspace], rep: Report) -> None` (report section: the workspace name).

- [ ] **Step 1: Write the failing test**

```python
def test_folder_dropped_from_config_or_group_is_reported_not_deleted(env, capsys):
    root, a, b = env
    a.add_issue("group/api", "Keep me")
    run("pull")
    (root / "work" / "example" / "project.yaml").write_text("repos:\n  infra: b:ops/infra\n")
    run("status")
    out = capsys.readouterr().out
    assert "example/api/: not mapped to any repo; not synced (move or delete it)" in out
    assert issue_file(root, "api", 1).exists()
    run("pull")
    assert "example/api/: not mapped" in capsys.readouterr().out
```

Add a second case to Task 3's group test file: archive `grp/api` after the first pull, pull again → `left group` and `not mapped` both reported, folder still there.

- [ ] **Step 2: Run to verify it fails.**
- [ ] **Step 3: Implement** `layout.py`; wire into `status` and `pull`/`sync`.
- [ ] **Step 4: Run the full suite.**
- [ ] **Step 5: Commit** — `status/sync: report issue folders no repo maps to`

### Task 5: `.gitignore` block and README

**Files:**
- Modify: `src/iss/config.py` (`RootConfig.ignore_synced: bool = False`, description: `Keep a block in .gitignore listing what iss pull rebuilds (issue folders, INDEX.md, .schema/, .sync/base/), for an issues folder inside a notes repo.`)
- Modify: `src/iss/layout.py` (`ignore_lines`, `write_gitignore`)
- Modify: `src/iss/cli.py` (call `write_gitignore` from `board`, `status`, and non-dry `pull`/`sync` before the final commit)
- Modify: `README.md` (new section "Keeping the issues folder in your notes repo"), `docs/config.md` (regenerate)
- Test: `tests/test_iss.py`

**Interfaces:**
- Consumes: `Repo.catchall`, group repos from Task 3.
- Produces: `ignore_lines(root: Root) -> list[str]`, `write_gitignore(root: Root) -> bool` (True if the file changed).

- [ ] **Step 1: Write the failing tests**

```python
def test_gitignore_block_written_updated_and_removed(env):
    root, a, b = env
    gi = root / ".gitignore"
    gi.write_text("my-own\n")
    cfg = (root / "iss.yaml").read_text()
    (root / "iss.yaml").write_text(cfg + "ignore_synced: true\n")
    run("board")
    text = gi.read_text()
    assert text.startswith("my-own\n")
    assert "/work/example/api/\n" in text and "/work/example/INDEX.md\n" in text
    assert "/.sync/base/\n" in text and "TODO.md" not in text and "BOARD.md" not in text
    (root / "iss.yaml").write_text(cfg)
    run("board")
    assert gi.read_text() == "my-own\n"

def test_fresh_checkout_rebuilt_by_pull(env, capsys):
    root, a, b = env
    a.add_issue("group/api", "Open one")
    run("pull")
    shutil.rmtree(root / "work" / "example" / "api")
    shutil.rmtree(root / ".sync" / "base")
    run("pull")
    assert issue_file(root, "api", 1).exists()
    assert "new “Open one”" in capsys.readouterr().out
```

Also: a dry-run `pull` with `ignore_synced: true` on a root without `.gitignore` creates none.

- [ ] **Step 2: Run to verify they fail.**
- [ ] **Step 3: Implement**, then write the README section: what to commit vs what is rebuilt (table from Global Constraints), `ignore_synced: true`, `git rm -r --cached` once for folders committed before turning it on, `iss sync` before leaving a machine (unsynced edits and new issues live only in the ignored files), `--all-closed` after a fresh checkout, tokens via `token_env`/`token_cmd` (never `token:` in a committed `iss.yaml`), and the auto-commit behaviour in a parent repo. Add `--all-closed` to the commands table and `groups:` to the Layout section.
- [ ] **Step 4: Regenerate `docs/config.md`; run the full suite.**
- [ ] **Step 5: Commit** — `ignore_synced: .gitignore block for a notes repo; README`

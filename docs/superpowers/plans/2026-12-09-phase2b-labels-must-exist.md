# Phase 2b: labels must exist — Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Stop iss from silently creating project-level labels: an issue whose push would add a label that doesn't exist is held back (default), unless the remote's policy or a flag says to let GitLab create it in the project or to create it in the group first; plus offline warnings, a guard against priority/column labels typed as tags, and an `iss labels` check command.

**Architecture:** A per-repo `LabelGate` built at the start of `sync_repo` from `GET /projects/:id/labels` (own + ancestor groups) decides, before each push or issue creation, whether the labels it would add are allowed. The known names are cached in `state["labels"][repo.key]` for offline warnings. The fake GitLab learns labels (project/group stores, auto-create like gitlab.com).

**Tech Stack:** Python 3.9+, `requests`, `pyyaml`, pytest + `tests/fake_gitlab.py`.

**Spec:** `docs/superpowers/specs/2026-12-08-global-list-design.md`, section 3b.

**Run tests with:** `uv run --no-project -q --with requests --with pyyaml --with pytest python -m pytest -q`

## Global Constraints

- Policy values: `refuse` (default), `project`, `group`; per remote `new_labels:` in iss.yaml; any other value → `UserError`. `iss sync --project-labels` / `--group-labels` (mutually exclusive) override every remote for that run.
- Refused issue: nothing is pushed for it (fields, labels, estimate, comment); local edits stay in the file and are retried next sync. Other issues sync normally.
- Refusal report text contains: the label name(s), `doesn't exist`, the repo path, and `--project-labels / --group-labels`.
- Group label creation: `POST /groups/:parent/labels` with `{"name": …, "color": "#6699cc"}`, parent = `repo.path` minus its last segment. A repo directly under a user namespace (no `/`) or a refused POST → issue not pushed, reported.
- Labels unreadable (401/403/404 on the list): report `can't read labels (token needs Label: Read); new labels not checked` once per repo and behave as `project`.
- Existing tests keep today's behaviour: the `env` fixture sets `new_labels: project` on remotes `a` and `b`; new tests opt into `refuse`/`group`.

## Review Focus

1. A refused issue that also has a pending `## New comment` must not post the comment and must keep it in the file for next time. → test in Task 2.
2. A new local issue (`iss new … #typo`) with an unknown tag must not be created under `refuse` and its `new-*.md` file must stay. → test in Task 2.
3. Removing a label, or keeping labels the issue already has, must never be refused (only *added* labels are checked). → test in Task 2.
4. `sync -n` with `--group-labels` must create no group label. → test in Task 2.
5. A line tag equal to a priority label must not end up as a tag *and* must not change priority silently. → test in Task 3.

---

### Task 1: Fake GitLab knows labels; client methods

**Files:**
- Modify: `tests/fake_gitlab.py` (state, routes, auto-create in `add_issue` and issue PUT/POST)
- Modify: `iss.py` `class GitLab` (after `boards`, l.~409)
- Modify: `tests/test_iss.py` `env` fixture (`new_labels: project` on `a` and `b`)
- Test: `tests/test_iss.py`

**Interfaces:**
- Fake: `FakeGitLab.labels: dict[tuple[str, str], set[str]]` keyed `("projects"|"groups", path)`; `FakeGitLab.add_label(kind: str, path: str, name: str)`; `FakeGitLab.known(path) -> dict[str, bool]` (name → is_project_label; project's own + every ancestor group path); flags `labels_forbidden: bool` (403 on label GET), `group_labels_forbidden: bool` (403 on group label POST). Routes: `GET /projects/:id/labels`, `GET /groups/:id/labels`, `POST /groups/:id/labels` (`{name,color}` → 201 label; existing name → 409). Any label put on an issue that `known(path)` lacks is created as a project label (gitlab.com behaviour).
- Client: `GitLab.labels(proj: str) -> list[dict]` (each with `name`, `is_project_label`; paginated via `pages`), `GitLab.create_group_label(group: str, name: str) -> dict`.

- [ ] **Step 1: Write failing tests:**

```python
def test_fake_and_client_labels(env, capsys):
    root, a, b = env
    a.add_label("groups", "group", "status::doing")
    a.add_issue("group/api", "Thing", labels=["mine"])
    gl = iss.GitLab("a", {"url": a.url, "token": "secret"})
    got = {l["name"]: l["is_project_label"] for l in gl.labels("group/api")}
    assert got == {"status::doing": False, "mine": True}
    gl.create_group_label("group", "new")
    assert "new" in {l["name"] for l in gl.labels("group/api")}
    a.group_labels_forbidden = True
    with pytest.raises(iss.ApiError):
        gl.create_group_label("group", "other")
```

- [ ] **Step 2: Run** — Expected: FAIL (`AttributeError: 'FakeGitLab' object has no attribute 'add_label'`).
- [ ] **Step 3: Implement** fake + client + fixture change.
- [ ] **Step 4: Run** full suite — Expected: all pass.
- [ ] **Step 5: Commit** `git commit -am "labels: fake GitLab label store, client methods"` (+ trailer).

---

### Task 2: `LabelGate` — refuse / project / group on push and create

**Files:**
- Modify: `iss.py` — new `LabelGate`; `Root.__init__` (`state.setdefault("labels", {})`, validate `new_labels`); `sync_repo` (build gate, new-issue check), `sync_issue` (check before push), `create_issue` (extract `new_issue_labels`), `cmd_sync` + argparse (`--project-labels`/`--group-labels`)
- Test: `tests/test_iss.py`

**Interfaces:**
- Consumes: Task 1 client methods.
- Produces:
  - `new_issue_labels(ws: Workspace, rec: dict) -> list[str]` (tags + column label + priority label; used by `create_issue` and the gate).
  - `class LabelGate: __init__(self, gl: GitLab, repo: Repo, policy: str, rep: Report, dry: bool)` — fetches labels, stores `root.state["labels"][repo.key]` via a `known` attribute the caller saves (`gate.known: set[str] | None`); `admit(self, names: set[str], what: str) -> bool` (`what` e.g. `"#3"` or `"new-thing.md"` for the report).
  - `sync_repo(..., held, policy: str)`; `sync_issue(..., gate: LabelGate)`.
- Pinned: only labels in `add_labels` (and a new issue's labels) are checked. Under `refuse`, a refused existing issue goes down the "not pushing" path (merged values written locally, base saved) with the refusal report instead of the "push with iss sync" hint.

- [ ] **Step 1: Write failing tests** (each sets the policy by rewriting `new_labels: project` in iss.yaml for remote `a`, or via flag):
  - `test_unknown_label_refused_issue_kept_comment_kept` — tag `#typo` + `## New comment` text on api#1; `sync -r a` → output has `"typo"`, `"doesn't exist"`, `"group/api"`, `"--project-labels / --group-labels"`; GitLab labels unchanged, no note posted; file still has `typo` in tags and the comment under `## New comment`; another issue's title edit in the same run is pushed.
  - `test_refused_new_issue_not_created` — `iss new work/example/api "X #typo"` → `sync -r a` → no issue created, `new-x.md` exists.
  - `test_existing_and_removed_labels_never_refused` — issue with label `old` (created via fake), remove `old` and change title → pushed under `refuse`.
  - `test_project_labels_flag_lets_gitlab_create` — `sync -r a --project-labels` → `typo` on the issue, project label in `a.known("group/api")`.
  - `test_group_labels_creates_in_parent_group_and_dry_run_creates_nothing` — `sync -r a --group-labels -n` → no group label; `sync -r a --group-labels` → `("groups","group")` has `typo`, issue has it, `known` says group label.
  - `test_group_label_forbidden_holds_issue` — `a.group_labels_forbidden = True` → issue not pushed, report says creating the group label failed.
  - `test_unreadable_labels_reported_and_not_checked` — `a.labels_forbidden = True` under `refuse` → report `can't read labels`, tag pushed anyway.
  - `test_bad_new_labels_value_is_an_error` — `new_labels: sometimes` → `iss.main(["sync"]) == 2`.
- [ ] **Step 2: Run** — Expected: new tests FAIL.
- [ ] **Step 3: Implement** per Interfaces and Global Constraints.
- [ ] **Step 4: Run** full suite — Expected: all pass.
- [ ] **Step 5: Commit** `git commit -am "labels: unknown labels refused by default; --project-labels / --group-labels"` (+ trailer).

---

### Task 3: Priority/column labels typed as tags; offline warnings

**Files:**
- Modify: `iss.py` — `ingest` (tag filtering), new `warn_unknown_tags(root: Root, rep: Report)` called from `cmd_status` and `cmd_board`
- Test: `tests/test_iss.py`

**Interfaces:**
- Consumes: `state["labels"]` cache (Task 2).
- Produces: in `ingest`, a line tag whose original label is in `ws.columns.labels` or `ws.prio.rev` is dropped from the tag update and reported: priority → `use !, !! or !!! for priority`; column → `use the mark or #<column> for the column`. `warn_unknown_tags` reports `<file>: #<tag> isn't a label in <repo path> yet (as of the last sync)` for every tag in a readable issue file not in the cache; nothing when the repo has no cache entry.

- [ ] **Step 1: Write failing tests:**
  - `test_priority_label_typed_as_tag_is_not_applied` — BOARD line gets `#priority::high` → `iss board` → report contains `use !, !! or !!!`; file `priority: 0`, tags unchanged; after `sync`, GitLab labels unchanged.
  - `test_column_label_typed_as_tag_is_not_applied` — `#status::doing` → report `use the mark or #`; column unchanged.
  - `test_offline_warning_for_unknown_tag` — after a pull, `fm_edit(tags=["typo"])`, `iss status` → `#typo isn't a label in group/api yet`.
- [ ] **Step 2: Run** — Expected: FAIL.
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run** full suite — Expected: all pass.
- [ ] **Step 5: Commit** `git commit -am "labels: no priority/column labels as tags; offline unknown-tag warning"` (+ trailer).

---

### Task 4: `iss labels`

**Files:**
- Modify: `iss.py` — new `cmd_labels`, argparse entry (`workspace*`, `-r/--remote` repeatable, `--create-group`)
- Test: `tests/test_iss.py`

**Interfaces:**
- Consumes: `GitLab.labels`, `GitLab.create_group_label`, `Root`.
- Produces: per repo (report section = `repo.key`): `missing: <label>, …` for column (non-null) and priority labels not in the repo's labels; `project-level only: <label>, …` for those that exist only as project labels; nothing when all are group labels. `--create-group` creates each missing one in the parent group and reports `created group label <name> in <group>`; failures reported, others continue. Unreachable/token problems per remote reported like `sync`.

- [ ] **Step 1: Write failing test** `test_labels_command_lists_and_creates`: group has `status::backlog`; project has `priority::high` (auto-created by an issue); `iss labels -r a` → `missing:` lists `status::todo`, `priority::low`; `project-level only: priority::high`; then `iss labels -r a --create-group` → `("groups","group")` now has `status::todo`, `priority::low`.
- [ ] **Step 2: Run** — Expected: FAIL.
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run** full suite — Expected: all pass.
- [ ] **Step 5: Commit** `git commit -am "labels: iss labels check / --create-group"` (+ trailer).

---

### Task 5: Docs + live check

- [ ] **Step 1: README**: new `new_labels` option, the flags, `iss labels`, the offline warning, priority/column labels not as tags; commands table rows. Commit `README: labels must exist` (+ trailer) after the suite passes.
- [ ] **Step 2: Live check in `try/`** (do not touch the user's list lines; use a fresh test issue line or issue file edits): `./iss labels -r gl` (expect missing `priority::*` at group level, project-level only lists); add tag `typo-check` to an issue file → `./iss sync` → refused, nothing changed on GitLab (check with `gl.py GET … - labels`); remove the tag → `./iss sync` → nothing to do. If the user's token has *Label: Create*, also `./iss labels -r gl --create-group`; otherwise record the refusal message. Report results.

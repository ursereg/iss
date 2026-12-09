# Cleanup: package, checks on commit, pydantic models — Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Turn the single-file `iss.py` into an installable package (`uv tool install .` / `pip install .`) with ruff + ty enforced by pre-commit (pytest run by hand), and pydantic models for every file iss reads (iss.yaml, workspace.yaml, project.yaml, issue front matter, `.sync/state.json`) that both validate and document them.

**Architecture:** Behaviour does not change except where a task says so (unknown keys are now errors; schemas/docs are new). Order: package the file as is → tooling and lint/type fixes → split into modules by pure moves → replace hand-written config checks with models → front matter model and typed records → state model → JSON Schema + generated config reference. The existing 101 tests stay green after every task; they are the safety net for the moves.

**Tech Stack:** Python ≥ 3.12, uv (uv_build backend, `uv.lock` committed), requests, pyyaml, pydantic ≥ 2, pytest, ruff, ty, pre-commit.

**Spec:** none separate; decisions agreed in conversation on 2026-12-09 are in Global Constraints.

**Run tests with (from Task 1 on):** `uv run pytest -q` (≈ 90 s; baseline before Task 1: `uv run --no-project -q --with requests --with pyyaml --with pytest python -m pytest -q` → `101 passed`).

## Global Constraints

- `requires-python = ">=3.12"`; project name `iss`, version `0.1.0`; console script `iss`; `python -m iss` works too.
- Runtime deps: `requests`, `pyyaml`, `pydantic>=2`. Dev dependency group `dev`: `pytest`, `ruff`, `ty`, `pre-commit`, `types-requests`, `types-pyyaml`.
- Install paths documented in README: `uv tool install .`, `pip install .`; development: `uv sync && uv run pre-commit install`.
- pre-commit (commit stage only): ruff check (`--fix`), ruff format, ty check, and the pre-commit-hooks basics (trailing-whitespace, end-of-file-fixer, check-yaml, check-toml, check-added-large-files). ruff/ty run as `local` hooks via `uv run --frozen …` so their versions come from `uv.lock`. pytest is run by hand, never from a hook. No CI.
- Ruff: `line-length = 120`, `target-version = "py312"`, `select = ["E", "F", "W", "I", "UP", "B", "SIM", "RUF"]`, `ignore = ["E741"]` (the code uses `l` for labels throughout). A rule with more than 15 non-auto-fixable findings may be added to `ignore` with a one-line comment why, instead of rewriting code.
- Every config model sets `model_config = ConfigDict(extra="forbid")`, and every field has `Field(description=…)`: the descriptions are the user documentation (Task 7 renders them).
- Config errors are `UserError`s shaped `<where>: <dotted.loc>: <message>` (several joined with `; `), pydantic's `"Value error, "` prefix stripped. `<where>` is `iss.yaml`, `workspace <name>`, or the project.yaml path, as today.
- Existing user-facing error texts that tests match stay matchable: `old \`flow:\` format … iss boards`, `… have no mark; add them to \`marks:\``, column name `… can't be used as #tags`, `several columns have the same label`, `closed must be true or false`, `non-string`, `inbox_workspace is needed`.
- Rendered files (issue files, BOARD.md, INDEX.md, TODO.md) stay byte-identical: `render_issue` and the list renderers are not rewritten.
- `.sync/state.json` written by the current version must load unchanged; keep `json.dumps(…, indent=1, sort_keys=True)` formatting.
- No function-level imports to dodge cycles in Task 3: move the function to the lower module instead.

## Review Focus

1. **Existing user configs that now fail** because of `extra="forbid"` or stricter types (e.g. `timeout: "8"`, a remote with an empty body `work:`): the message must name the file and the key so the user can fix it in one go. → Task 4, `test_error_names_file_and_key`, `test_remote_empty_body`.
2. **Issue files with keys iss doesn't know** (a user added `owner: me`): today they are silently dropped on the next render; now the file is reported and skipped, everything else syncs. → Task 5, `test_frontmatter_unknown_key_refused` + `test_unknown_key_file_skipped_rest_syncs`.
3. **Old `.sync/state.json`** (missing newer keys, or keys no longer used) must load, and saving must not lose data. → Task 6, `test_state_legacy_roundtrip`, `test_state_ignores_unknown_keys`.
4. **Dry runs must not change state** now that state is a model mutated in place: copies must be `model_copy(deep=True)`, not `dict(...)`. → Task 6, `test_dry_run_leaves_state_file_unchanged`.
5. **Front matter shapes hand-typed by users**: `priority: "!!"`, `estimate: 2` (hours), `due: 2026-12-10` (YAML date), `tags: a` (single string), `closed: "true"` (string, refused). → Task 5 tests.

---

### Task 1: Package and pyproject

**Files:**
- Move: `iss.py` → `src/iss/core.py` (`git mv`, no edits except below)
- Create: `src/iss/__init__.py`, `src/iss/__main__.py`, `pyproject.toml`, `uv.lock`, `tests/conftest.py`, `tests/test_cli.py`
- Modify: `tests/test_iss.py`, `tests/test_model.py` (imports only), `.gitignore`, `README.md` (Install + Tests sections)

**Interfaces:**
- Produces: package `iss`; `iss.__version__: str` (from `importlib.metadata.version("iss")`); `iss.core.main(argv: list[str] | None = None)`; console script `iss = "iss.core:main"` (Task 3 changes it to `iss.cli:main`).

- [ ] **Step 1:** `git mv iss.py src/iss/core.py`; drop its shebang. `__init__.py`: module docstring (move the layout docstring from core.py here) + `__version__`. `__main__.py`: `from iss.core import main; main()`.
- [ ] **Step 2:** `pyproject.toml` per Global Constraints (use `uv init --package`'s `uv_build` bound as build-system). `[tool.pytest.ini_options]`: `testpaths = ["tests"]`, `pythonpath = ["tests"]`. `uv lock`.
- [ ] **Step 3:** Tests: replace the `sys.path.insert` lines with `from iss import core as iss` (all `iss.X` references keep working); move the `NO_PROXY`/`no_proxy` setup into `tests/conftest.py`.
- [ ] **Step 4: Write failing test** `tests/test_cli.py::test_version`:
```python
def test_version(capsys):
    with pytest.raises(SystemExit):
        core.main(["--version"])
    assert capsys.readouterr().out.strip() == f"iss {importlib.metadata.version('iss')}"
```
- [ ] **Step 5:** Run `uv run pytest tests/test_cli.py -q` → FAIL. Add `parser.add_argument("--version", action="version", version=f"iss {__version__}")` in `main`. Run again → PASS.
- [ ] **Step 6:** `.gitignore` add `.venv/`, `dist/`, `.ruff_cache/`, `*.egg-info/`. README Install: `uv tool install .` (or `pip install .`), Python 3.12+; Tests: `uv run pytest -q`.
- [ ] **Step 7:** Verify `uv run pytest -q` → `102 passed`; `uv run iss --version` → `iss 0.1.0`; `uv run python -m iss --help` works.
- [ ] **Step 8: Commit** `packaging: src/iss package, pyproject, uv.lock, iss --version`

### Task 2: Ruff, ty, pre-commit

**Files:**
- Create: `.pre-commit-config.yaml`
- Modify: `pyproject.toml` (`[tool.ruff]`, `[tool.ty]`), `src/iss/core.py`, `tests/*.py`

**Interfaces:**
- Consumes: Task 1 layout. Produces: a tree where `uv run pre-commit run --all-files` passes.

- [ ] **Step 1:** Ruff config per Global Constraints. ty: `[tool.ty.environment] python-version = "3.12"`, `extra-paths = ["tests"]`.
- [ ] **Step 2:** `.pre-commit-config.yaml` per Global Constraints (pin pre-commit-hooks with `uv run pre-commit autoupdate`).
- [ ] **Step 3:** `uv run ruff format .` and `uv run ruff check --fix .` (safe fixes only); run tests → `102 passed`; **commit this alone**: `style: ruff format and safe autofixes`.
- [ ] **Step 4:** Fix the remaining `ruff check` findings by hand (unused unpacked variables → `_`; `subprocess.run` without `check` → explicit `check=False` where failure is handled). Fix all `uv run ty check` errors (baseline 19: mostly `not-subscriptable` on `X | None` values that need a narrowing `assert`/`if`). `# ty: ignore[rule]` only with a reason comment.
- [ ] **Step 5:** Verify `uv run pre-commit run --all-files` → all Passed; `uv run pytest -q` → `102 passed`.
- [ ] **Step 6: Commit** `tooling: ruff + ty config, pre-commit hooks; fix findings`

### Task 3: Split core.py into modules (moves only)

**Files:**
- Create under `src/iss/` (line numbers refer to the pre-Task-1 `iss.py`; take whole definitions with their constants):

| module | contents |
|---|---|
| `errors.py` | `Unreachable`, `ApiError`, `UserError` |
| `util.py` | `UNITS`, `parse_dur`, `fmt_dur`, `norm_text`, `norm_due`, `norm_tags`, `slug`, `tagify`, `rel`, `write_if_changed`, `load_yaml` |
| `config.py` | `CONFIG`, `SYNC_DIR`, `DEFAULT_MARKS/COLUMNS/PRIORITY`, `Marks`, `Columns`, `check_marks`, `Priority`, `Repo`, `Workspace`, `INBOX_SCOPES`, `CATCHALL`, `add_catchall`, `check_inbox_cfg`, `Root`, `find_root` |
| `gitlab.py` | `GitLab`, `issue_ref` |
| `issuefile.py` | `MARK_COMMENTS`, `MARK_NEW`, `FIELDS`, `SCALARS`, `from_remote`, `Local`, `split_file`, `parse_body`, `read_local`, `render_issue`, `load_base`, `save_base`, `load_locals`, `update_frontmatter` |
| `merge.py` | `changed_fields`, `has_markers`, `merge3`, `merge_text`, `merge`, `push_payload`, `describe_payload` |
| `report.py` | `Report` |
| `labels.py` | `LABEL_POLICIES`, `LabelGate`, `new_issue_labels`, `label_names`, `tag_label`, `warn_unknown_tags` |
| `lists.py` | `LINE_RE`, `META_RE`, `HEAD_RE`, `BUBBLE`, `parse_line`, `Item`, `collect`, `all_items`, `resolve_link`, `line_attrs`, `render_line`, `ingest`, `regen`, `TODO_HEADER`, `regen_todo`, `refresh_lists` |
| `inbox.py` | `Triggers`, `InboxEvent`, `BUBBLE_ONLY`, `insert_under`, `apply_inbox`, `clear_bubbles`, `todo_keys`, `inbox_server`, `retire_catchall` |
| `sync.py` | `sync_repo`, `sync_issue`, `create_issue` |
| `cli.py` | `git`, `git_commit`, all `cmd_*`, `column_name`, `INIT_*`, `main` |

- Delete: `src/iss/core.py`. Modify: `pyproject.toml` script → `iss.cli:main`, `__main__.py`, tests.

**Interfaces:**
- Produces: the module map above; every later task names these modules.

- [ ] **Step 1:** Move definitions verbatim; add explicit imports per module. If a cycle appears (e.g. `inbox` ↔ `sync`), move the offending helper to the lower module and note it in the commit message.
- [ ] **Step 2:** Tests import from the defining modules (`from iss.config import Columns, Marks`, `from iss.cli import main`, …) instead of `core as iss`.
- [ ] **Step 3:** Verify `uv run pytest -q` → `102 passed`; `uv run pre-commit run --all-files` → Passed; `git log --follow`-friendly: `git diff -M --stat HEAD` shows mostly moves.
- [ ] **Step 4: Commit** `refactor: split core.py into modules (no behaviour change)`

### Task 4: Config models (iss.yaml, workspace.yaml, project.yaml)

**Files:**
- Modify: `src/iss/config.py`, `src/iss/gitlab.py`, `src/iss/labels.py`, `src/iss/inbox.py`, `src/iss/sync.py`, `src/iss/cli.py`
- Create: `tests/test_config.py`; Modify: `tests/test_model.py` (go through models)

**Interfaces:**
- Produces (all in `iss.config`):
  - `LabelPolicy = Literal["refuse", "project", "group"]`, `InboxScope = Literal["mirrored", "server"]` (replace `LABEL_POLICIES`/`INBOX_SCOPES`; argparse choices via `typing.get_args`).
  - `format_errors(e: pydantic.ValidationError) -> str` and `load_model(cls: type[M], path: Path, where: str) -> M` (YAML; empty file → `{}`; raises `UserError(f"{where}: {format_errors(e)}")`).
  - `Inbox`: `assigned: InboxScope = "mirrored"`, `mentions: InboxScope = "mirrored"`.
  - `Remote`: `url: str`; `token_env: str | None`; `token_cmd: str | None`; `token: str | None`; `timeout: float = 10`; `readonly: bool = False`; `username: str | None`; `new_labels: LabelPolicy = "refuse"`; `inbox: Inbox = Inbox()`; `watch_groups: list[str] = []`; `inbox_workspace: str | None`. Validators: at most one token source → `"only one of token_env, token_cmd, token"`; `server` in inbox or non-empty `watch_groups` without `inbox_workspace` → current `inbox_workspace is needed …` text.
  - `Defaults`: `closed_days: int = 30`.
  - `RootConfig`: `remotes: dict[str, Remote] = {}`, `defaults: Defaults = Defaults()`, `marks: dict[str, list[str]] = DEFAULT_MARKS` (a bare string value becomes a one-item list; key must be one character; a column in two marks → current text). A `mode="before"` validator keeps the `non-string` remote-name message.
  - `WorkspaceConfig`: `columns: dict[str, str | None] = DEFAULT_COLUMNS`, `default_column: str | None = None`, `priority: dict[int, str] = DEFAULT_PRIORITY`, `closed_days: int | None = None`. A `mode="before"` validator refuses `flow` (current text); an after validator holds the checks now in `Columns.__init__` (tag-able names, one null, duplicate labels, default exists, column/priority label clash).
  - `RepoSpec`: `remote: str`, `path: str`, `query: dict[str, str | int | bool] = {}`, `watch: bool = False`; a `mode="before"` validator turns `"remote:group/path"` into the dict (no `:` → `"use <remote>:<group/path>"`).
  - `ProjectConfig`: `repos: dict[str, RepoSpec] = {}`, `watch: bool = False`.
  - `Marks(marks: dict[str, list[str]])`, `Columns(cfg: WorkspaceConfig)`, `Priority(cfg: WorkspaceConfig)`: same lookup attributes/methods as today, no validation left in them.
  - `Root.cfg: RootConfig`, `Root.remotes: dict[str, Remote]`; `GitLab(name: str, cfg: Remote)`. All `(rc or {}).get("x")` become attribute access. `check_inbox_cfg` is deleted.

- [ ] **Step 1: Write failing tests** in `tests/test_config.py` (each writes a tmp root and calls `Root(path)` or `load_model`, asserting `UserError` with `match=`):
  - `test_remote_unknown_key_refused`: `inbox_worksapce: work` → `"iss.yaml: remotes.work.inbox_worksapce"`
  - `test_remote_two_token_sources_refused` → `"only one of token_env, token_cmd, token"`
  - `test_remote_yaml_bool_name` (`on:` as a remote) → `"non-string"`
  - `test_error_names_file_and_key`: remote without `url` → `"iss.yaml: remotes.work.url: Field required"`
  - `test_remote_empty_body` (`work:` with nothing) → `"remotes.work"`
  - `test_new_labels_must_be_policy` (`new_labels: maybe`) → `"new_labels"`
  - `test_inbox_server_needs_workspace` → `"inbox_workspace is needed"`
  - `test_repo_short_form`: `ProjectConfig.model_validate({"repos": {"api": "work:group/api"}}).repos["api"] == RepoSpec(remote="work", path="group/api")`
  - `test_repo_short_form_without_colon` → `"<remote>:<group/path>"`
  - `test_marks_bare_string`: `RootConfig.model_validate({"marks": {"x": "done"}}).marks["x"] == ["done"]`
  - `test_unknown_remote_in_project` → `"unknown remote"` (still checked in `Root`)
- [ ] **Step 2:** Rewrite `tests/test_model.py` cases that call `Marks(...)`/`Columns(...)` with raw dicts to build them from `RootConfig`/`WorkspaceConfig`; keep their `match=` strings.
- [ ] **Step 3:** Run `uv run pytest tests/test_config.py tests/test_model.py -q` → new tests FAIL.
- [ ] **Step 4:** Implement the models and switch `Root`, `GitLab`, `LabelGate`, `inbox_server`, `sync_repo`, `cmd_*` to them.
- [ ] **Step 5:** Verify `uv run pytest -q` → all pass (102 + new); `uv run pre-commit run --all-files` → Passed.
- [ ] **Step 6: Commit** `config: pydantic models for iss.yaml, workspace.yaml, project.yaml`

### Task 5: Issue front matter model and typed records

**Files:**
- Modify: `src/iss/issuefile.py`, `src/iss/merge.py`, `src/iss/sync.py`, `src/iss/lists.py` (annotations)
- Create: `tests/test_issuefile.py`

**Interfaces:**
- Consumes: `format_errors` (Task 4).
- Produces (in `iss.issuefile`):
  - `IssueRecord(TypedDict)`: `title: str, description: str, column: str, closed: bool, tags: list[str], priority: int, due: str | None, estimate: int`.
  - `IssueMeta(TypedDict, total=False)`: `iid: int, url: str | None, author: str | None, assignees: list[str], milestone: str | None, updated: str | None, notes_count: int | None, labels_raw: list[str]`.
  - `RemoteRecord(IssueRecord)`: `+ meta: IssueMeta`. `Note(TypedDict)`: `id: int, author: str, created: str, body: str`.
  - `FrontMatter(BaseModel, extra="forbid")`: `iid: int | None`, `repo: str | None`, `title: str` (stripped; empty → `"title is empty"`), `column: str | None`, `closed: bool = False` (`mode="before"`: anything not a real bool → `"closed must be true or false, not …"`), `tags: list[str]` (before: `norm_tags`), `priority: int = 0` (before: `"!!"` → 2, numeric string → int, clamp 0–3, None → 0), `due: str | None` (before: `norm_due`), `estimate: int = 0` seconds (before: `parse_dur`), `conflict: dict[str, Any] | None`, `url/author/milestone/updated: str | None`, `assignees: list[str] = []`.
  - `read_local` validates with `FrontMatter` and builds the `IssueRecord`; column-in-workspace check stays in `read_local`. `render_issue` unchanged. `from_remote` → `RemoteRecord`; `merge`, `push_payload`, `sync_issue`, `line_attrs` annotated with these types.

- [ ] **Step 1: Write failing tests** in `tests/test_issuefile.py`:
  - `test_frontmatter_priority_forms`: `"!!"`→2, `"2"`→2, `5`→3, `None`→0
  - `test_frontmatter_estimate`: `"1h30m"`→5400, `2`→7200
  - `test_frontmatter_due_date_object`: `dt.date(2026, 12, 10)` → `"2026-12-10"`
  - `test_frontmatter_tags_single_string`: `"a"` → `["a"]`
  - `test_frontmatter_closed_string_refused` → `"closed must be true or false"`
  - `test_frontmatter_unknown_key_refused`: `colum: doing` → `ValidationError` mentioning `colum`
  - `test_unknown_key_file_skipped_rest_syncs` (in `tests/test_iss.py`, using `env`): add `owner: me` to one issue file, `sync` → output names that file; another issue's edit is pushed.
- [ ] **Step 2:** Run them → FAIL. Implement. Run → PASS.
- [ ] **Step 3:** Verify `uv run pytest -q` → all pass; `uv run pre-commit run --all-files` → Passed (ty now checks record key access).
- [ ] **Step 4: Commit** `issues: front matter model, typed issue records`

### Task 6: Sync state model

**Files:**
- Create: `src/iss/state.py`, `tests/test_state.py`
- Modify: `src/iss/config.py` (`Root`), `src/iss/inbox.py`, `src/iss/sync.py`, `src/iss/lists.py`, `src/iss/labels.py`, `src/iss/cli.py`

**Interfaces:**
- Produces (in `iss.state`, all `extra="ignore"` so older/newer state files still load):
  - `LineAttrs(TypedDict)`: `title, column: str; closed: bool; tags: list[str]; priority: int; due: str | None; est: str | None; mark: str` (`lists.line_attrs` returns it).
  - `RepoState`: `last_sync: str | None = None`, `inbox: list[str | bool | None] | None = None` (the `[username, watch]` marker), `inbox_flood: bool = False`.
  - `SeenIssue`: `note: int`, `assignees: list[str]`, `mention: bool`.
  - `InboxRemoteState`: `assigned: list[str] | None = None`, `todos: list[int] | None = None`, `groups: dict[str, list[str]] = {}`.
  - `SyncState`: `repos: dict[str, RepoState]`, `rendered: dict[str, LineAttrs]`, `labels: dict[str, list[str]]`, `bubbles: list[str]`, `catchall: dict[str, list[str]]`, `inbox_seen: dict[str, dict[str, SeenIssue]]`, `inbox_remote: dict[str, InboxRemoteState]` (all default empty); `SyncState.load(path: Path) -> SyncState` (missing file → empty); `save(self, path: Path) -> None` (`json.dumps(self.model_dump(mode="json"), indent=1, sort_keys=True)`).
  - `Root.state: SyncState`; every `state["x"]`/`.setdefault`/`.get` becomes attribute access; dry-run copies use `model_copy(deep=True)`.

- [ ] **Step 1: Write failing tests** in `tests/test_state.py`:
  - `test_state_legacy_roundtrip`: a state.json literal in today's format (all seven keys, a `repos` entry with `inbox: ["jdoe", true]`, an `inbox_seen` entry) → `load` → `save` → `json.loads` of the result equals the input
  - `test_state_missing_keys`: `{"repos": {}}` loads with all other fields empty
  - `test_state_ignores_unknown_keys`: `{"old_key": 1}` loads
  - `test_dry_run_leaves_state_file_unchanged` (in `tests/test_iss.py`, `env`): pull, add a new comment upstream and set a username, `sync -n` → `.sync/state.json` bytes unchanged
- [ ] **Step 2:** Run → FAIL. Implement and switch callers. Run → PASS.
- [ ] **Step 3:** Verify `uv run pytest -q` → all pass; pre-commit → Passed.
- [ ] **Step 4: Commit** `state: pydantic model for .sync/state.json`

### Task 7: JSON Schema, generated config reference, README

**Files:**
- Create: `src/iss/schema.py`, `docs/config.md` (generated), `tests/test_schema.py`
- Modify: `src/iss/cli.py` (`schema` command, `cmd_init`, `INIT_*` templates), `README.md`

**Interfaces:**
- Consumes: `RootConfig`, `WorkspaceConfig`, `ProjectConfig` (Task 4).
- Produces (in `iss.schema`):
  - `SCHEMAS: dict[str, type[BaseModel]] = {"iss.schema.json": RootConfig, "workspace.schema.json": WorkspaceConfig, "project.schema.json": ProjectConfig}`
  - `SCHEMA_DIR = ".schema"`; `write_schemas(root: Path) -> list[Path]` (writes `<root>/.schema/*.json`, `json.dumps(indent=2)`, via `write_if_changed`; returns paths changed).
  - `config_markdown() -> str`: `# Configuration reference` (note that it is generated: `python -m iss.schema > docs/config.md`), then one `##` section per file; for each model a table `| key | type | default | description |`; nested models (`Remote`, `Inbox`, `Defaults`, `RepoSpec`) get their own `###` table. `python -m iss.schema` prints it.
  - CLI: `iss schema` (no network) → `write_schemas(find_root())`, prints the paths. `iss init` calls `write_schemas`. Each `INIT_*` template starts with a modeline: `# yaml-language-server: $schema=.schema/iss.schema.json`, `…=../.schema/workspace.schema.json`, `…=../../.schema/project.schema.json`.

- [ ] **Step 1: Write failing tests** in `tests/test_schema.py`:
  - `test_config_docs_up_to_date`: `config_markdown() == (repo / "docs/config.md").read_text()`
  - `test_init_writes_schemas`: after `main(["init", tmp])`, `.schema/iss.schema.json` parses and has `"remotes"` in `properties`; the init `iss.yaml` first line is the modeline
  - `test_init_templates_validate`: `load_model` of each init file succeeds
  - `test_schema_command_idempotent`: `iss schema` twice → second run reports nothing changed
- [ ] **Step 2:** Run → FAIL. Implement; generate `docs/config.md`. Run → PASS.
- [ ] **Step 3:** README: Install (`uv tool install .` / `pip install .`, Python 3.12+); a `## Development` section (`uv sync`, `uv run pre-commit install`, `uv run pytest -q`, regenerate docs with `uv run python -m iss.schema > docs/config.md`); a line under Layout about `.schema/` and editor autocompletion (VS Code YAML extension / yaml-language-server); link `docs/config.md`.
- [ ] **Step 4:** Verify `uv run pytest -q` → all pass; `uv run pre-commit run --all-files` → Passed; `uv tool install --force . && iss --version` works outside the repo.
- [ ] **Step 5: Commit** `docs: JSON Schema for configs, generated config reference, README`

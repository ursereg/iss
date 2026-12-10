# Web app stage 2: server (`iss serve`, index, watcher, events, API) Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Everything in design sections 2.1 and 2.2 plus the server line of Testing: `iss serve` on `127.0.0.1` with Host/Origin checks, an in-memory index rebuilt from the files at start and kept current by a file watcher, one server-sent-events stream, and a JSON API that exposes every operation stages 3–4 (frontend only) will need. Also the two operations stage 1 lacks for that: conflict resolution per field and a batch "undoable?" check. No frontend code, no npm.

**Architecture:** A new subpackage `iss.server` (FastAPI, imported only by `iss serve`, so the CLI never loads web code). `Index` holds parsed issue summaries, the TODO structure, pending list edits, the parsed log and a full-text corpus; it rescans by file signature (mtime, size) whenever the watcher reports a batch or the server finishes an operation, and emits events only for real differences. Every write goes through the stage 1 operations (`ops`, `todo`, `undo`, `remote_ops`) with `origin="app"` and `wait=math.inf`, so writes queue behind the lock instead of failing. Sync runs in one worker thread at a time and publishes progress. The built frontend is served from `src/iss/static/` by the same process.

**Tech Stack:** Python 3.12, FastAPI, uvicorn, watchfiles (optional extra `web`); httpx for FastAPI's `TestClient`; pytest with `tests/fake_gitlab.py`.

**Spec:** `docs/superpowers/specs/2026-12-10-web-app-design.md`, sections 2.1, 2.2, the API needs of 2.3–2.8, and the "Server" line of Testing. Lines marked **(call)** there are decided. Stage 1: `docs/superpowers/plans/2026-12-10-web-app-stage1-core.md` and `docs/superpowers/plans/2026-12-10-web-app-decisions.md`.

## Global Constraints

- Python 3.12. Existing runtime dependencies stay. Web dependencies only in the optional extra `web` (`fastapi>=0.115`, `uvicorn>=0.30`, `watchfiles>=0.24`); the dev group gets the same three plus `httpx>=0.27`, so `uv run pytest -q` runs the server tests. `uv.lock` regenerated with `uv lock`.
- Nothing outside `src/iss/server/` imports fastapi, starlette, uvicorn or watchfiles. `cli.py` imports `iss.server` only inside `cmd_serve`.
- Binds `127.0.0.1` only; there is no `--host` option. Every HTTP request (API, events, static files) passes the Host and Origin check.
- The server never writes because a file changed: the watcher and the index only read (design 1.3 **(call)**). Writes happen only in operations a request asked for.
- Config (`iss.yaml`, `workspace.yaml`, `project.yaml`) is read-only in the API. Tokens never leave the server: the structured config view has no `token`, `token_env` or `token_cmd` key, and in served config text every `token:` value is redacted.
- CLI output and behaviour unchanged except the new `iss serve` (and its line in `iss -h`). Existing test functions unchanged; new tests may be added to existing files (Tasks 2, 3).
- Tests use only the fake GitLab; never a real server or token. Server tests: no sleep longer than 0.1 s (poll with `wait_until`); watcher debounce 30–50 ms in tests; all of `tests/server/` under 30 s.
- Addresses travel in query strings and JSON bodies, never in URL paths (they hold `#`, `/`, `@`).
- Checks for every task (in this order; all must pass before the commit):
  - `uv run pytest -q <the task's test files>` first, then the full `uv run pytest -q` (about 4 minutes);
  - `uv run ruff check <changed files>` and `uv run ruff format --check <changed files>`;
  - `uv run ty check`.
- Commit only the task's files (`git add <files>`); run pre-commit on staged files only. Messages as given per task, ending with the attribution line the session gives.

## Review Focus

1. **A file read half-written.** An editor's atomic save (temp file, rename) or a sync rewriting a file while the watcher fires: the index must not crash or drop other issues; the unreadable file shows as a problem and recovers on the next batch. A `state.json` read mid-write must not be served as a config error. → Task 11 `test_scan_survives_unreadable_file_and_recovers`, `test_reload_retries_once_before_config_error`.
2. **Config broken by hand while the server runs.** The server stays up, serves the error on `/api/config` and `/api/state`, answers 503 with `config_error: true` elsewhere, and recovers on the next save without a restart. → Task 11 `test_config_error_then_recovery`, Task 12 `test_config_error_served_not_crash`.
3. **Another site calling the local API.** DNS rebinding (foreign `Host`), a foreign `Origin`, `Origin: null`, and an `EventSource` from another site must all get 403, also on GET and on static files. → Task 5 tests, Task 12 `test_guard_wired_on_api_and_static`.
4. **The server writing over an edit made in the editor.** A watcher batch, a scan, or the pending-list-edits check must write nothing (no byte, no mtime change) anywhere in the folder. → Task 11 `test_scan_and_pending_write_nothing`, Task 17 `test_live_hand_edit_reaches_stream`.
5. **Edits during a sync.** An edit sent while a sync holds the lock waits and then succeeds (not refused); a second sync start answers 409; stopping the server mid-sync waits for it. → Task 13 `test_edit_waits_behind_held_lock`, Task 16 `test_second_sync_start_is_409`, Task 8 `test_runner_wait_for_running_sync`.

---

## File structure

| file | responsibility |
|---|---|
| `src/iss/server/__init__.py` | `DEFAULT_PORT`, `INSTALL_HINT`, `missing_web_deps()`; imports nothing from the web stack |
| `src/iss/server/models.py` | pydantic request and response models (the API contract; `/openapi.json` is generated from them) |
| `src/iss/server/views.py` | stage 1 data (`Item`, `Root`, `TodoStructure`, `OpEntry`, `Report`) → response models |
| `src/iss/server/index.py` | `Index`: parsed state, rescans by signature, search, pending list edits, log cache |
| `src/iss/server/events.py` | `EventBus`, SSE formatting and stream |
| `src/iss/server/watcher.py` | `Watcher` thread over `watchfiles.watch` |
| `src/iss/server/jobs.py` | `SyncRunner` (one sync at a time, progress) and `RemoteStates` |
| `src/iss/server/security.py` | Host/Origin ASGI middleware |
| `src/iss/server/static.py` | serving `src/iss/static/`, the "frontend missing" page |
| `src/iss/server/context.py` | `ServerContext`: ties index, bus, runner, remote states; `rescan`, `run_op` |
| `src/iss/server/app.py` | `create_app`, lifespan, error handlers |
| `src/iss/server/routes/{read,issues,todo,log,remote}.py` | one `APIRouter` each |
| `src/iss/server/run.py` | uvicorn config, one-server-per-folder lock, `serve()` |
| `src/iss/issuefile.py`, `merge.py`, `ops.py`, `undo.py` | stage 1 additions: comments reader, front-matter key removal, marker split, conflict info/resolve, batch undo status |
| `tests/server/conftest.py`, `tests/server/srv_seed.py` | shared fixtures: seeded folder copied per test, clients |

## Parallel work

Tasks in one wave touch disjoint files and can run at the same time.

| wave | tasks | after |
|---|---|---|
| 0 | 1 | — |
| A | 2, 3, 4, 5, 6, 7, 8 (all disjoint) | 1 |
| B | 9 (after 2), 10 (after 2) — disjoint | |
| C | 11 | 10 |
| D | 12 | 4–8, 11 |
| E | 13, 14, 15 (after 3, 9), 16, 17 (all disjoint) | 12 |
| F | 18 | all |

Task 9 and Task 3 both import from `ops.py`, but only Task 9 edits it. Task 12 creates the four empty routers that 13–16 fill, so wave E never edits `app.py`.

---

### Task 1: Web extra, server package, shared server fixtures

**Files:**
- Modify: `pyproject.toml` (`[project.optional-dependencies] web`, dev group), `uv.lock` (`uv lock`), `.gitignore` (add `src/iss/static/`)
- Create: `src/iss/server/__init__.py`
- Create: `tests/server/conftest.py`, `tests/server/srv_seed.py`, `tests/server/test_server_deps.py`

**Interfaces:**
- Produces:
  - `iss.server.DEFAULT_PORT = 8765`
  - `iss.server.WEB_DEPS = ("fastapi", "uvicorn", "watchfiles")`
  - `iss.server.INSTALL_HINT = "iss serve needs the web extra: uv tool install --reinstall '.[web]' (or: pip install 'iss[web]')"`
  - `iss.server.missing_web_deps() -> list[str]` (names whose `importlib.util.find_spec` is None)
  - `srv_seed.wait_until(cond: Callable[[], object], timeout: float = 5.0, step: float = 0.02) -> object` — returns the first truthy value, `AssertionError` on timeout
  - `srv_seed` address constants: `API1 = "a:group/api#1"` (open, `#doing`, tag `backend`, one comment by bob), `API2 = "a:group/api#2"` (title edited locally → not pushed), `INFRA1 = "b:ops/infra#1"` (closed), `DRAFT = "a:group/api#new-draft-idea"`, `MGMT1 = "me:mgmt#1"` (local, `#ops !!`), `MGMT2 = "me:mgmt#2"`
  - session fixture `seed_template(tmp_path_factory) -> Path`: built once on its own `FakeGitLab` pair with the `env`/`local_env` layout (copy their setup code; session scope can't use the function fixtures; use `pytest.MonkeyPatch.context()` for `TOK`): issues on the fakes, `remote_ops.sync(root, push=False)`, the local edit of `API2`'s title (`ops.edit_issue`), `ops.new_issue` for `DRAFT`, `MGMT1`, `MGMT2`, `ops.refresh`, then `todo.todo_add_heading` `Now` and `Later`, `todo.todo_add(API1, "Now")`, `todo.todo_add(MGMT1, "Now")`, `todo.todo_add_task("call bob #phone", "Later")`. Finally the remotes `a` and `b` in `iss.yaml` point at `http://127.0.0.1:1` (refused at once), so no test using the copy can reach or change a fake; the fakes are stopped.
  - fixture `seeded(tmp_path, seed_template, monkeypatch) -> Path`: `shutil.copytree` of the template to `tmp_path / "issues"`, `TOK` and `ISS_ROOT` set.
- Every `tests/server/test_*.py` except `test_server_deps.py` starts with `pytest.importorskip("fastapi")`.

- [ ] **Step 1: Failing tests** in `tests/server/test_server_deps.py`:
  - `test_missing_web_deps_lists_absent`: monkeypatch `importlib.util.find_spec` to return None for `"watchfiles"` → `missing_web_deps() == ["watchfiles"]`.
  - `test_cli_does_not_import_web_stack`: `subprocess.run([sys.executable, "-c", "import iss.cli, sys; print(sorted(m for m in ('fastapi','uvicorn','watchfiles','starlette') if m in sys.modules))"])` prints `[]`.
  - `test_seed_has_expected_issues`: in `seeded`, `todo_read(root)` has headings `Now`, `Later`; `ops.unpushed_fields` of `API2`'s item is `["title"]`; `MGMT1`'s file exists; `iss.yaml` has no fake URL.
- [ ] **Step 2:** `uv run pytest -q tests/server/test_server_deps.py` → FAIL (no `iss.server`).
- [ ] **Step 3:** Edit `pyproject.toml`, run `uv lock` and `uv sync`, create `src/iss/server/__init__.py`, the fixtures, the `.gitignore` line.
- [ ] **Step 4:** `uv run python -c "import fastapi, uvicorn, watchfiles, httpx"` exits 0; checks → PASS.
- [ ] **Step 5:** Commit `server: web extra, package stub, shared test fixtures`.

---

### Task 2: Comments reader and front-matter key removal

**Files:**
- Modify: `src/iss/issuefile.py`
- Test: `tests/test_issuefile.py` (new test functions only)

**Interfaces:**
- Produces:
  - `class Comment(TypedDict): author: str; created: str; body: str` (`created` as the file shows it, `YYYY-MM-DD HH:MM`)
  - `def read_comments(path: Path) -> list[Comment]` — the part between `MARK_COMMENTS` and `MARK_NEW` (or the end), split at lines matching `^### @(\S+) · (.+?)\s*$`; each body stripped of leading/trailing blank lines; `_none_` or no `MARK_COMMENTS` → `[]`. Tolerates `\r\n`.
  - `def update_frontmatter(path: Path, updates: dict, remove: Sequence[str] = ()) -> None` — as now, plus pops each key in `remove` (missing keys ignored). Existing callers unchanged.

- [ ] **Step 1: Failing tests** `test_read_comments_roundtrip` (file from `render_issue` with two notes → two `Comment`s with the notes' author, `created[:16]` with a space, body), `test_read_comments_none_and_no_marker` (`_none_` → `[]`; `---\ntitle: X\n---\nbody\n` → `[]`), `test_read_comments_after_append_comment` (`append_comment` twice → two entries in order; a body holding a `## heading` line stays in its comment), `test_update_frontmatter_remove_key` (`conflict: {title: x}` removed; other keys and the body byte-identical).
- [ ] **Step 2:** `uv run pytest -q tests/test_issuefile.py` → FAIL.
- [ ] **Step 3:** Implement.
- [ ] **Step 4:** Checks → PASS.
- [ ] **Step 5:** Commit `issuefile: read filed comments; remove front-matter keys`.

---

### Task 3: Batch "undoable?" check

**Files:**
- Modify: `src/iss/undo.py`
- Test: `tests/test_undo.py` (new test functions only)

**Interfaces:**
- Produces: `def undo_status(root_dir: Path, entries: Sequence[OpEntry]) -> dict[str, str | None]` — entry id → None (undoable now) or the refusal text `undo()` would give. Reads the log once (`oplog.read(root_dir)`), loads `Root` once and only if some entry passes the quick checks. `_check_entry` and `_synced_since` gain an optional `log: Sequence[OpEntry] | None = None` (newest first) used instead of reading the file. `undoable(root_dir, entry)` becomes `undo_status(root_dir, [entry])[entry.id]`; its behaviour and existing tests are unchanged.

- [ ] **Step 1: Failing tests** `test_undo_status_matches_undoable` (in `local_env`: an edit, a todo add, a pull run, an `external` entry, an edit already undone, an edit whose field moved on → `undo_status` equals `{e.id: undoable(root, e)}` for all six, and the first two are None), `test_undo_status_reads_log_once` (monkeypatch-wrap `oplog.read` to count calls; `undo_status` over 5 entries → 1 call).
- [ ] **Step 2:** `uv run pytest -q tests/test_undo.py` → FAIL.
- [ ] **Step 3:** Implement.
- [ ] **Step 4:** Checks → PASS.
- [ ] **Step 5:** Commit `undo: check many log entries at once`.

---

### Task 4: Event bus and SSE stream

**Files:**
- Create: `src/iss/server/events.py`
- Test: `tests/server/test_server_events.py`

**Interfaces:**
- Produces:
  - `EventType = Literal["hello", "issues", "lists", "config", "log", "sync", "remotes"]`
  - `@dataclass(frozen=True) class Event: id: int; type: EventType; data: dict`
  - `class EventBus`: `subscribe(fn: Callable[[Event], None]) -> Callable[[], None]` (returns unsubscribe); `publish(type: EventType, data: dict) -> Event` (thread-safe, ids increase by 1 from 1; a subscriber that raises is dropped, the others still get the event); `subscribers: int` property.
  - `def format_sse(ev: Event) -> str` → `f"id: {ev.id}\nevent: {ev.type}\ndata: {json.dumps(ev.data, separators=(',', ':'), ensure_ascii=False)}\n\n"` (JSON escapes newlines, so data is one line).
  - `async def sse_stream(bus: EventBus, hello: dict, heartbeat: float) -> AsyncIterator[str]` — subscribes a callback that hands events to an `asyncio.Queue(maxsize=1000)` through `loop.call_soon_threadsafe`; yields a `hello` event first (not from the bus counter: id 0), then events in order, `": ping\n\n"` after `heartbeat` seconds without one; on queue overflow the stream ends (the client reconnects and refetches); unsubscribes in `finally`.
- Event data, fixed here for all tasks (shapes are the models of Task 10): `hello` `{server: <instance id>, version}`; `issues` `{changed: [IssueSummary], removed: [{key, address}]}`; `lists` `{todo_revision, pending: int}`; `config` `{error: str | null}`; `log` `{entries: [LogEntryView]}` (`undoable` null); `sync` `SyncStateView`; `remotes` `{remotes: [RemoteStateView]}`.

- [ ] **Step 1: Failing tests** `test_publish_reaches_subscribers_in_order`, `test_unsubscribe_stops_delivery`, `test_failing_subscriber_dropped` (other subscriber still receives; `subscribers == 1`), `test_format_sse_data_is_one_line` (title `"a\nb"` → exactly one `data:` line, ends with `\n\n`), `test_stream_hello_events_ping` (`asyncio.run`: heartbeat 0.05, publish from a `threading.Thread` → first chunk has `event: hello`, then the event, then `: ping`), `test_stream_unsubscribes_on_close` (`aclose()` → `bus.subscribers == 0`).
- [ ] **Step 2:** `uv run pytest -q tests/server/test_server_events.py` → FAIL.
- [ ] **Step 3:** Implement.
- [ ] **Step 4:** Checks → PASS.
- [ ] **Step 5:** Commit `server: event bus and server-sent events`.

---

### Task 5: Host and Origin guard

**Files:**
- Create: `src/iss/server/security.py`
- Test: `tests/server/test_server_security.py`

**Interfaces:**
- Produces:
  - `def allowed_hosts(port: int) -> frozenset[str]` → `{"127.0.0.1:{port}", "localhost:{port}"}`
  - `def check_dev_origin(origin: str) -> str` — accepts only `http://127.0.0.1:<n>` or `http://localhost:<n>` (no path, no trailing slash); otherwise `UserError(f"--allow-origin takes a loopback origin like http://localhost:5173, not {origin}")`
  - `def allowed_origins(port: int, extra: Sequence[str] = ()) -> frozenset[str]` → `{"http://127.0.0.1:{port}", "http://localhost:{port}", *map(check_dev_origin, extra)}`
  - `class LocalOnly` (pure ASGI middleware): `__init__(self, app: ASGIApp, hosts: frozenset[str], origins: frozenset[str])`. For `http` scopes: missing or foreign `Host` → 403 JSON `{"error": "host not allowed: <host>"}`; an `Origin` header present and not in `origins` (including `null`) → 403 `{"error": "origin not allowed: <origin>"}`; no `Origin` → allowed (same-origin GET, curl). `websocket` scopes are closed (none are served). `lifespan` passes through.

- [ ] **Step 1: Failing tests** over a two-route Starlette app (GET and POST) wrapped in `LocalOnly`, `TestClient(app, base_url="http://127.0.0.1:8777")`:
  - `test_own_host_allowed`, `test_localhost_host_allowed`;
  - `test_foreign_host_403` (`headers={"host": "evil.example:8777"}` → 403, error names the host);
  - `test_foreign_origin_403_on_get_and_post`; `test_null_origin_403`; `test_own_origin_allowed`; `test_no_origin_allowed`;
  - `test_dev_origin_allowed_when_given` (`extra=["http://localhost:5173"]`);
  - `test_check_dev_origin_refuses_remote` (`http://example.com:5173`, `https://localhost:5173`, `http://localhost:5173/` → `UserError`).
- [ ] **Step 2:** → FAIL. **Step 3:** Implement. **Step 4:** Checks → PASS.
- [ ] **Step 5:** Commit `server: accept only its own Host and Origin`.

---

### Task 6: Serving the built frontend

**Files:**
- Create: `src/iss/server/static.py`
- Test: `tests/server/test_server_static.py`

**Interfaces:**
- Produces:
  - `STATIC_DIR: Path = Path(iss.__file__).parent / "static"` (gitignored; stage 3's `npm run build` writes it)
  - `FRONTEND_MISSING = "The iss web frontend is not built: run `npm ci && npm run build` in web/ (it writes src/iss/static/), then restart iss serve. The API is served under /api."`
  - `def frontend_present(static_dir: Path) -> bool` (`index.html` exists)
  - `def frontend_router(static_dir: Path) -> APIRouter` — one route `GET /{path:path}`, included last: `path` starting with `api/` or equal to `api` → 404 JSON `{"error": "no such API path"}`; a file inside `static_dir` (resolved path must stay inside it) → that file (`assets/*` with `Cache-Control: public, max-age=31536000, immutable`); anything else → `index.html` with `Cache-Control: no-cache` (client-side routes); no `index.html` → 503 HTML page containing `FRONTEND_MISSING`.

- [ ] **Step 1: Failing tests** (FastAPI app with only this router; tmp static dir with `index.html`, `assets/app.js`): `test_root_serves_index`, `test_asset_served_with_type_and_cache`, `test_client_route_falls_back_to_index` (`/todo/a`), `test_traversal_refused` (`/..%2Fiss.yaml` and `/assets/../../x` → 404, never a file outside), `test_unknown_api_path_is_json_404`, `test_missing_frontend_page` (empty dir → 503, body contains `npm run build`).
- [ ] **Step 2:** → FAIL. **Step 3:** Implement. **Step 4:** Checks → PASS.
- [ ] **Step 5:** Commit `server: serve the built frontend, say when it is missing`.

---

### Task 7: File watcher

**Files:**
- Create: `src/iss/server/watcher.py`
- Test: `tests/server/test_server_watcher.py`

**Interfaces:**
- Produces:
  - `def classify(root_dir: Path, paths: Iterable[Path]) -> tuple[bool, bool]` → `(relevant, reload)`. Ignored (not relevant): anything under `.git/`, `.sync/lock`, `.sync/serve/`, `.sync/.oplog-*.tmp`, names ending `.swp`, `.swx`, `~`, starting `.#`, the name `4913` (vim's probe), `__pycache__/`. `reload` when one of `iss.yaml`, `*/workspace.yaml`, `*/*/project.yaml`, `.sync/state.json` is in the batch.
  - `class Watcher`: `__init__(self, root_dir: Path, on_change: Callable[[bool], None], debounce_ms: int = 200, step_ms: int = 50)`; `start() -> None` (daemon thread running `watchfiles.watch(root_dir, debounce=debounce_ms, step=step_ms, stop_event=..., ignore_permission_denied=True)`, calling `on_change(reload)` once per relevant batch); `stop() -> None` (sets the stop event, joins up to 2 s). An exception from `on_change` is logged on `logging.getLogger("iss.server")` and the loop goes on.

- [ ] **Step 1: Failing tests** (`debounce_ms=30, step_ms=10`, callbacks appended to a list, `wait_until`):
  - `test_classify` (table of paths → expected pairs);
  - `test_watcher_reports_issue_edit` (write a `.md` under a repo folder → one call with `False`);
  - `test_watcher_ignores_lock_and_git` (touch `.sync/lock` and `.git/x`, then a real file → only the real file's call arrives, exactly one);
  - `test_watcher_reload_on_config` (touch `iss.yaml` → `True`);
  - `test_watcher_survives_callback_error` (first call raises, second change still reported);
  - `test_stop_is_quick` (`stop()` returns in under 1 s).
- [ ] **Step 2:** → FAIL. **Step 3:** Implement. **Step 4:** Checks → PASS.
- [ ] **Step 5:** Commit `server: watch the issues folder`.

---

### Task 8: Sync runner and remote states

**Files:**
- Create: `src/iss/server/jobs.py`
- Test: `tests/server/test_server_jobs.py`

**Interfaces:**
- Consumes: `remote_ops.sync(root_dir, *, push, workspaces, remotes, dry_run, new_labels, all_closed, progress, origin, wait) -> SyncResult`; `remote_ops.Progress`; `remote_ops.RemoteCheck`; `report.Entry`.
- Produces:
  - `@dataclass class SyncParams: push: bool = True; workspaces: list[str] | None = None; remotes: list[str] | None = None; dry_run: bool = False; new_labels: LabelPolicy | None = None; all_closed: bool = False`
  - `@dataclass class SyncOutcome: params: SyncParams; started: str; finished: str; ok: bool; error: str | None; report: list[dict]; renames: dict[str, str]; entry_id: str | None`
  - `class Busy(Refused)` — `"a sync is already running"`
  - `class SyncRunner`: `__init__(self, root_dir: Path, publish: Callable[[str, dict], object], after: Callable[[SyncOutcome], None])`; `start(params: SyncParams) -> dict` (raises `Busy`; starts a daemon thread calling `remote_ops.sync(..., progress=..., origin="app", wait=math.inf)`; publishes `"sync"` with `as_dict()` on start, on every `Progress`, and at the end; calls `after(outcome)` in the thread before the final publish; any exception becomes `ok=False, error=str(e)`); `running: bool`; `as_dict() -> dict` (`{running, params, started, progress: {phase, remote, repo, done, total} | None, last: SyncOutcome | None}` via `dataclasses.asdict`); `wait(timeout: float | None = None) -> bool`.
  - `class RemoteStates`: `__init__(self, publish: Callable[[str, dict], object])`; `reset(root: Root | None) -> None` (local remotes `local`, others `unknown`; publishes); `from_check(results: list[RemoteCheck]) -> None` (`ok` / `down` with the error); `from_sync(params: SyncParams, report: list[dict], names: list[str]) -> None` (a remote with an entry whose `where == f"remote {name}"` and whose msg starts with `✗ skipped` or `✗ connection lost` → `down` with that msg; other selected non-local remotes → `ok`); `as_list() -> list[dict]` (`{name, local, url, readonly, state: "local"|"ok"|"down"|"unknown", message, checked}`; never token fields). Publishes `"remotes"` on every change.

- [ ] **Step 1: Failing tests** (in `local_env` with a fake issue on `a`):
  - `test_runner_pull_publishes_progress_and_outcome` (start pull, `wait()`; published types start with `sync`, include a progress with `phase == "repo"`, last has `running False`, `last.ok`, `entry_id` set; `after` called once);
  - `test_runner_busy_while_running` (hold `lock.hold(root, "test")` in the test → start → `running`; second `start` raises `Busy`; release; `wait(5)`);
  - `test_runner_error_captured` (`workspaces=["nope"]` → `last.ok is False`, error names the workspace);
  - `test_runner_wait_for_running_sync` (`wait(0.05)` False while the lock is held, True after release);
  - `test_remote_states_from_sync_and_check` (pull with `remotes=["hidden"]` → `hidden` down; `from_check(remote_ops.check(root))` → `a` ok, `me` local; no `token` key anywhere in `as_list()`).
- [ ] **Step 2:** → FAIL. **Step 3:** Implement. **Step 4:** Checks → PASS.
- [ ] **Step 5:** Commit `server: one sync at a time in a worker, remote states`.

---

### Task 9: Conflict info and resolve operation

**Files:**
- Modify: `src/iss/merge.py`, `src/iss/ops.py`
- Test: `tests/test_conflicts.py` (new)

**Interfaces:**
- Consumes: `issuefile.update_frontmatter(path, updates, remove=)` (Task 2), `read_local`, `load_base_one`, `set_description`; `ops._norm_field`, `_resolve_item`, `_text_hash`; `textpatch.make_patch`; `session`.
- Produces:
  - `merge.split_markers(text: str) -> tuple[str, str] | None` — (local side, remote side) of a text with `<<<<<<<` / `=======` / `>>>>>>>` blocks (a `|||||||` base part is dropped); text outside blocks goes to both; None when there are no markers or they don't balance.
  - `@dataclass class ConflictField: field: str; mine: Any; theirs: Any; note: str | None`
  - `@dataclass class ConflictInfo: address: str; key: str; revision: str; fields: list[ConflictField]`
  - `ops.conflict_info(root: Root, it: Item) -> ConflictInfo` — one field per key of the file's `conflict:` map (`mine` = the file's value, `theirs` = the base snapshot's value — sync saved GitLab's record there when it wrote the conflict — or None without a snapshot; `note` = the map's text), plus `description` when it holds markers (`mine` = local side, `theirs` = the snapshot's description, else the remote side).
  - `ops.conflicts(root_dir: Path) -> list[ConflictInfo]` — every issue with `Item.conflict`; read-only, no lock.
  - `ops.resolve_conflict(root_dir: Path, address: str, field: str, take: Literal["mine", "theirs", "value"], value: Any = None, *, revision: str | None = None, origin: Origin = "cli", wait: float | None = None) -> EditResult` — in a `session` with the same revision check as `edit_issue`: `field` must be in `conflict_info(...).fields` (else `Refused(f"{address}: no conflict in {field}")`); the chosen value (`value` normalised with `_norm_field`) is written (`description` with `set_description`, others with `update_frontmatter`), the field's key leaves the `conflict:` map, and the map is removed when empty (`remove=["conflict"]`). A key of the map that is not an issue field accepts only `mine` (the entry is just dropped). Logged as kind `conflict` with the field's old/new (description as diff and hashes like `write_changes`), so `undo` refuses it (design 1.4). Report line `"{addr}: conflict in {field} resolved ({take})"`.

- [ ] **Step 1: Failing tests** (`env`; a conflict made by editing the title locally and on the fake, then `remote_ops.sync(push=True)`):
  - `test_split_markers` (two blocks with shared lines; diff3 style; unbalanced → None);
  - `test_conflict_info_title` (field `title`, `mine` local, `theirs` remote, note `GitLab has: …`);
  - `test_resolve_theirs_clears_conflict` (file title = remote, no `conflict:` key, `item_at(...).conflict is False`, `ops.unpushed_fields == []`);
  - `test_resolve_one_of_two_keeps_other` (title and due both conflicting → after resolving title, `conflict:` has only `due`);
  - `test_resolve_description_mine` (both sides edit the same description line → markers; `mine` → no markers, local text);
  - `test_resolve_value_validated` (`priority`, `value=7` → `Refused`; unknown field → `Refused`; stale `revision` → `Refused`);
  - `test_resolve_logged_not_undoable` (last log entry kind `conflict`, origin `cli`; `undo.undoable` gives the "can't be undone" reason).
- [ ] **Step 2:** `uv run pytest -q tests/test_conflicts.py` → FAIL.
- [ ] **Step 3:** Implement.
- [ ] **Step 4:** Checks → PASS.
- [ ] **Step 5:** Commit `ops: list conflicts and resolve them field by field`.

---

### Task 10: API models and views

**Files:**
- Create: `src/iss/server/models.py`, `src/iss/server/views.py`
- Test: `tests/server/test_server_views.py`

**Interfaces:**
- Produces in `models.py` (pydantic `BaseModel`s; field names are the JSON keys):
  - `IssueSummary`: `address, key, short_ref, workspace, project, repo` (repo key)`, remote, local: bool, iid: int | None, new_issue: bool, title, column, mark, closed: bool, recent: bool` (open, or closed within the workspace's `closed_days`, as BOARD.md)`, tags: list[str], unknown_tags: list[str], priority: int, due: str | None, estimate: int` (seconds)`, estimate_text: str | None, updated: str | None, conflict: bool, unpushed: list[str], on_todo: bool, todo_heading: str | None, comment_count: int, comment_waiting: bool` (text under `## New comment`)`, bubble: bool` (💬: new comments from others, `state.bubbles`)`, url: str | None, path` (relative to the root)`, revision`.
  - `Comment {author, created, body}`; `IssueFull(IssueSummary)`: `description, new_comment, comments: list[Comment], assignees: list[str], milestone, author, base: dict[str, Any]` (snapshot value of each field in `unpushed`; full description text)`, conflict_notes: dict[str, Any] | None`.
  - `Problem {key, error}`; `IssueList {issues: list[IssueSummary], problems: list[Problem]}`.
  - `TodoLineView {index, kind, text, heading, indent, mark, title, struck: bool | None, tags, priority, due, est, address, key}` (parts null for headings/other lines); `TodoView {revision, lines}`.
  - `ColumnView {name, label, mark}`, `RepoView {name, key, ref, remote, path, local, catchall, watch, labels: list[str] | None}`, `ProjectView {name, repos}`, `WorkspaceView {name, columns, default_column, closed_days, priorities: dict[int, str], projects}`, `RemoteView {name, local, url, readonly, username, new_labels, timeout}`, `ConfigView {error: str | None, workspaces, marks: dict[str, list[str]], remotes, ignore_synced}`, `ConfigFile {path, text}`.
  - `ReportEntry {where, msg, kind, address}`, `OpResponse {report, entry_id}`, `IssueResponse(OpResponse) {issue: IssueFull | None, address, revision}`, `PartResultView {address, ok, reason}`, `BulkResponse(OpResponse) {results}`, `TodoResponse(OpResponse) {todo: TodoView}`.
  - `SearchHit {address, key, fields: list[str], snippet}`, `SearchResponse {hits, truncated: bool}`, `PendingView {count, addresses, messages: list[ReportEntry]}`.
  - `LogEntryView {id, time, origin, kind, addresses, targets: list[dict], report: list[dict], undoes, undoable: bool | None, undo_refusal: str | None}`, `LogPage {entries, next_before: str | None}`.
  - `ConflictFieldView {field, mine, theirs, note}`, `ConflictView {address, key, revision, fields}`.
  - `SyncProgressView {phase, remote, repo, done, total}`, `SyncOutcomeView {params: dict, started, finished, ok, error, report, renames, entry_id}`, `SyncStateView {running, params: dict | None, started, progress, last}`, `RemoteStateView {name, local, url, readonly, state, message, checked}`, `CheckView {name, url, local, ok, version, error, username}`, `RepoLabelsView {repo, missing, project_only, created}`, `LabelsView(OpResponse) {repos}`, `BoardView {name, id, scope, other_lists, columns: dict[str, str | None], default_column, unmarked}`, `BoardsView {kind, path, boards}`.
  - `StateView {version, root, config_error, frontend: bool, todo_revision, pending: int, sync: SyncStateView, remotes: list[RemoteStateView]}`; `ErrorBody {error, config_error: bool = False, issue: IssueFull | None = None}`.
  - Requests: `EditRequest {address, revision: str | None = None, changes: dict[str, Any] = {}, add_tags: list[str] = [], remove_tags: list[str] = [], new_comment: str | None = None}`, `NewRequest {where, line, body = ""}`, `AddressRequest {address}`, `ChangeSetModel {fields: dict[str, Any] = {}, add_tags = [], remove_tags = [], todo_heading: str | None = None, todo_remove = False, delete = False}`, `BulkRequest {addresses: list[str], change: ChangeSetModel}`, `TodoAddRequest {address, heading: str | None = None, revision: str | None = None}`, `TodoMoveRequest {line, before: int | None, heading: str | None, revision}`, `TodoLineRequest {line, revision}`, `TodoHeadingRequest {name, before: str | None, revision}`, `TodoRenameRequest {name, new, revision}`, `TodoTaskRequest {text, heading, revision}`, `TodoEditTaskRequest {line, mark, title, struck, tags, priority, due, est, revision}` (all optional but `line`, as `todo_edit_task`), `TodoToIssueRequest {line, repo, revision}`, `UndoRequest {entry_id}`, `ResolveRequest {address, field, take: Literal["mine","theirs","value"], value: Any = None, revision: str | None = None}`, `SyncStartRequest {push = True, workspaces: list[str] | None, remotes: list[str] | None, dry_run = False, new_labels: Literal["refuse","project","group"] | None, all_closed = False}`, `CreateGroupRequest {remote}`.
- Produces in `views.py`:
  - `@dataclass class ItemFacts: revision: str; comment_count: int; comment_waiting: bool; unpushed: list[str]` and `def item_facts(root: Root, it: Item) -> ItemFacts` (`issuefile.revision`, `len(read_comments)`, `read_local(...).new_comment != ""`, `ops.unpushed_fields`).
  - `def issue_summary(root: Root, it: Item, facts: ItemFacts, *, todo_heading: str | None, on_todo: bool, bubble: bool, unknown_tags: list[str]) -> IssueSummary`
  - `def issue_full(root: Root, it: Item, summary: IssueSummary) -> IssueFull` (reads the file now: description, new comment, comments, conflict notes, base values)
  - `def todo_view(st: TodoStructure) -> TodoView`; `def config_view(root: Root) -> ConfigView`; `def config_error_view(error: str) -> ConfigView`
  - `def redact_tokens(text: str) -> str` (replaces the value of every `token:` key, block or flow style, with `"***"`; `token_env:` / `token_cmd:` untouched) and `def config_files(root_dir: Path) -> list[ConfigFile]` (`iss.yaml` redacted, then each `workspace.yaml` and `project.yaml`, paths relative to the root)
  - `def report_view(rep: Report) -> list[ReportEntry]`; `def log_entry_view(e: OpEntry, refusal: str | None = None, checked: bool = False) -> LogEntryView` (`undoable` None when not `checked`)

- [ ] **Step 1: Failing tests** (fixture `seeded`; build `Root`, `all_items`):
  - `test_summary_of_unpushed_gitlab_issue` (`API2`: `unpushed == ["title"]`, `short_ref == "api#2"`, `remote == "a"`, `new_issue False`);
  - `test_summary_of_new_and_local` (`DRAFT`: `new_issue`, `unpushed` all fields, `iid None`; `MGMT1`: `local`, `unpushed == []`, `priority == 2`);
  - `test_full_has_comments_base_and_read_only` (`API1`: one comment by bob; `API2`: `base == {"title": <synced title>}`; `author`, `url`, `path` set);
  - `test_config_view_has_no_tokens` (`json.dumps(config_view(root).model_dump())` contains no `secret`, no `token` key; columns in order with marks; `me` remote `local`);
  - `test_redact_tokens` (`a: {url: x, token: abc}` and block `token: "abc"` → `***`; `token_env: TOK` kept);
  - `test_todo_view_flattens_lines` (heading `Now`, issue line with `address == API1`, task line `title == "call bob"`, `tags == ["phone"]`).
- [ ] **Step 2:** → FAIL. **Step 3:** Implement. **Step 4:** Checks → PASS.
- [ ] **Step 5:** Commit `server: API models and views of issues, TODO, config, log`.

---

### Task 11: Index

**Files:**
- Create: `src/iss/server/index.py`
- Test: `tests/server/test_server_index.py`

**Interfaces:**
- Consumes: Task 10 views; `lists.all_items`/`read_local`/`resolve_link`/`warn_unknown_tags`; `todo.parse_todo`; `address.resolve`; `session.apply_external`; `oplog.OpEntry`.
- Produces:
  - `class ConfigBroken(UserError)`; `class NotFound(Refused)`
  - `@dataclass class Changes: changed: list[IssueSummary]; removed: list[tuple[str, str]]; lists: bool; config: bool; log: list[OpEntry]` with `empty` property
  - `class Index`: `__init__(self, root_dir: Path)`;
    - `load() -> Changes` — full reload: `Root(root_dir)`; on any exception retry once after 0.1 s, then set `config_error` (text of the error), clear items, return `Changes(config=True, removed=<all>)`.
    - `scan(reload: bool = False) -> Changes` — under one `threading.RLock`: `reload` or a changed signature of a config file or `.sync/state.json` → `load()` first; then per repo the `*.md` files by `(st_mtime_ns, st_size)` of the file and of its `.sync/base/<repo key>/<iid>.json`; reparse changed ones (unreadable → `problems`, out of the items); TODO.md changed → recompute TODO structure and every summary's `on_todo`/`todo_heading`; pending recomputed when TODO.md, a BOARD.md or a local-repo file changed, or on reload; new log lines read from the saved byte offset (whole file again if it shrank; an unterminated last line waits). Summaries are compared to the previous ones; only differences go into `Changes`. Writes nothing.
    - accessors (copies, under the lock): `config_error: str | None`, `root() -> Root` (raises `ConfigBroken`), `summaries() -> list[IssueSummary]`, `problems() -> list[Problem]`, `find(address: str) -> Item` (`NotFound` with candidates in the message), `issue_full(address: str) -> IssueFull`, `todo() -> TodoView`, `pending() -> PendingView`, `search(q: str, limit: int = 200) -> SearchResponse`, `log(filter: Literal["all","unpushed","sync","issue"] = "all", address: str | None = None, before: str | None = None, limit: int = 100) -> tuple[list[OpEntry], str | None]`.
  - Pending list edits: `apply_external(Root(root_dir), rep, write=False)` on a **separate** `Root` (dry run fills `ws.pending`, which `read_local` applies in memory; the index's own `Root` must never see it); `count` = issues in any `ws.pending` plus local files to number or comments to file (the `would …` report lines with an address); `addresses` those issues; `messages` the report.
  - Search: case-insensitive; every word must occur in title, description or comments; hits sorted by open first, then `updated` descending; `fields` lists where words matched; `snippet` ~80 characters around the first match in the description or comments (the title if only it matched); `truncated` when more than `limit`.
  - Log filters: `sync` = kinds `sync-push`, `sync-pull`, `conflict`, `skipped`; `issue` = `address` in `entry.addresses` or a target's `key` equal to that issue's key; `unpushed` = origin `app`/`cli`/`external`, kind `edit`/`close`/`bulk`/`new`/`undo`, and some target whose current summary is a GitLab issue with `unpushed ∩ target.fields` non-empty (or `new_issue` for kind `new`). Newest first; `before` is an entry id cursor; the second value is the id to pass as `before` for the next page, None at the end.

- [ ] **Step 1: Failing tests** (fixture `seeded`):
  - `test_load_lists_all_issues` (6 summaries; `API1.on_todo`, `todo_heading == "Now"`; `INFRA1.closed`);
  - `test_scan_without_change_is_empty` (`scan().empty`);
  - `test_scan_sees_hand_edit` (`fm_edit` title of `API1` → one changed summary with the new title, `unpushed == ["title"]`);
  - `test_scan_sees_delete_and_new_file` (unlink `MGMT2`'s file → `removed`; hand-made `new-x.md` in the local repo → shown with `new_issue True`, and pending counts it);
  - `test_scan_survives_unreadable_file_and_recovers` (write `---\ntitle: [\n` to `API1`'s file → in `problems`, other 5 still listed; restore → back, no problem);
  - `test_config_error_then_recovery` (break `iss.yaml` → `scan(reload=True).config`, `config_error` set, `root()` raises `ConfigBroken`; fix → error None, 6 issues);
  - `test_reload_retries_once_before_config_error` (monkeypatch `Root` to fail once then succeed → no `config_error`);
  - `test_pending_from_hand_edited_todo_line` (change `API1`'s TODO line title by hand → `pending().count == 1`, `addresses == [API1]`; the index summary still has the file's title);
  - `test_scan_and_pending_write_nothing` (snapshot `(path, mtime_ns, bytes)` of every file under the root; hand-edit TODO line; `scan()`, `pending()` → snapshot unchanged except the hand-edited file);
  - `test_search_words_in_comments_and_description` (`"looks good"` → `API1` with `fields == ["comments"]`; `"export"` matches description; `"nothing-like-this"` → no hits);
  - `test_log_incremental_and_filters` (new `ops.edit_issue` → `scan().log` has that one entry; `log("issue", API2)` includes the seed's edit; `log("unpushed")` contains the API2 edit and not the MGMT entries; `log("sync")` has the seed's pull; paging `limit=2` then `before=` gives the next two);
  - `test_base_change_updates_unpushed` (write `API2`'s base snapshot with the file's title → `scan()` changes `API2` to `unpushed == []`).
- [ ] **Step 2:** → FAIL. **Step 3:** Implement. **Step 4:** Checks → PASS.
- [ ] **Step 5:** Commit `server: in-memory index rebuilt from the files`.

---

### Task 12: App, context and read API

**Files:**
- Create: `src/iss/server/context.py`, `src/iss/server/app.py`, `src/iss/server/routes/__init__.py`, `src/iss/server/routes/read.py`, and empty routers `src/iss/server/routes/{issues,todo,log,remote}.py` (each `router = APIRouter(prefix="/api")`)
- Modify: `tests/server/conftest.py` (client fixtures)
- Test: `tests/server/test_server_app.py`

**Interfaces:**
- Consumes: Tasks 4–8, 10, 11.
- Produces:
  - `@dataclass class ServerContext: root_dir: Path; index: Index; bus: EventBus; sync: SyncRunner; remotes: RemoteStates; static_dir: Path; heartbeat: float; instance: str` with
    - `rescan(reload: bool = False) -> Changes` — `index.scan`, then publishes `issues` (if changed/removed), `lists` (if lists), `config` (if config; also `remotes.reset(...)`), `log` (if new entries); serialized by a lock;
    - `run_op[T](fn: Callable[[], T]) -> T` — runs `fn` (a stage 1 operation called with `origin="app", wait=math.inf`), then `rescan()` also when `fn` raised (an operation can apply list edits before it fails), re-raises;
    - `get_ctx(request: Request) -> ServerContext` (FastAPI dependency, `request.app.state.ctx`).
  - `create_app(root_dir: Path, *, port: int = DEFAULT_PORT, allow_origins: Sequence[str] = (), watch: bool = True, debounce_ms: int = 200, check_at_start: bool = True, static_dir: Path | None = None, heartbeat: float = 15.0) -> FastAPI` — `LocalOnly(allowed_hosts(port), allowed_origins(port, allow_origins))` around everything; routers `read, issues, todo, log, remote` then `frontend_router(static_dir or STATIC_DIR)` last. Lifespan: `index.load()`, `remotes.reset`, the `Watcher(root_dir, ctx.rescan, debounce_ms)` when `watch`, a daemon thread running `remote_ops.check` → `remotes.from_check` when `check_at_start` (and the config loads); on shutdown stop the watcher and, if a sync runs, log "waiting for the running sync to finish" and `sync.wait()`. The `SyncRunner`'s `after` is `lambda out: (ctx.rescan(reload=True), ctx.remotes.from_sync(...))`.
  - Error handlers: `NotFound` → 404, `ConfigBroken` → 503 with `config_error: true`, other `Refused`/`UserError` → 409 / 400, any other exception → 500 `{"error": "internal error: <type>: <msg>"}` and logged; all bodies `ErrorBody`.
  - `routes/read.py`: `GET /api/state` → `StateView`; `GET /api/config` → `ConfigView` (the error view when broken, status 200); `GET /api/config/files` → `list[ConfigFile]` (works with a broken config); `GET /api/issues` → `IssueList`; `GET /api/issue?address=` → `IssueFull`; `GET /api/search?q=&limit=` → `SearchResponse`; `GET /api/todo` → `TodoView`; `GET /api/pending` → `PendingView`; `GET /api/events` → `StreamingResponse(sse_stream(bus, {"server": instance, "version": __version__}, heartbeat), media_type="text/event-stream", headers={"Cache-Control": "no-cache", "X-Accel-Buffering": "no"})`.
  - conftest: `PORT = 8777`; fixture `srv(seeded) -> Srv` with `Srv(client: TestClient, root: Path, ctx: ServerContext, events: list[Event])`: `create_app(seeded, port=PORT, watch=False, check_at_start=False, static_dir=<empty tmp dir>)`, `with TestClient(app, base_url=f"http://127.0.0.1:{PORT}") as client`, `events` filled by `ctx.bus.subscribe(events.append)`. Fixture `srv_net(local_env) -> Srv`: the same over the live-fake folder after one issue on `a` and a pull (for sync, labels, boards, conflicts).

- [ ] **Step 1: Failing tests:**
  - `test_state` (`version`, `config_error None`, `frontend False`, `pending == 0`, `sync.running False`);
  - `test_issues_and_issue` (`/api/issues` 6 items; `/api/issue` with `params={"address": API1}` (httpx encodes `#`) → comments; an address with the `@` suffix form of a repo mapped once still resolves; unknown address → 404);
  - `test_search_todo_pending_config_files` (each endpoint answers its model; `config/files` has `iss.yaml` without `secret`);
  - `test_config_error_served_not_crash` (break `iss.yaml` before `create_app` → `/api/state` 200 with error; `/api/config` 200 with `error`; `/api/issues` 503 with `config_error: true`; fix + `ctx.rescan(reload=True)` → 200 and a `config` event with `error None`);
  - `test_guard_wired_on_api_and_static` (`Origin: http://evil.example` → 403 on `/api/state` and on `/`; `Host: evil.example:8777` → 403);
  - `test_frontend_missing_page` (`GET /` → 503 with `npm run build`; `/api/nope` → 404 JSON);
  - `test_run_op_rescans_and_publishes` (`ctx.run_op(lambda: ops.edit_issue(root, API1, {"title": "X"}, origin="app"))` → an `issues` event with title `X` and a `log` event, in that order).
- [ ] **Step 2:** → FAIL. **Step 3:** Implement. **Step 4:** Checks → PASS.
- [ ] **Step 5:** Commit `server: app, context, read API and event stream`.

---

### Task 13: Issue write API

**Files:**
- Modify: `src/iss/server/routes/issues.py`
- Test: `tests/server/test_server_api_issues.py`

**Interfaces:**
- Consumes: `ops.edit_issue`, `ops.new_issue`, `ops.delete_issue`, `ops.bulk_edit` + `ops.ChangeSet`, `ops.refresh`; `ctx.run_op`; `views.report_view`.
- Produces (all `POST`, JSON bodies of Task 10):
  - `/api/issue/edit` (`EditRequest`) → `IssueResponse` (`issue` from `index.issue_full` after the rescan). A refusal whose text says the issue changed (`"changed since revision"` or `"changed outside the app"`) → 409 `ErrorBody` with `issue` = the current `IssueFull`, so the editor can show both versions (design 2.5).
  - `/api/issue/new` (`NewRequest`; `where` = `workspace/project/repo` or `remote:path`) → `IssueResponse`.
  - `/api/issue/delete` (`AddressRequest`) → `OpResponse`.
  - `/api/issues/bulk` (`BulkRequest`) → `BulkResponse`.
  - `/api/apply-list-edits` (no body) → `OpResponse` (`ops.refresh(root_dir, origin="app", wait=math.inf)`; "Apply list edits", design 1.3).

- [ ] **Step 1: Failing tests** (fixture `srv`):
  - `test_edit_writes_logs_and_publishes` (title of `API1` with its revision → 200, file title changed, response revision differs, last log entry origin `app`; `srv.events` has `issues` with the new title);
  - `test_edit_stale_revision_409_with_current` (revision `"0"*16` → 409, `issue.title` = the file's);
  - `test_edit_waits_behind_held_lock` (hold `lock.hold(root, "test")`; send the edit from a thread; after 0.3 s not finished; release → 200);
  - `test_new_on_gitlab_and_local_repo` (`work/example/api` → address `…#new-…`; `work/mgmt/mgmt` with `"Note #x !"` → `me:mgmt#3`, priority 1);
  - `test_delete_local_and_refuse_gitlab` (`MGMT1` → 200 and its TODO line gone from `/api/todo`; `API1` → 409);
  - `test_bulk_partial` (`[API1, MGMT1, INFRA1]` with `fields {"priority": 3}` and `INFRA1` given a conflict by hand → 2 ok, 1 skipped with reason; one log entry kind `bulk`);
  - `test_apply_list_edits` (hand-edit `API1`'s TODO line title → `/api/pending` count 1 → POST → file title changed, pending 0, an `external` log entry);
  - `test_bad_body_422` (missing `address` → 422).
- [ ] **Step 2:** → FAIL. **Step 3:** Implement. **Step 4:** Checks → PASS.
- [ ] **Step 5:** Commit `server: edit, new, delete, bulk and apply list edits`.

---

### Task 14: TODO API

**Files:**
- Modify: `src/iss/server/routes/todo.py`
- Test: `tests/server/test_server_api_todo.py`

**Interfaces:**
- Consumes: `todo.todo_add`, `todo_move`, `todo_remove`, `todo_add_heading`, `todo_rename_heading`, `todo_remove_heading`, `todo_add_task`, `todo_edit_task`, `todo_task_to_issue` (each with `revision=`, `origin="app"`, `wait=math.inf`); `ctx.run_op`.
- Produces (all `POST`, each → `TodoResponse` with the new `TodoView`): `/api/todo/add` (`TodoAddRequest`), `/api/todo/move` (`TodoMoveRequest`), `/api/todo/remove` (`TodoLineRequest`), `/api/todo/add-heading` (`TodoHeadingRequest`), `/api/todo/rename-heading` (`TodoRenameRequest`), `/api/todo/remove-heading` (`TodoHeadingRequest`, `before` ignored), `/api/todo/add-task` (`TodoTaskRequest`), `/api/todo/edit-task` (`TodoEditTaskRequest`), `/api/todo/task-to-issue` (`TodoToIssueRequest`).

- [ ] **Step 1: Failing tests** (fixture `srv`; revision from `GET /api/todo`):
  - `test_add_then_issue_shows_heading` (`INFRA1` under `Later` → line present; `/api/issues` gives `INFRA1.todo_heading == "Later"`);
  - `test_move_remove_headings` (move `MGMT1`'s line to `Later`; rename `Later` → `Soon`; add heading `Done` before `Soon`; remove `Done`; remove a line; each response's `todo.revision` is what the next call sends);
  - `test_task_add_and_edit` (add `"buy milk !"`; edit its mark to `/` and `due` to `2026-12-24` → line text `- [/] buy milk ! [2026-12-24]`);
  - `test_task_to_local_issue` (the `call bob` line → `me:mgmt#3` created, line now an issue line with that address, `#phone` tag on the issue);
  - `test_task_to_gitlab_repo_refused` (`repo: "work/example/api"` → 409, TODO.md unchanged);
  - `test_stale_todo_revision_409`.
- [ ] **Step 2:** → FAIL. **Step 3:** Implement. **Step 4:** Checks → PASS.
- [ ] **Step 5:** Commit `server: TODO operations`.

---

### Task 15: Log, undo and conflicts API

**Files:**
- Modify: `src/iss/server/routes/log.py`
- Test: `tests/server/test_server_api_log.py`

**Interfaces:**
- Consumes: `index.log(...)`; `undo.undo_status` (Task 3), `undo.undo`; `ops.conflicts`, `ops.conflict_info`, `ops.resolve_conflict` (Task 9); `views.log_entry_view`.
- Produces:
  - `GET /api/log?filter=all|unpushed|sync|issue&address=&before=&limit=` (limit 1–500, default 100; `issue` needs `address`, else 400) → `LogPage`, every entry with `undoable`/`undo_refusal` from one `undo_status` call over the page (entries of kinds/origins that can never be undone are answered without loading anything — `undo_status` does that).
  - `POST /api/undo` (`UndoRequest`) → `OpResponse`.
  - `GET /api/conflicts` → `list[ConflictView]` (from the index's items with `conflict`, `ops.conflict_info` each).
  - `POST /api/issue/resolve` (`ResolveRequest`) → `IssueResponse`.

- [ ] **Step 1: Failing tests:**
  - `test_log_paging_and_filters` (`srv`: `limit=2` → 2 entries and `next_before`; following page differs; `filter=sync` only sync kinds; `filter=issue&address=API2` includes the seed edit; `filter=issue` without address → 400);
  - `test_log_undoable_flags_and_undo` (`srv`: edit `API1` via API → newest entry `undoable True`; the seed pull `undoable False` with a reason; `POST /api/undo` → file title back; the original now `undoable False`, `undo_refusal == "already undone"`; the undo entry `undoable False`);
  - `test_conflicts_list_and_resolve` (`srv_net`: make a title conflict on `a` and sync via `remote_ops.sync` → `/api/conflicts` has one with `fields[0].mine`/`theirs`; resolve `theirs` with its revision → 200, `/api/conflicts` empty, `/api/issues` shows `conflict False`, newest log entry kind `conflict` with `undoable False`).
- [ ] **Step 2:** → FAIL. **Step 3:** Implement. **Step 4:** Checks → PASS.
- [ ] **Step 5:** Commit `server: log pages with undo flags, undo, conflicts and resolve`.

---

### Task 16: Sync, check, labels, boards and remotes API

**Files:**
- Modify: `src/iss/server/routes/remote.py`
- Test: `tests/server/test_server_api_remote.py`

**Interfaces:**
- Consumes: `ctx.sync` (`SyncRunner`, `SyncParams`, `Busy`), `ctx.remotes`; `remote_ops.check`, `remote_ops.labels(root_dir, workspaces, remotes, create_group)`, `remote_ops.boards(root_dir, path, remote)`.
- Produces:
  - `POST /api/sync` (`SyncStartRequest`) → 202 `SyncStateView`; `Busy` → 409.
  - `GET /api/sync` → `SyncStateView` (progress and the last report with addresses for links).
  - `GET /api/remotes` → `list[RemoteStateView]`; `POST /api/check` → `list[CheckView]` (runs `remote_ops.check`, then `remotes.from_check`).
  - `GET /api/labels?workspace=&remote=` (both repeatable) → `LabelsView`; `POST /api/labels/create-group` (`CreateGroupRequest`) → `LabelsView` (`create_group=True` for that one remote, design 2.5 Dock: Labels).
  - `GET /api/boards?path=&remote=` → `BoardsView` (reads only `iss.yaml`, so it answers while a workspace file is broken).
  - These network calls run in FastAPI's thread pool (`def` endpoints); none takes the write lock (stage 1 Decision 14).

- [ ] **Step 1: Failing tests** (fixture `srv_net`; wait for the runner with `wait_until(lambda: not client.get("/api/sync").json()["running"])`):
  - `test_sync_pushes_and_reports` (edit the pulled issue's title via `/api/issue/edit`, `POST /api/sync` → 202; when done `last.ok`, the fake has the title, `/api/issues` shows `unpushed == []`; `srv.events` has `sync` events with a `progress` and a final `running False`);
  - `test_second_sync_start_is_409` (hold the lock in the test, start → 202, start again → 409, release);
  - `test_dry_run_writes_nothing` (`dry_run: true` → `last.entry_id is None`, log length unchanged);
  - `test_check_and_remote_states` (`POST /api/check` → `hidden` not ok; `/api/remotes` → `hidden` `down`, `a` `ok`, `me` `local`; a `remotes` event);
  - `test_labels_and_create_group` (fake repo `group/api` missing the column labels → `/api/labels` lists them under `missing`; `POST /api/labels/create-group {"remote": "a"}` → `created` non-empty and the fake's group has them);
  - `test_boards` (a board in `a.boards[("groups", "group")]` → `/api/boards?path=group&remote=a` gives its columns).
- [ ] **Step 2:** → FAIL. **Step 3:** Implement. **Step 4:** Checks → PASS.
- [ ] **Step 5:** Commit `server: sync, check, labels, boards and remote states`.

---

### Task 17: `iss serve`

**Files:**
- Create: `src/iss/server/run.py`
- Modify: `src/iss/cli.py` (`cmd_serve`, the `serve` subparser, `serve` in the module docstring's command list)
- Test: `tests/test_cli_serve.py` (no web imports at module level), `tests/server/test_server_live.py`

**Interfaces:**
- Consumes: `create_app`, `frontend_present`, `FRONTEND_MISSING`, `check_dev_origin`, `missing_web_deps`, `INSTALL_HINT`, `DEFAULT_PORT`.
- Produces:
  - `run.build_config(app: FastAPI, port: int) -> uvicorn.Config` — `host="127.0.0.1"`, `log_level="warning"`, `timeout_graceful_shutdown=2` (open event streams don't block Ctrl+C).
  - `@contextmanager run.server_lock(root_dir: Path, port: int) -> Iterator[None]` — `fcntl.flock(LOCK_EX | LOCK_NB)` on `.sync/serve/lock` (kept out of git by the existing `.sync/.gitignore` pattern `lock`), JSON `{pid, url}` written while held; held by another → `UserError(f"iss serve already runs for this folder ({url}, pid {pid})")`. One server per issues folder (design 2.1); the write lock is still taken only while writing.
  - `run.serve(root_dir: Path, port: int = DEFAULT_PORT, open_browser: bool = False, allow_origins: Sequence[str] = ()) -> None` — validates origins; checks the port by binding a socket to `127.0.0.1:port` (`OSError` → `UserError(f"port {port} is in use; pick another with --port")`); prints `iss serve: http://127.0.0.1:{port}  ({root_dir})`, and `FRONTEND_MISSING` when the frontend is missing (the server still starts, for the API and stage 3's dev server); `--open` opens the browser once `server.started`; runs `uvicorn.Server(build_config(...)).run()` inside `server_lock`.
  - CLI: `iss serve [--port N] [--open] [--allow-origin URL]...` (`--allow-origin` repeatable, help: "also accept this loopback origin, e.g. the frontend dev server http://localhost:5173"). `cmd_serve`: `missing_web_deps()` non-empty → `raise UserError(INSTALL_HINT)` (printed as `iss: …`, exit 2); else `from iss.server.run import serve` and `serve(find_root(), ...)`.

- [ ] **Step 1: Failing tests**
  - `tests/test_cli_serve.py`: `test_serve_without_extra_says_how` (monkeypatch `iss.server.missing_web_deps` → `["fastapi"]`; `main(["serve"]) == 2`; stderr contains `pip install 'iss[web]'`), `test_serve_has_no_host_option` (`main(["serve", "--host", "0.0.0.0"])` → `SystemExit` code 2).
  - `tests/server/test_server_live.py` (fixture: `create_app(seeded, port=<free port>, watch=True, debounce_ms=30, check_at_start=False)`, `uvicorn.Server(build_config(app, port))` in a thread, `wait_until(lambda: server.started)`, `server.should_exit = True` at teardown):
    - `test_live_binds_loopback_only` (`server.servers[0].sockets[0].getsockname()[0] == "127.0.0.1"`; `httpx.get(.../api/state)` 200);
    - `test_live_stream_gets_own_edit` (`httpx.stream("GET", .../api/events)`: first event `hello`; POST `/api/issue/edit` from another thread → an `issues` event with the new title within 5 s);
    - `test_live_hand_edit_reaches_stream` (open the stream, `fm_edit` a title by hand → `issues` event within 5 s; no file under the root changed but that one);
    - `test_server_lock_one_per_folder` (inside `server_lock(root, 1)`, `server_lock(root, 2)` raises `UserError` naming `pid`);
    - `test_port_in_use` (bind a socket to a port, `serve(root, port)` raises `UserError` "in use").
- [ ] **Step 2:** → FAIL. **Step 3:** Implement. **Step 4:** Checks → PASS; also by hand: `uv run iss serve --port 8799` in a test folder prints the URL and the frontend-missing line, `curl -s 127.0.0.1:8799/api/state` answers, Ctrl+C exits within 2 s.
- [ ] **Step 5:** Commit `cli: iss serve`.

---

### Task 18: Docs and decisions

**Files:**
- Modify: `README.md` (Install: `uv tool install '.[web]'` for the web app; a "Web app" section: `iss serve [--port N] [--open]`, binds 127.0.0.1 only, one server per folder, the server only reads files it didn't write, list edits wait for "Apply list edits", `--allow-origin` for the frontend dev server; the commands table gains `iss serve`; Development: the server tests need no extra step)
- Modify: `docs/superpowers/plans/2026-12-10-web-app-decisions.md` (append `## Stage 2: server`: the Decisions below in short, notes from the build, "existing tests changed: none")
- Modify: `src/iss/cli.py` only if the docstring line was missed in Task 17

- [ ] **Step 1:** Write the docs. The `npm run build` install line comes in stage 3 with `web/` (Decision 13).
- [ ] **Step 2:** Full checks; `uv build --wheel` with a placeholder `src/iss/static/index.html` and `unzip -l dist/*.whl | grep iss/static/index.html` shows it packaged (then delete the placeholder and `dist/`). If it is missing, add the include to `[tool.uv.build-backend]` and record it.
- [ ] **Step 3:** Commit `docs: iss serve; stage 2 decisions`.

---

## Decisions

Places where the design leaves a choice; each picks the reading closest to the design and its purpose (100+ issues from several servers, the cross-server TODO as main screen, dense UI).

1. **Layout:** subpackage `iss.server`; only it imports the web stack, and `cli.py` imports it inside `cmd_serve`, so the CLI starts as fast as now and works without the extra.
2. **Paths and verbs:** reads are `GET`, every write is `POST /api/<thing>/<verb>` with a JSON body. Addresses go in query strings or bodies, never in a path segment (they contain `#`, `/`, `@`).
3. **Contract:** pydantic models for requests and responses (Task 10), so `/openapi.json` describes the API exactly for stages 3–4, which are frontend only.
4. **Rescan by signature, not per path.** Every watcher batch and every finished operation runs one `Index.scan()` that stats all issue files (hundreds of `stat` calls, milliseconds) and reparses only changed ones. Simpler and more robust than mapping each path (renames, base snapshots, TODO headings affect other issues). Changes to config files or `.sync/state.json` (group listings, bubbles, labels) reload `Root`. Events are sent only for real differences, so the watcher seeing the server's own writes sends nothing twice.
5. **Events:** one `issues` event per scan carries all changed summaries (a sync touching 200 issues is one event, not 200). Extra types `hello` (on connect; the client refetches everything, so no replay buffer) and `remotes` (the top bar's remote states).
6. **Two comment flags:** `bubble` (💬, new comments from others since last look, what the TODO row's "new-comment flag" shows) and `comment_waiting` (text typed under `## New comment`, not yet posted). The design's list says "new-comment flag"; both are cheap and the editor needs the second.
7. **Pending list edits** are found by `apply_external(..., write=False)` on a separate `Root` (a dry run holds edits in `ws.pending`, which would leak into the index's items otherwise). Count = issues the next writing operation would change.
8. **Conflict resolution** is new Python (`ops.resolve_conflict`), per field as the Conflicts dock offers it. "Theirs" is the base snapshot's value: sync saves GitLab's record there when it writes a conflict. The description's "mine" is the local side of the markers. Logged as kind `conflict`, which undo already refuses (design 1.4).
9. **`undo.undo_status`** checks a page of log entries with one log read and one `Root`; `undoable()` keeps its behaviour. The log page carries the flag; log events don't (the client refetches the visible page).
10. **Edit refused for a stale revision → 409 with the current issue,** so the editor can show both versions without a second request (design 2.5).
11. **Remote states** `local`, `ok`, `down`, `unknown`: from a background check at start, from each sync's skipped lines, and from `POST /api/check`. The design's "skipped" is shown as `down` with sync's reason.
12. **Config files** are served read-only as text (design non-goal: shown, not edited) with `token:` values redacted; the structured view has no token keys at all.
13. **Frontend location** `src/iss/static/` (gitignored, written by stage 3's build). When missing, `iss serve` prints the message and still starts (the API and stage 3's dev server need it); `/` answers 503 with the message. The README's `npm run build` line lands in stage 3 together with `web/`.
14. **`--allow-origin`** (loopback origins only) lets stage 3's Vite dev server call the API; without it only the server's own origin is accepted.
15. **One server per folder** via `.sync/serve/lock` (flock), which the existing `.sync/.gitignore` pattern `lock` already keeps out of git, so `lock.py` and its test stay as they are.
16. **Stopping during a sync** waits for it: a sync killed half-way leaves pushed issues without their snapshot. A second Ctrl+C still kills.
17. **Default port 8765.**
18. **No `status` endpoint:** `ops.status` takes the write lock and rewrites lists; everything it reports is in the summaries (`unpushed`, `conflict`, `comment_waiting`, `new_issue`, `unknown_tags`), `/api/conflicts` and `/api/pending`.
19. **Labels check is a `GET`** though it calls GitLab (it writes nothing); creating group labels is a `POST` per remote.
20. **Dev group repeats the web packages** with the extra's floors, so `uv sync` and `uv run pytest -q` include them without `--extra web`.
21. **Server tests** live in `tests/server/` (each module `importorskip("fastapi")`), on a folder built once per session and copied per test; that copy's GitLab remotes point at a refused port so no test can change a shared fake. Tests that talk to GitLab use `srv_net` with their own fakes.
22. **One issue in full is read from disk on request,** not from the index, so its revision always matches the bytes an edit will be checked against.
23. **`recent`** (open, or closed within `closed_days`) is computed by the server with BOARD.md's rule, so the project view's default ("open plus recently closed") needs no date logic in the browser.
24. **Config files are redacted by parsing them:** the value of every `token:` key (also `password:`, `secret:`, `*_token:`) is replaced at the YAML parser's node positions, however it is written; every other byte stays. A file that doesn't parse has each line mentioning `token`, with its more-indented continuation, replaced by a comment.
25. **`X-Iss: 1` on every API request from the frontend.** `GET /api/labels` and `GET /api/boards` call GitLab, so they answer 403 without it (another site's `<img src>` can't add a header); any `/api` request whose `Sec-Fetch-Site` is not `same-origin` or `none` is refused unless it carries an allowed Origin (a `--allow-origin` dev server).
26. **Renames are published:** a write that numbers a hand-made local `new-*.md`, and a sync that creates issues in GitLab, send a `renamed` event (`{"renamed": {old address: new address}}`) after the rescan that has the new addresses; a write's response carries the same map in `renamed`.
27. **Go-to:** `GET /api/resolve?q=` takes an address, short ref, file path or GitLab issue URL and answers `{address}` or, when it fits several issues, `{candidates}`; 404 when none. An ambiguous address anywhere else answers 409 with `candidates` in the error body.
28. **Bulk over a TODO selection** carries the plain task lines too (`todo_lines`, `todo_revision`): one `ops.bulk_edit`, one entry whose TODO.md diff holds the task changes, one undo.

## Coverage

| design bullet / API need | task |
|---|---|
| 2.1 `iss serve [--port N] [--open]` | 17 |
| 2.1 binds `127.0.0.1` only | 17 (`build_config`, `test_live_binds_loopback_only`, no `--host`) |
| 2.1 installed with `iss[web]` (FastAPI, uvicorn, watchfiles); without it, says how | 1 (extra), 17 (`test_serve_without_extra_says_how`) |
| 2.1 built frontend inside the package, served by the same process; not committed | 6, 1 (`.gitignore`), 18 (wheel check) |
| 2.1 frontend missing: `iss serve` says so | 6 (page), 17 (printed) |
| 2.1 Host and Origin checked, others rejected | 5, 12 (wired) |
| 2.1 one server per folder; lock only while writing | 17 (`server_lock`), 12 (`run_op` uses stage 1 operations) |
| 2.2 index: parse everything at start; watcher updates, debounced | 11, 7, 12 (wiring) |
| 2.2 events: one SSE stream; issue, lists, config, log, sync progress | 4, 12, 8, 17 (live) |
| 2.2 API config (workspaces, projects, repos, columns, marks, priorities, remotes; never tokens) | 10, 12 |
| 2.2 issues compact (address, short ref, title, column, closed, tags, priority, due, estimate, updated, conflict, not-pushed fields, TODO heading, comment count, new-comment flag) | 10, 11, 12 |
| 2.2 one issue in full (description, comments, read-only fields, base values, revision) | 10, 12 |
| 2.2 edit one; bulk; new | 13 |
| 2.2 text search over titles, descriptions, comments | 11, 12 |
| 2.2 TODO structure and every todo operation incl. task to local issue | 10, 12, 14 |
| 2.2 sync start (one at a time), state; check; labels; boards | 8, 16 |
| 2.2 log paging; undo one entry | 11, 15 (with Task 3's flags) |
| 2.2 sync in a worker thread with progress; edits queued behind the lock | 8, 12 (`wait=math.inf`), 13 (`test_edit_waits_behind_held_lock`) |
| 2.2 config that fails to load: server stays up and serves the error | 11, 12 |
| Need: delete (local / not pushed) | 13 |
| Need: log filters all / not pushed / sync / this issue; "undoable?" per entry | 11, 15, 3 |
| Need: conflicts list with mine/theirs per field; resolve operation | 9, 15 |
| Need: labels create-group per remote | 16 |
| Need: "Apply list edits" and pending indicator | 11, 12, 13 |
| Need: remote states (top bar) | 8, 16 |
| Need: config files read-only, never tokens | 10, 12 |
| Need: new-issue repo default and one-line syntax | 13 (`where` + `line` as `ops.new_issue`) |
| Need: editor reload on outside change (both versions) | 11 (events), 13 (409 with current) |
| Need: on-TODO dot, "recently closed" default, unknown-tag flag, tag completion | 10 (`on_todo`, `recent`, `unknown_tags`, `RepoView.labels`) |
| Testing (server): TestClient over a temporary folder and the fake GitLab | 1, 12–16, 17 (live) |
| Constraint: CLI unchanged except `iss serve`; CLI never loads web code | 1 (`test_cli_does_not_import_web_stack`), 17 |
| Constraint: web deps optional; `uv run pytest -q` runs server tests | 1 |

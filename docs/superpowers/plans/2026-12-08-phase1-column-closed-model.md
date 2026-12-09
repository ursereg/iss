# Phase 1: column + closed status model — Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Replace iss's single `status` (column and open/closed mixed) with two independent fields, `column` (board label, shown as the checkbox mark + `#column`) and `closed` (GitLab state, shown by crossing the line out), with marks defined once in `iss.yaml` and column→label mappings per workspace.

**Architecture:** Two small config classes (`Marks`, `Columns`) replace `Flow`/`Column`. Issue records carry `column` + `closed` instead of `status`; every reader/writer of `status` (GitLab mapping, issue files, 3-way merge, push payload, line render/parse, list ingest, BOARD/INDEX, `iss new`, `iss boards`) is switched over. Everything stays in `iss.py`.

**Tech Stack:** Python 3.9+, `requests`, `pyyaml`, pytest with the in-process fake GitLab in `tests/fake_gitlab.py`.

**Spec:** `docs/superpowers/specs/2026-12-08-global-list-design.md` — sections 1 (status model) and 2 (line format). Read both.
The spec puts the strike-through line format in phase 2; it is pulled into phase 1 because once closed stops being a column, crossing out is the only way a line can show or set it. The global `TODO.md` stays in phase 2.

**Run tests with:** `uv run --no-project -q --with requests --with pyyaml --with pytest python -m pytest -q` (no local install of the deps; this is the established way here).

## Global Constraints

- Default marks when `iss.yaml` has no `marks:`: `{" ": ["backlog", "todo"], "/": ["doing"], "h": ["on_hold"], "x": ["done"]}`.
- Default columns when `workspace.yaml` has no `columns:`: `backlog, todo, doing, on_hold, done`, each labelled `status::<name>`; `default_column: backlog`.
- A `workspace.yaml` containing `flow:` is an error: `UserError` whose message contains `old \`flow:\` format` and `iss boards`. No migration.
- Every column of a workspace must appear in exactly one mark; else `UserError` naming the workspace and column and saying to add it to `marks:` in iss.yaml.
- Closing/reopening never touches labels. Changing column removes every other board label of that workspace and adds the new column's label (none for a `null` column).
- Crossed out = closed only when `~~` wraps **everything after the checkbox**; iss always writes it that way.
- Old-format issue files (`status:` front matter) and old `.sync/` snapshots are not migrated: only `try/` has them, and Task 4 recreates it.
- Never print the token; `.secrets/` stays out of git.

## Review Focus

1. A line with `~~` around only part of the title (`Fix ~~typo~~ here`) must not close the issue, and the `~~` text must survive in the title. → test in Task 2.
2. A mark whose columns this workspace lacks (`[h]` with no `on_hold`) must be refused and reported, while other edits on the same line (tags, `!`) still apply. → test in Task 2.
3. `[X]` typed by an editor that capitalises must mean the same as `[x]`. → test in Task 1.
4. Closing from iss must leave every label in place (board label included), and reopening must keep the column. → test in Task 2.
5. An issue file naming a column that no longer exists in `workspace.yaml` must be reported and skipped while the rest syncs. → test in Task 2 (port of `test_bad_file_is_skipped`).

---

### Task 1: `Marks` and `Columns` config classes

**Files:**
- Modify: `iss.py` (add next to `class Flow`, ~line 135–185; `Flow` stays until Task 2)
- Test: `tests/test_model.py` (new; pure unit tests, no fake server)

**Interfaces:**
- Produces:
  - `DEFAULT_MARKS: dict[str, list[str]]`, `DEFAULT_COLUMNS: dict[str, str | None]` (values per Global Constraints)
  - `class Marks: __init__(self, cfg: dict | None)`; attrs `by_column: dict[str, str]`; `mark_of(column: str) -> str` (`" "` for unknown); `columns_of(mark: str) -> list[str]` (`[]` for unknown; `"X"` treated as `"x"` when `"X"` isn't itself a key)
  - `class Columns: __init__(self, cfg: dict, where: str)` where `cfg` is the whole workspace.yaml dict and `where` names it in errors; attrs `names: list[str]` (board order), `label: dict[str, str | None]`, `labels: set[str]` (non-null), `default: str`; `column_of(labels: list[str]) -> str` (furthest in `names` order among present board labels, else `default`); `for_mark(mark: str, marks: Marks) -> str | None` (first of `marks.columns_of(mark)` that is in `names`)
  - `check_marks(columns: Columns, marks: Marks, where: str) -> None` raising `UserError`

- [ ] **Step 1: Write failing tests** in `tests/test_model.py`:

```python
def test_marks_defaults_and_lookup():
    m = iss.Marks(None)
    assert m.mark_of("todo") == " " and m.mark_of("doing") == "/" and m.mark_of("on_hold") == "h"
    assert m.columns_of("x") == ["done"] and m.columns_of("X") == ["done"] and m.columns_of("?") == []


def test_marks_reject_bad_config():
    with pytest.raises(iss.UserError):
        iss.Marks({"xx": ["done"]})  # key not one char
    with pytest.raises(iss.UserError):
        iss.Marks({" ": ["a"], "/": ["a"]})  # column in two marks


def test_columns_defaults_order_and_null():
    c = iss.Columns({}, "w")
    assert c.names == ["backlog", "todo", "doing", "on_hold", "done"] and c.default == "backlog"
    assert c.label["doing"] == "status::doing"
    g = iss.Columns({"columns": {"open": None, "backlog": "backlog"}}, "w")
    assert g.default == "open" and g.labels == {"backlog"}
    assert g.column_of(["aaa"]) == "open" and g.column_of(["backlog", "x"]) == "backlog"
    assert c.column_of(["status::todo", "status::doing"]) == "doing"  # furthest wins


def test_columns_for_mark():
    m, g = iss.Marks(None), iss.Columns({"columns": {"backlog": "b", "doing": "d"}}, "w")
    assert g.for_mark(" ", m) == "backlog" and g.for_mark("/", m) == "doing" and g.for_mark("h", m) is None


def test_columns_reject_old_flow_and_two_nulls_and_bad_default():
    with pytest.raises(iss.UserError, match="old `flow:` format.*iss boards"):
        iss.Columns({"flow": []}, "w")
    with pytest.raises(iss.UserError):
        iss.Columns({"columns": {"a": None, "b": None}}, "w")
    with pytest.raises(iss.UserError):
        iss.Columns({"columns": {"a": "a"}, "default_column": "z"}, "w")


def test_check_marks_requires_every_column():
    with pytest.raises(iss.UserError, match="open.*marks"):
        iss.check_marks(iss.Columns({"columns": {"open": None}}, "test"), iss.Marks(None), "test")
```

Header of the file: same `sys.path` inserts and `import iss` as `tests/test_iss.py` lines 1–13 (without `FakeGitLab`).

- [ ] **Step 2: Run** `... pytest -q tests/test_model.py` — Expected: FAIL, `AttributeError: module 'iss' has no attribute 'Marks'`.
- [ ] **Step 3: Implement** `DEFAULT_MARKS`, `DEFAULT_COLUMNS`, `Marks`, `Columns`, `check_marks` in `iss.py`. With no `null` column and no `default_column`, the default is the first column.
- [ ] **Step 4: Run** the full suite — Expected: all pass (old tests untouched).
- [ ] **Step 5: Commit** `git add iss.py tests/test_model.py && git commit -m "model: Marks and Columns config classes"` (+ Co-Authored-By trailer).

---

### Task 2: Switch iss to `column` + `closed`

One cohesive switch: half of it would leave the suite red.

**Files:**
- Modify: `iss.py` — constants `FIELDS`/`SCALARS` (l.38–46), `Flow`/`Column` (delete), `Workspace` (l.214), `Root.__init__` (l.238–260), `from_remote` (l.~395), `read_local`/`render_issue` (l.~450–490), `push_payload` (l.~595), `sync_issue` multi-label message (l.~713), `create_issue` (l.~786), `LINE_RE`/`parse_line`/`line_attrs`/`render_line` (l.~808–880), `ingest` (l.~895), `regen` BOARD/INDEX (l.~960–1025), `cmd_new` (l.~1155), `INIT_CONFIG`/`INIT_WORKSPACE` (l.~1241–1270; the test fixture runs `iss init`, so the templates must switch here)
- Test: `tests/test_iss.py` (port + new tests below)

**Interfaces:**
- Consumes: Task 1 classes.
- Produces:
  - `Workspace` fields: `columns: Columns`, `marks: Marks` (the root's, shared) replace `flow`. `Root` reads `marks:` from iss.yaml, builds each `Columns(wcfg, ws_name)`, then `check_marks`.
  - Record keys: `title, description, column, closed, tags, priority, due, estimate`. `FIELDS` in that order; `SCALARS = ["title", "column", "closed", "priority", "due", "estimate"]`.
  - Issue file front matter: `column: <name>` and `closed: true|false` replace `status:`. Unknown column → read error containing `not a column`.
  - `parse_line(s) -> dict | None` gains `"struck": bool`; `line_attrs(it) -> {"title","column","closed","tags","priority","due","est","mark"}` (also what `state["rendered"]` stores).
  - `render_line` output: `{indent}- [{mark}] {~~ if closed}[{ref}]({link}) {title} #{column} #tags… !… [due] est:…{~~ if closed}`.

- [ ] **Step 1: Write the new failing tests** in `tests/test_iss.py`:

```python
def test_close_and_reopen_by_crossing_out_keep_labels(env, capsys):
    root, a, b = env
    a.add_issue("group/api", "Thing", labels=["backend", "status::doing"])
    run("pull", "-r", "a")
    board = root / "work" / "BOARD.md"
    line = next(l for l in board.read_text().splitlines() if "[api#1]" in l)
    board.write_text(board.read_text().replace(line, line.replace("] [api#1]", "] ~~[api#1]") + "~~"))
    run("sync", "-r", "a")
    i = a.issue("group/api", 1)
    assert i["state"] == "closed" and i["labels"] == ["backend", "status::doing"]
    assert "- [/] ~~[api#1](example/api/1-thing.md) Thing #doing #backend~~" in board.read_text()
    board.write_text(board.read_text().replace("~~", ""))
    run("sync", "-r", "a")
    assert a.issue("group/api", 1)["state"] == "opened" and "status::doing" in a.issue("group/api", 1)["labels"]


def test_remote_close_crosses_out_and_keeps_column(env, capsys):
    root, a, b = env
    a.add_issue("group/api", "Thing", labels=["status::todo"])
    run("pull", "-r", "a")
    a.edit("group/api", 1, state="closed")
    run("pull", "-r", "a")
    assert "- [ ] ~~[api#1](example/api/1-thing.md) Thing #todo~~" in (root / "work" / "BOARD.md").read_text()
    assert "closed: true" in issue_file(root, "api", 1).read_text()


def test_marks_change_column_not_state(env, capsys):
    root, a, b = env
    a.add_issue("group/api", "Thing", labels=["status::todo"])
    run("pull", "-r", "a")
    board = root / "work" / "BOARD.md"
    board.write_text(board.read_text().replace("- [ ] [api#1]", "- [x] [api#1]"))
    run("sync", "-r", "a")
    i = a.issue("group/api", 1)
    assert i["state"] == "opened" and i["labels"] == ["status::done"]


def test_partial_strike_is_not_closed():
    p = iss.parse_line("- [ ] [a#1](x.md) Fix ~~typo~~ here #todo")
    assert p["struck"] is False and p["title"] == "Fix ~~typo~~ here"
    assert iss.parse_line("- [ ] ~~[a#1](x.md) Fix it #todo~~")["struck"] is True


def test_mark_without_column_is_refused_other_edits_apply(env, capsys):
    root, a, b = env
    (root / "work" / "workspace.yaml").write_text(
        'columns: {backlog: "status::backlog", doing: "status::doing", done: "status::done"}\n'
    )
    a.add_issue("group/api", "Thing")
    run("pull", "-r", "a")
    board = root / "work" / "BOARD.md"
    board.write_text(
        board.read_text().replace(
            "- [ ] [api#1](example/api/1-thing.md) Thing #backlog",
            "- [h] [api#1](example/api/1-thing.md) Thing #backlog !!",
        )
    )
    run("sync", "-r", "a")
    out = capsys.readouterr().out
    assert "no column for [h]" in out
    assert a.issue("group/api", 1)["labels"] == ["priority::medium"]
```

- [ ] **Step 2: Port existing tests** (exact changes):
  - `test_full_flow`: `"status: doing"` → `"column: doing"` and `"closed: false"`; replace the `## done` assertion with `assert "- [ ] ~~[api#2](example/api/2-old-thing.md) Old thing #todo~~" in board`.
  - `test_board_and_todo_edits`: the TODO line for "Three" is closed by crossing out instead of `[x]` (`three.replace("] [api#3]", "] ~~[api#3]").replace("Three", "Three renamed") + "~~"`); keep `i3["state"] == "closed"` and `"front end" in i3["labels"]`, add `"status::todo" in i3["labels"]`; expected TODO line becomes `"- [ ] ~~[api#3](example/api/3-three.md) Three renamed #todo #front_end~~"`.
  - `test_bad_file_is_skipped`: `status="nonsense"` → `column="nonsense"`; expect `"not a column"`.
  - `test_boards_command_and_custom_labels` second half: write `workspace.yaml` as `columns: {open: null, to_do: "To Do", in_progress: "In Progress"}\ndefault_column: open\n` and append `marks: {" ": [open, to_do], "/": [in_progress], "x": [done]}` to iss.yaml; `fm_edit(..., status=…)` → `column=…`; assertions `"column: in_progress"` and the label assertions stay. Its first half (the `iss boards` output) is untouched here: `cmd_boards` changes only in Task 3.
  - Any other `status:` / `#done`-means-closed assumption the run reveals: same rule (closed = crossed out, `[x]` = done column).
- [ ] **Step 3: Run** — Expected: new tests and ported tests FAIL.
- [ ] **Step 4: Implement the switch** (interfaces above). Pinned behaviour:
  - `from_remote`: `column = ws.columns.column_of(labels)`, `closed = state == "closed"`; tags exclude `ws.columns.labels` and priority labels.
  - `push_payload`: column change → `remove_labels` = raw ∩ `ws.columns.labels` minus the new label, `add_labels` = new label if not null; closed change → `state_event` only.
  - `ingest` precedence for column: (1) a `#tag` naming a column of this workspace that differs from the previous column; (2) on BOARD.md, a heading naming a column that differs; (3) a changed mark → `ws.columns.for_mark(mark, ws.marks)`, and if `None` report `"{file}: this workspace has no column for [{mark}]"` and leave the column alone. Closed: `struck != previous closed` → `up["closed"] = struck`. Tags naming columns are not tags.
  - `regen` BOARD: one `## <column>` per `ws.columns.names`; members = items in that column that are open, or closed and within `closed_days`; order kept as today. INDEX: open items sorted by column position; recently closed in the existing `<details>` block.
  - `create_issue`: label of the column (if any), then `state_event: close` if `closed`. `cmd_new`: a `#word` naming a column sets the column; default `ws.columns.default`, `closed: False`.
  - `INIT_WORKSPACE`: the default `columns:` + `default_column: backlog` + the existing priority block. `INIT_CONFIG`: add a commented `marks:` block equal to the defaults.
  - Delete `Flow`, `Column`, `DEFAULT_FLOW`.
- [ ] **Step 5: Run** the full suite — Expected: all pass.
- [ ] **Step 6: Commit** `git commit -am "model: column + closed instead of status; ~~ closes"` (+ trailer).

---

### Task 3: `iss boards` output, templates, README

**Files:**
- Modify: `iss.py` `cmd_boards` (l.~1193), argparse help strings mentioning "flow"; `README.md` sections "Where to edit", "Mapping to GitLab", "Using your existing GitLab boards", "Conflicts"
- Test: `tests/test_iss.py::test_boards_command_and_custom_labels` (first half)

**Interfaces:**
- Consumes: `Marks` (to list columns that have no mark yet).

- [ ] **Step 1: Update the test's `iss boards` assertions** to the new output:

```python
assert "columns:\n  open: null" in out and "default_column: open" in out
assert '  testing: "QA::Testing"' in out and "scope (premium): labels: qa" in out
assert "non-label list" in out and "default_column: testing" in out
assert "no mark yet" in out and "closed" not in out.split("columns:")[1].split("\n#")[0]
```

- [ ] **Step 2: Run** it — Expected: FAIL.
- [ ] **Step 3: Implement.** Per board print `columns:` (Open list → `open: null  # GitLab's Open list: no board label`, then label lists in position order, quoted), `default_column:`, and a comment `# no mark yet (add to marks: in iss.yaml): <names>` for columns not in the current marks; no closed entry. README: describe marks (`[ ] [/] [h] [x]` = columns, configurable), crossing out = close/reopen (labels untouched), `columns:` per workspace, and replace `flow:` everywhere.
- [ ] **Step 4: Run** the full suite — Expected: all pass. Also `grep -n "flow" iss.py README.md` shows no remaining user-facing `flow` wording (internal comments allowed).
- [ ] **Step 5: Commit** `git commit -am "boards/init/README: columns + marks"` (+ trailer).

---

### Task 4: Live check against gitlab.com `test-iss1`

**Files:** none in the repo (works in `try/`, which is git-ignored).

- [ ] **Step 1: Recreate `try/`.** `mv try try.old`; new `try/iss.yaml` with remote `gl` exactly as before (`token_cmd: "cat /home/mmacias/git/tools/iss/.secrets/gitlab-com.token"`, `timeout: 15`) plus `marks: {" ": [open, backlog, todo], "/": [doing], "h": [on_hold], "x": [done]}`. Run `iss boards test-iss1 -r gl`, paste its `columns:` into `try/test/workspace.yaml`, add `done: "done"` (the group already has that label). Same `test/iss1/project.yaml` (repos `a`, `b`). `git init` in `try/`.
- [ ] **Step 2: Pull.** Expected: closed issues (a#4/a#5/a#6 at the time of writing; check with the API) appear crossed out under their column, a#5 (labels `done`) as `[x] ~~…~~ #done`; `iss pull` again prints `nothing to do`.
- [ ] **Step 3: Push round trip**, verifying each with `python3 /tmp/claude-1000/s/205057129624/scratchpad/gl.py GET /projects/test-iss1%2Ftest-iss-a/issues/<iid> - state,labels` (recreate the helper from the conversation if the scratchpad was cleared: it reads the token file and prints `[status] json`):
  - cross out an open issue's line → `state: closed`, labels unchanged;
  - remove the `~~` → `opened`, labels unchanged;
  - `[x]` on an open line → label `done` added, board label removed, still `opened`;
  - `[h]` on a line → report says `no column for [h]`, nothing pushed for column.
- [ ] **Step 4: Report** results in the conversation, including anything unexpected verbatim. Nothing to commit.

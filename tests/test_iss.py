import json
import re
import shutil
import subprocess

import pytest
from fake_gitlab import FakeGitLab

from iss.cli import INIT_WORKSPACE, main
from iss.config import Remote, Root
from iss.errors import ApiError
from iss.gitlab import GitLab, issue_ref
from iss.inbox import InboxEvent, apply_inbox
from iss.issuefile import update_frontmatter
from iss.lists import parse_line, refresh_lists
from iss.report import Report
from iss.util import fmt_dur, parse_dur


@pytest.fixture
def env(tmp_path, monkeypatch):
    a, b = FakeGitLab(), FakeGitLab()
    root = tmp_path / "issues"
    main(["init", str(root)])
    (root / "iss.yaml").write_text(f"""
remotes:
  a: {{url: "{a.url}", new_labels: project, token_env: TOK, timeout: 3}}
  b: {{url: "{b.url}", new_labels: project, token_env: TOK, timeout: 3}}
  hidden: {{url: "http://127.0.0.1:1", token_env: TOK, timeout: 1}}
""")
    proj = root / "work" / "example"
    (proj / "project.yaml").write_text("repos:\n  api: a:group/api\n  infra: b:ops/infra\n")
    (root / "work" / "second").mkdir()
    (root / "work" / "second" / "project.yaml").write_text("repos:\n  vpn: hidden:hidden/repo\n")
    monkeypatch.setenv("TOK", "secret")
    monkeypatch.setenv("ISS_ROOT", str(root))
    yield root, a, b
    a.stop()
    b.stop()


def run(*args):
    assert main(list(args)) == 0


def issue_file(root, repo, iid):
    return next((root / "work" / "example" / repo).glob(f"{iid}-*.md"))


def fm_edit(path, **kw):
    update_frontmatter(path, kw)


def test_full_flow(env, capsys):
    root, a, b = env
    a.add_issue("group/api", "Fix login timeout", "Users get logged out.", ["backend", "status::doing"])
    a.add_issue("group/api", "Old thing", "", ["status::todo"], state="closed")
    b.add_issue("ops/infra", "Rotate certs", "", ["priority::high"], due="2026-12-20", estimate=7200)

    run("pull")
    out = capsys.readouterr().out
    assert "not reachable" in out  # 'off' remote skipped, others fine
    f1 = issue_file(root, "api", 1)
    text = f1.read_text()
    assert "column: doing" in text and "closed: false" in text and "tags: [backend]" in text
    board = (root / "work" / "BOARD.md").read_text()
    assert re.search(
        r"## doing\n\n- \[/\] \[api#1\]\(example/api/1-fix-login-timeout\.md\) Fix login timeout #doing #backend", board
    )
    assert "[infra#1](example/infra/1-rotate-certs.md) Rotate certs #backlog !!! [2026-12-20] est:2h" in board
    assert "- [ ] ~~[api#2](example/api/2-old-thing.md) Old thing #todo~~" in board  # recently closed
    assert (root / "work" / "example" / "INDEX.md").exists()
    assert (root / ".git").exists()

    # local edits: title + tag in the file, comment
    text = f1.read_text().replace("title: Fix login timeout", "title: Fix login timeout on mobile")
    text = text.replace("tags: [backend]", "tags: [backend, mobile]")
    text += "Looking into it.\n"
    f1.write_text(text)
    run("status")
    assert "modified" in capsys.readouterr().out
    run("sync", "-r", "a")
    i = a.issue("group/api", 1)
    assert i["title"] == "Fix login timeout on mobile"
    assert "mobile" in i["labels"] and "status::doing" in i["labels"]
    assert a.project("group/api")["notes"][1][-1]["body"] == "Looking into it."
    t = f1.read_text()
    assert "### @me" in t and t.rstrip().endswith("## New comment")  # comment moved into the comments list


def test_three_way_merge_and_conflict(env, capsys):
    root, a, b = env
    a.add_issue("group/api", "Title", "line1\nline2\nline3", ["x"])
    run("pull")
    f = issue_file(root, "api", 1)

    # non-overlapping: they change description line3 + add label; I change line1 + remove label x
    a.edit("group/api", 1, description="line1\nline2\nline3 remote", labels=["x", "y"])
    f.write_text(f.read_text().replace("line1", "line1 local").replace("tags: [x]", "tags: []"))
    run("sync")
    i = a.issue("group/api", 1)
    assert i["description"] == "line1 local\nline2\nline3 remote"
    assert i["labels"] == ["y"]

    # conflicting title edits -> flagged, nothing pushed
    a.edit("group/api", 1, title="Their title")
    fm_edit(f, title="My title")
    capsys.readouterr()
    run("sync")
    assert "conflict in title" in capsys.readouterr().out
    assert a.issue("group/api", 1)["title"] == "Their title"
    t = f.read_text()
    assert "conflict:" in t and "GitLab has: Their title" in t
    run("sync")
    assert "unresolved conflict" in capsys.readouterr().out
    # resolve: keep mine, drop conflict key
    t = re.sub(r"conflict:.*\n", "", t)
    f.write_text(t)
    run("sync")
    assert a.issue("group/api", 1)["title"] == "My title"

    # description conflict -> markers
    a.edit("group/api", 1, description="line1 local\nline2 THEIRS\nline3 remote")
    f.write_text(f.read_text().replace("line2", "line2 MINE"))
    run("sync")
    t = f.read_text()
    assert "<<<<<<< local" in t and ">>>>>>> remote" in t
    assert a.issue("group/api", 1)["description"].count("THEIRS") == 1


def test_board_and_todo_edits(env, capsys):
    root, a, b = env
    a.add_issue("group/api", "One", "", ["status::todo"])
    a.add_issue("group/api", "Two", "", [])
    a.add_issue("group/api", "Three", "", ["status::todo", "front end"])
    run("pull", "-r", "a")
    board_p = root / "work" / "BOARD.md"
    board = board_p.read_text()

    # move "One" under ## doing, give "Two" a tag/priority/date/estimate
    lines = board.splitlines()
    one = next(l for l in lines if "One" in l)
    lines.remove(one)
    lines.insert(lines.index("## doing") + 1, one)
    lines = [l.replace("Two #backlog", "Two #backlog #urgent !! [2026-12-24] est:1h30m") for l in lines]
    board_p.write_text("\n".join(lines) + "\n")

    # TODO: tick off Three, rename it, keep it in my own section
    three = next(l for l in board.splitlines() if "Three" in l)
    (root / "TODO.md").write_text(
        "# my list\n\n## this week\n"
        + three.replace("] [api#3]", "] ~~[api#3]")
        .replace("Three", "Three renamed")
        .replace("](example/", "](work/example/")
        + "~~"
        + "\n- [ ] personal note, untouched\n"
    )
    run("sync", "-r", "a")
    i1, i2, i3 = (a.issue("group/api", n) for n in (1, 2, 3))
    assert "status::doing" in i1["labels"] and "status::todo" not in i1["labels"]
    assert set(i2["labels"]) == {"urgent", "priority::medium"}
    assert i2["due_date"] == "2026-12-24" and i2["time_stats"]["time_estimate"] == 5400
    assert i3["state"] == "closed" and i3["title"] == "Three renamed"
    assert "front end" in i3["labels"]  # label with a space survives #front_end round trip
    assert "status::todo" in i3["labels"]  # closing keeps the board label

    todo = (root / "TODO.md").read_text()
    assert "## this week" in todo and "personal note, untouched" in todo
    assert "- [ ] ~~[api#3](work/example/api/3-three.md) Three renamed #todo #front_end~~" in todo
    board = board_p.read_text()
    assert board.index("One") > board.index("## doing")

    # remote change flows back into the TODO line
    a.edit("group/api", 3, title="Three, by someone else")
    run("pull", "-r", "a")
    assert "Three, by someone else" in (root / "TODO.md").read_text()


def test_new_issue_and_link_rename(env, capsys):
    root, a, b = env
    run("new", "work/example/api", "Write docs #docs #doing ! [2026-12-31] est:3h")
    newf = next((root / "work" / "example" / "api").glob("new-*.md"))
    board = (root / "work" / "BOARD.md").read_text()
    line = next(l for l in board.splitlines() if "Write docs" in l)
    assert "[api#new]" in line
    (root / "TODO.md").write_text("# todo\n\n" + line.replace("](example/", "](work/example/") + "\n")
    run("sync", "-r", "a")
    i = a.issue("group/api", 1)
    assert i["title"] == "Write docs"
    assert set(i["labels"]) == {"docs", "status::doing", "priority::low"}
    assert i["time_stats"]["time_estimate"] == 3 * 3600 and i["due_date"] == "2026-12-31"
    assert not newf.exists()
    assert "[api#1](work/example/api/1-write-docs.md)" in (root / "TODO.md").read_text()


def test_remote_comment_and_incremental(env, capsys):
    root, a, b = env
    a.add_issue("group/api", "Thing")
    run("pull", "-r", "a")
    a.comment("group/api", 1, "Any update?")
    run("pull", "-r", "a")
    t = issue_file(root, "api", 1).read_text()
    assert "### @bob" in t and "Any update?" in t
    # closed issues are listed with an updated_after window, open ones in full
    assert any("updated_after" in q and q.get("state") == "closed" for _, _, q in a.calls)
    assert "1 new comment" in capsys.readouterr().out


def test_dry_run_changes_nothing(env, capsys):
    root, a, b = env
    a.add_issue("group/api", "Thing")
    run("pull", "-r", "a")
    f = issue_file(root, "api", 1)
    fm_edit(f, title="Changed")
    before = f.read_text()
    run("sync", "-r", "a", "-n")
    assert "would push title=Changed" in capsys.readouterr().out
    assert a.issue("group/api", 1)["title"] == "Thing" and f.read_text() == before


def test_bad_file_is_skipped(env, capsys):
    root, a, b = env
    a.add_issue("group/api", "Thing")
    a.add_issue("group/api", "Other")
    run("pull", "-r", "a")
    fm_edit(issue_file(root, "api", 1), column="nonsense")
    fm_edit(issue_file(root, "api", 2), title="Other edited")
    run("sync", "-r", "a")
    assert "not a column" in capsys.readouterr().out
    assert a.issue("group/api", 2)["title"] == "Other edited"


def test_durations():
    assert parse_dur("1h30m") == 5400
    assert parse_dur("1d") == 8 * 3600
    assert parse_dur(2) == 7200
    assert fmt_dur(5400) == "1h30m"
    with pytest.raises(ValueError):
        parse_dur("soon")


def test_boards_command_and_custom_labels(env, capsys):
    root, a, b = env

    def lst(name, pos):
        return {"id": pos, "label": {"name": name}, "position": pos}

    a.boards[("groups", "group")] = [
        {"id": 1, "name": "Development", "hide_backlog_list": False, "lists": [lst("In Progress", 1), lst("To Do", 0)]},
        {
            "id": 2,
            "name": "QA",
            "hide_backlog_list": True,
            "labels": [{"name": "qa"}],
            "lists": [
                lst("QA::Testing", 0),
                lst("QA::Tested", 1),
                {"id": 9, "assignee": {"username": "x"}, "position": 2},
            ],
        },
    ]
    run("boards", "group", "-r", "a")
    out = capsys.readouterr().out
    assert "board “Development”" in out and '  to_do: "To Do"' in out
    assert out.index("to_do") < out.index("in_progress")  # board order
    assert "columns:\n  open: null" in out and "default_column: open" in out
    assert '  testing: "QA::Testing"' in out and "scope (premium): labels: qa" in out
    assert "non-label list" in out and "default_column: testing" in out
    assert "no mark yet" in out and "closed" not in out.split("columns:")[1].split("\n#")[0]
    a.boards[("projects", "group/api")] = []
    run("boards", "group/api", "-r", "a")
    assert "has no boards" in capsys.readouterr().out

    # use the Development board as the flow (plain labels, Open = no label)
    (root / "work" / "workspace.yaml").write_text(
        'columns: {open: null, to_do: "To Do", in_progress: "In Progress"}\ndefault_column: open\n'
    )
    cfg = root / "iss.yaml"
    cfg.write_text(cfg.read_text() + 'marks: {" ": [open, to_do], "/": [in_progress], "x": [done]}\n')
    a.add_issue("group/api", "Both lists", "", ["To Do", "In Progress"])  # free tier allows this
    a.add_issue("group/api", "Unlabelled")
    run("pull", "-r", "a")
    out = capsys.readouterr().out
    assert "has 2 board labels" in out
    f = issue_file(root, "api", 1)
    assert "column: in_progress" in f.read_text()  # furthest along the board wins
    fm_edit(f, column="to_do")
    fm_edit(issue_file(root, "api", 2), column="in_progress")
    run("sync", "-r", "a")
    assert a.issue("group/api", 1)["labels"] == ["To Do"]
    assert a.issue("group/api", 2)["labels"] == ["In Progress"]
    fm_edit(f, column="open")
    run("sync", "-r", "a")
    assert a.issue("group/api", 1)["labels"] == [] and a.issue("group/api", 1)["state"] == "opened"


def test_readonly_remote_never_writes(env, capsys):
    root, a, b = env
    cfg = root / "iss.yaml"
    cfg.write_text(cfg.read_text().replace("timeout: 3}\n  b:", "timeout: 3, readonly: true}\n  b:", 1))
    assert "readonly" in cfg.read_text()
    a.add_issue("group/api", "Thing")
    run("pull", "-r", "a")
    f = issue_file(root, "api", 1)
    fm_edit(f, title="Changed")
    run("new", "work/example/api", "Brand new")
    run("sync", "-r", "a")
    out = capsys.readouterr().out
    assert "read-only" in out
    assert a.issue("group/api", 1)["title"] == "Thing"
    assert len(a.project("group/api")["issues"]) == 1
    assert "Changed" in f.read_text()  # local edit kept, not lost
    with pytest.raises(ApiError, match="read-only"):
        GitLab("a", Remote(url=a.url, token="x", readonly=True)).req("PUT", "/x")


def test_token_without_version_access_still_syncs(env, capsys):
    root, a, b = env
    a.version_forbidden = True
    a.add_issue("group/api", "Thing")
    run("check")
    assert "✓ a" in capsys.readouterr().out
    run("pull", "-r", "a")
    assert issue_file(root, "api", 1).exists()


def test_new_keeps_unsynced_board_edits(env, capsys):
    root, a, b = env
    a.add_issue("group/api", "Thing")
    run("pull", "-r", "a")
    board = root / "work" / "BOARD.md"
    board.write_text(board.read_text().replace("Thing #backlog", "Thing #backlog !!"))
    run("new", "work/example/api", "Another")
    assert "priority: 2" in issue_file(root, "api", 1).read_text()
    assert "Thing #backlog !!" in board.read_text()


def test_comment_on_older_closed_issue_arrives_and_is_reported(env, capsys):
    root, a, b = env
    a.add_issue("group/api", "Old closed", state="closed")
    a.add_issue("group/api", "Newer closed", state="closed")
    run("pull", "-r", "a")
    capsys.readouterr()
    a.comment("group/api", 1, "Late remark")
    run("pull", "-r", "a")
    assert "Late remark" in issue_file(root, "api", 1).read_text()
    assert "1 new comment" in capsys.readouterr().out


def test_dry_run_leaves_files_untouched_but_shows_list_edits(env, capsys):
    root, a, b = env
    a.add_issue("group/api", "Thing")
    a.add_issue("group/api", "Other")
    run("pull", "-r", "a")
    board = root / "work" / "BOARD.md"
    board.write_text(board.read_text().replace("Thing #backlog", "Thing #backlog !!"))
    (root / "TODO.md").write_text("# mine\n- [ ] [api#2](work/example/api/2-other.md) Other #backlog !\n")
    snap = {p: p.read_bytes() for p in root.rglob("*") if p.is_file() and ".git" not in p.parts}
    capsys.readouterr()
    run("sync", "-r", "a", "-n")
    out = capsys.readouterr().out
    assert "add_labels=priority::medium" in out and "add_labels=priority::low" in out
    assert {p: p.read_bytes() for p in snap} == snap
    run("sync", "-r", "a")
    out = capsys.readouterr().out
    assert out.count("edited on the list") == 2 and a.issue("group/api", 1)["labels"] == ["priority::medium"]
    assert a.issue("group/api", 2)["labels"] == ["priority::low"]


def test_bad_token_is_not_called_unreachable(env, capsys):
    root, a, b = env
    cfg = root / "iss.yaml"
    cfg.write_text(cfg.read_text().replace("token_env: TOK, timeout: 3}\n  b:", "token: wrong, timeout: 3}\n  b:", 1))
    run("pull")
    out = capsys.readouterr().out
    assert "remote a\n  ✗ skipped, token or access problem" in out
    assert "remote hidden\n  ✗ skipped, not reachable" in out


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
    p = parse_line("- [ ] [a#1](x.md) Fix ~~typo~~ here #todo")
    assert p["struck"] is False and p["title"] == "Fix ~~typo~~ here"
    assert parse_line("- [ ] ~~[a#1](x.md) Fix it #todo~~")["struck"] is True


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


def test_unreadable_file_is_not_overwritten(env, capsys):
    root, a, b = env
    a.add_issue("group/api", "Thing")
    run("pull", "-r", "a")
    f = issue_file(root, "api", 1)
    fm_edit(f, column="testing")
    f.write_text(f.read_text() + "my precious notes\n")
    before = f.read_text()
    run("sync", "-r", "a")
    assert "not a column" in capsys.readouterr().out
    assert f.read_text() == before


def test_tag_added_after_strike_keeps_issue_closed(env, capsys):
    root, a, b = env
    a.add_issue("group/api", "Thing", labels=["status::todo"], state="closed")
    run("pull", "-r", "a")
    board = root / "work" / "BOARD.md"
    board.write_text(board.read_text().replace("Thing #todo~~", "Thing #todo~~ #followup"))
    run("sync", "-r", "a")
    out = capsys.readouterr().out
    i = a.issue("group/api", 1)
    assert i["state"] == "closed" and "followup" in i["labels"] and not any("~" in l for l in i["labels"])
    assert "doesn't wrap the whole line" in out


def test_strike_over_title_only_does_not_mangle_title(env, capsys):
    root, a, b = env
    a.add_issue("group/api", "Thing", labels=["status::todo"])
    run("pull", "-r", "a")
    board = root / "work" / "BOARD.md"
    board.write_text(
        board.read_text().replace(
            "- [ ] [api#1](example/api/1-thing.md) Thing #todo", "- [ ] ~~[api#1](example/api/1-thing.md) Thing~~ #todo"
        )
    )
    run("sync", "-r", "a")
    i = a.issue("group/api", 1)
    assert i["title"] == "Thing" and i["state"] == "opened"


def test_boards_runs_even_with_old_flow_config(env, capsys):
    root, a, b = env
    (root / "work" / "workspace.yaml").write_text("flow:\n  - {name: open, label: null}\n")
    a.boards[("groups", "group")] = [
        {
            "id": 1,
            "name": "Dev",
            "hide_backlog_list": False,
            "lists": [{"id": 1, "label": {"name": "To Do"}, "position": 0}],
        }
    ]
    run("boards", "group", "-r", "a")
    assert '  to_do: "To Do"' in capsys.readouterr().out


def test_column_label_cannot_be_a_priority_label(env, capsys):
    root, a, b = env
    (root / "work" / "workspace.yaml").write_text('columns: {backlog: "priority::high", done: "status::done"}\n')
    assert main(["board"]) == 2
    assert "priority" in capsys.readouterr().err


def test_unknown_key_file_skipped_rest_syncs(env, capsys):
    root, a, b = env
    a.add_issue("group/api", "One")
    a.add_issue("group/api", "Two")
    run("pull", "-r", "a")
    fm_edit(issue_file(root, "api", 1), owner="me", title="One changed")
    fm_edit(issue_file(root, "api", 2), title="Two changed")
    run("sync", "-r", "a")
    out = capsys.readouterr().out
    assert issue_file(root, "api", 1).name in out and "owner" in out
    assert a.issue("group/api", 1)["title"] == "One"
    assert a.issue("group/api", 2)["title"] == "Two changed"


def test_closed_must_be_true_or_false(env, capsys):
    root, a, b = env
    a.add_issue("group/api", "Thing", state="closed")
    run("pull", "-r", "a")
    fm_edit(issue_file(root, "api", 1), closed="true")
    run("sync", "-r", "a")
    assert "closed must be true or false" in capsys.readouterr().out
    assert a.issue("group/api", 1)["state"] == "closed"


def add_lab(root, projects="tools", repos="  cli: b:ops/cli\n"):
    (root / "lab" / projects).mkdir(parents=True)
    (root / "lab" / "workspace.yaml").write_text(INIT_WORKSPACE)
    (root / "lab" / projects / "project.yaml").write_text("repos:\n" + repos)


def test_global_todo_spans_workspaces(env, capsys):
    root, a, b = env
    add_lab(root)
    a.add_issue("group/api", "Api thing", labels=["status::todo"])
    b.add_issue("ops/cli", "Cli thing", labels=["status::todo"])
    run("pull")
    (root / "TODO.md").write_text(
        "# mine\n\n## today\n- [ ] send minutes ! [2026-12-09] #meeting\n"
        "- [x] [api#1](work/example/api/1-api-thing.md) Api thing #todo\n"
        "  - [ ] ~~[cli#1](lab/tools/cli/1-cli-thing.md) Cli thing #todo~~\n"
    )
    run("sync")
    assert a.issue("group/api", 1)["labels"] == ["status::done"]
    assert b.issue("ops/cli", 1)["state"] == "closed"
    t = (root / "TODO.md").read_text()
    assert t.startswith("# mine\n\n## today\n- [ ] send minutes ! [2026-12-09] #meeting\n")
    assert "- [x] [api#1](work/example/api/1-api-thing.md) Api thing #done\n" in t
    assert "  - [ ] ~~[cli#1](lab/tools/cli/1-cli-thing.md) Cli thing #todo~~\n" in t


def test_workspace_todo_is_ignored_and_reported(env, capsys):
    root, a, b = env
    a.add_issue("group/api", "Thing")
    run("pull", "-r", "a")
    old = root / "work" / "TODO.md"
    text = "- [ ] [api#1](example/api/1-thing.md) Thing #backlog !!!\n"
    old.write_text(text)
    run("sync", "-r", "a")
    assert "work/TODO.md is no longer used" in capsys.readouterr().out
    assert old.read_text() == text and a.issue("group/api", 1)["labels"] == []


def test_plain_local_tasks_untouched(env, capsys):
    root, a, b = env
    a.add_issue("group/api", "Thing")
    run("pull", "-r", "a")
    text = (
        "# mine\n\n## today\n- [ ] send minutes ! [2026-12-09] #meeting\n- [x] ~~dropped idea~~\n"
        "  - [/] nested thing\n\nfree text with a [link](https://example.com)\n"
    )
    (root / "TODO.md").write_text(text)
    run("board")
    run("sync", "-r", "a")
    assert (root / "TODO.md").read_text() == text


def test_list_edit_in_unselected_workspace_is_kept(env, capsys):
    root, a, b = env
    add_lab(root)
    b.add_issue("ops/cli", "Cli thing")
    run("pull")
    (root / "TODO.md").write_text("- [ ] [cli#1](lab/tools/cli/1-cli-thing.md) Cli thing #backlog !!\n")
    run("sync", "work")
    f = next((root / "lab" / "tools" / "cli").glob("1-*.md"))
    assert "priority: 2" in f.read_text() and "!!" in (root / "TODO.md").read_text()
    run("sync", "lab")
    assert b.issue("ops/cli", 1)["labels"] == ["priority::medium"]


def test_line_copied_from_board_gets_root_link_and_edits_apply(env, capsys):
    root, a, b = env
    a.add_issue("group/api", "Thing")
    run("pull", "-r", "a")
    (root / "TODO.md").write_text("# mine\n- [ ] [api#1](example/api/1-thing.md) Thing #backlog !!\n")
    run("sync", "-r", "a")
    assert (root / "TODO.md").read_text() == "# mine\n- [ ] [api#1](work/example/api/1-thing.md) Thing #backlog !!\n"
    assert a.issue("group/api", 1)["labels"] == ["priority::medium"]


def test_line_copied_from_index_gets_root_link(env, capsys):
    root, a, b = env
    a.add_issue("group/api", "Thing")
    run("pull", "-r", "a")
    (root / "TODO.md").write_text("- [ ] [api#1](api/1-thing.md) Thing #backlog\n")
    run("board")
    assert (root / "TODO.md").read_text() == "- [ ] [api#1](work/example/api/1-thing.md) Thing #backlog\n"


def test_ambiguous_copied_link_is_reported_not_guessed(env, capsys):
    root, a, b = env
    add_lab(root, projects="example", repos="  api: b:ops/api\n")
    a.add_issue("group/api", "Thing")
    b.add_issue("ops/api", "Thing")
    run("pull")
    text = "- [ ] [api#1](example/api/1-thing.md) Thing #backlog !!!\n"
    (root / "TODO.md").write_text(text)
    capsys.readouterr()
    run("sync")
    assert "matches several" in capsys.readouterr().out
    assert (root / "TODO.md").read_text() == text
    assert a.issue("group/api", 1)["labels"] == [] and b.issue("ops/api", 1)["labels"] == []


def test_missing_link_reported_and_plain_md_links_untouched(env, capsys):
    root, a, b = env
    a.add_issue("group/api", "Thing")
    run("pull", "-r", "a")
    (root / "notes.md").write_text("my notes\n")
    text = "- [ ] [x#9](nope/9-x.md) Gone\n- [ ] see [notes](notes.md)\n- [ ] [notes](notes.md) read these\n"
    (root / "TODO.md").write_text(text)
    capsys.readouterr()
    run("board")
    out = capsys.readouterr().out
    assert "nope/9-x.md: can't find" in out and "notes.md: can't find" in out
    assert out.count("can't find") == 2
    assert (root / "TODO.md").read_text() == text


def test_two_todo_copies_edited_differently_conflict(env, capsys):
    root, a, b = env
    a.add_issue("group/api", "Thing")
    run("pull", "-r", "a")
    line = "- [ ] [api#1](work/example/api/1-thing.md) Thing #backlog"
    text = f"## a\n{line} !!\n## b\n{line} !!!\n"
    (root / "TODO.md").write_text(text)
    capsys.readouterr()
    run("sync", "-r", "a")
    assert "edited differently" in capsys.readouterr().out
    assert a.issue("group/api", 1)["labels"] == [] and (root / "TODO.md").read_text() == text
    (root / "TODO.md").write_text(text.replace(" !!\n", " !!!\n"))
    run("sync", "-r", "a")
    assert a.issue("group/api", 1)["labels"] == ["priority::high"]


def test_same_edit_on_two_copies_applies_once(env, capsys):
    root, a, b = env
    a.add_issue("group/api", "Thing")
    run("pull", "-r", "a")
    line = "- [ ] [api#1](work/example/api/1-thing.md) Thing #backlog !!"
    (root / "TODO.md").write_text(f"## a\n{line}\n## b\n{line}\n")
    capsys.readouterr()
    run("sync", "-r", "a")
    assert "edited differently" not in capsys.readouterr().out
    assert a.issue("group/api", 1)["labels"] == ["priority::medium"]


def test_board_and_todo_copies_conflict_keeps_board_line(env, capsys):
    root, a, b = env
    a.add_issue("group/api", "Thing", labels=["status::todo"])
    run("pull", "-r", "a")
    board = root / "work" / "BOARD.md"
    lines = board.read_text().splitlines()
    one = next(l for l in lines if "[api#1]" in l)
    lines.remove(one)
    lines.insert(lines.index("## doing") + 1, one)
    board.write_text("\n".join(lines) + "\n")
    (root / "TODO.md").write_text("- [x] [api#1](work/example/api/1-thing.md) Thing #todo\n")
    capsys.readouterr()
    run("sync", "-r", "a")
    assert "edited differently" in capsys.readouterr().out
    assert a.issue("group/api", 1)["labels"] == ["status::todo"]
    after = board.read_text()
    assert after.index(one) > after.index("## doing") and after.count("[api#1]") == 1
    assert (root / "TODO.md").read_text() == "- [x] [api#1](work/example/api/1-thing.md) Thing #todo\n"


def test_held_new_issue_is_not_created_and_keeps_both_lines(env, capsys):
    root, a, b = env
    run("new", "work/example/api", "Newthing")
    line = "- [ ] [api#new](work/example/api/new-newthing.md) Newthing #backlog"
    text = f"{line} !!\n{line} !!!\n"
    (root / "TODO.md").write_text(text)
    capsys.readouterr()
    run("sync", "-r", "a")
    assert "edited differently" in capsys.readouterr().out
    assert a.project("group/api")["issues"] == {} and (root / "TODO.md").read_text() == text
    (root / "TODO.md").write_text(text.replace(" !!\n", " !!!\n"))
    run("sync", "-r", "a")
    assert set(a.issue("group/api", 1)["labels"]) == {"priority::high", "status::backlog"}
    assert "(work/example/api/1-newthing.md)" in (root / "TODO.md").read_text()


def test_two_held_copies_on_one_board_keep_their_own_text(env, capsys):
    root, a, b = env
    a.add_issue("group/api", "Thing")
    run("pull", "-r", "a")
    board = root / "work" / "BOARD.md"
    line = next(l for l in board.read_text().splitlines() if "[api#1]" in l)
    board.write_text(board.read_text().replace(line, f"{line} !!\n{line} !!!"))
    run("board")
    t = board.read_text()
    assert f"{line} !!\n" in t and f"{line} !!!\n" in t
    run("board")
    assert "priority: 0" in issue_file(root, "api", 1).read_text()


def test_held_board_line_under_other_heading_is_kept(env, capsys):
    root, a, b = env
    a.add_issue("group/api", "Thing")
    run("pull", "-r", "a")
    board = root / "work" / "BOARD.md"
    line = next(l for l in board.read_text().splitlines() if "[api#1]" in l)
    board.write_text(board.read_text().replace(line + "\n", "") + f"\n## later\n\n{line} !!\n")
    (root / "TODO.md").write_text(line.replace("](example/", "](work/example/") + " !!!\n")
    run("board")
    assert f"{line} !!\n" in board.read_text()
    run("board")
    assert "priority: 0" in issue_file(root, "api", 1).read_text()


def test_fake_and_client_labels(env, capsys):
    root, a, b = env
    a.add_label("groups", "group", "status::doing")
    a.add_issue("group/api", "Thing", labels=["mine"])
    gl = GitLab("a", Remote(url=a.url, token="secret"))
    got = {l["name"]: l["is_project_label"] for l in gl.labels("group/api")}
    assert got == {"status::doing": False, "mine": True}
    gl.create_group_label("group", "new")
    assert "new" in {l["name"] for l in gl.labels("group/api")}
    a.group_labels_forbidden = True
    with pytest.raises(ApiError):
        gl.create_group_label("group", "other")


def set_policy(root, value):
    cfg = root / "iss.yaml"
    cfg.write_text(cfg.read_text().replace("new_labels: project", f"new_labels: {value}", 1))


def test_unknown_label_refused_issue_kept_comment_kept(env, capsys):
    root, a, b = env
    set_policy(root, "refuse")
    a.add_issue("group/api", "Thing")
    a.add_issue("group/api", "Other")
    run("pull", "-r", "a")
    f = issue_file(root, "api", 1)
    fm_edit(f, tags=["typo"])
    f.write_text(f.read_text() + "Please look.\n")
    fm_edit(issue_file(root, "api", 2), title="Other edited")
    capsys.readouterr()
    run("sync", "-r", "a")
    out = capsys.readouterr().out
    assert "typo" in out and "doesn't exist" in out and "group/api" in out
    assert "--project-labels / --group-labels" in out
    assert a.issue("group/api", 1)["labels"] == [] and a.project("group/api")["notes"][1] == []
    t = f.read_text()
    assert "tags: [typo]" in t and t.rstrip().endswith("Please look.")
    assert a.issue("group/api", 2)["title"] == "Other edited"


def test_refused_new_issue_not_created(env, capsys):
    root, a, b = env
    set_policy(root, "refuse")
    run("new", "work/example/api", "X #typo")
    run("sync", "-r", "a")
    assert a.project("group/api")["issues"] == {}
    assert (root / "work" / "example" / "api" / "new-x.md").exists()


def test_existing_and_removed_labels_never_refused(env, capsys):
    root, a, b = env
    a.add_issue("group/api", "Thing", labels=["old", "keep"])
    set_policy(root, "refuse")
    run("pull", "-r", "a")
    f = issue_file(root, "api", 1)
    fm_edit(f, tags=["keep"], title="Thing 2")
    run("sync", "-r", "a")
    i = a.issue("group/api", 1)
    assert i["labels"] == ["keep"] and i["title"] == "Thing 2"


def test_project_labels_flag_lets_gitlab_create(env, capsys):
    root, a, b = env
    set_policy(root, "refuse")
    a.add_issue("group/api", "Thing")
    run("pull", "-r", "a")
    fm_edit(issue_file(root, "api", 1), tags=["typo"])
    run("sync", "-r", "a", "--project-labels")
    assert a.issue("group/api", 1)["labels"] == ["typo"] and a.known("group/api")["typo"] is True


def test_group_labels_creates_in_parent_group_and_dry_run_creates_nothing(env, capsys):
    root, a, b = env
    a.add_issue("group/api", "Thing")
    run("pull", "-r", "a")
    fm_edit(issue_file(root, "api", 1), tags=["typo"])
    run("sync", "-r", "a", "--group-labels", "-n")
    assert ("groups", "group") not in a.labels
    run("sync", "-r", "a", "--group-labels")
    assert "typo" in a.labels[("groups", "group")] and a.known("group/api")["typo"] is False
    assert a.issue("group/api", 1)["labels"] == ["typo"]


def test_group_label_forbidden_holds_issue(env, capsys):
    root, a, b = env
    a.group_labels_forbidden = True
    a.add_issue("group/api", "Thing")
    run("pull", "-r", "a")
    fm_edit(issue_file(root, "api", 1), tags=["typo"])
    capsys.readouterr()
    run("sync", "-r", "a", "--group-labels")
    assert "couldn't create group label" in capsys.readouterr().out
    assert a.issue("group/api", 1)["labels"] == []


def test_unreadable_labels_reported_and_not_checked(env, capsys):
    root, a, b = env
    set_policy(root, "refuse")
    a.labels_forbidden = True
    a.add_issue("group/api", "Thing")
    run("pull", "-r", "a")
    fm_edit(issue_file(root, "api", 1), tags=["typo"])
    capsys.readouterr()
    run("sync", "-r", "a")
    assert "can't read labels" in capsys.readouterr().out
    assert a.issue("group/api", 1)["labels"] == ["typo"]


def test_bad_new_labels_value_is_an_error(env, capsys):
    root, a, b = env
    set_policy(root, "sometimes")
    assert main(["sync"]) == 2


def test_priority_label_typed_as_tag_is_not_applied(env, capsys):
    root, a, b = env
    a.add_issue("group/api", "Thing")
    run("pull", "-r", "a")
    board = root / "work" / "BOARD.md"
    board.write_text(board.read_text().replace("Thing #backlog", "Thing #backlog #priority::high"))
    capsys.readouterr()
    run("board")
    assert "use !, !! or !!!" in capsys.readouterr().out
    t = issue_file(root, "api", 1).read_text()
    assert "priority: 0" in t and "tags: []" in t
    run("sync", "-r", "a")
    assert a.issue("group/api", 1)["labels"] == []


def test_column_label_typed_as_tag_is_not_applied(env, capsys):
    root, a, b = env
    a.add_issue("group/api", "Thing")
    run("pull", "-r", "a")
    board = root / "work" / "BOARD.md"
    board.write_text(board.read_text().replace("Thing #backlog", "Thing #backlog #status::doing"))
    capsys.readouterr()
    run("board")
    assert "use the mark or #" in capsys.readouterr().out
    assert "column: backlog" in issue_file(root, "api", 1).read_text()


def test_offline_warning_for_unknown_tag(env, capsys):
    root, a, b = env
    a.add_issue("group/api", "Thing")
    run("pull", "-r", "a")
    fm_edit(issue_file(root, "api", 1), tags=["typo"])
    capsys.readouterr()
    run("status")
    assert "#typo isn't a label in group/api yet" in capsys.readouterr().out


def test_labels_command_lists_and_creates(env, capsys):
    root, a, b = env
    a.add_label("groups", "group", "status::backlog")
    a.add_issue("group/api", "Thing", labels=["priority::high"])
    capsys.readouterr()
    run("labels", "-r", "a")
    out = capsys.readouterr().out
    missing = next(l for l in out.splitlines() if "missing:" in l)
    assert "status::todo" in missing and "priority::low" in missing and "status::backlog" not in missing
    assert "project-level only: priority::high" in out
    run("labels", "-r", "a", "--create-group")
    assert {"status::todo", "priority::low"} <= a.labels[("groups", "group")]


def test_pull_survives_label_list_error(env, capsys):
    root, a, b = env
    a.add_issue("group/api", "Thing")
    a.labels_broken = True
    run("pull", "-r", "a")
    assert issue_file(root, "api", 1).exists()


def test_underscore_tag_matches_existing_spaced_label(env, capsys):
    root, a, b = env
    set_policy(root, "refuse")
    a.add_label("groups", "group", "front end")
    a.add_issue("group/api", "Thing")
    run("pull", "-r", "a")
    board = root / "work" / "BOARD.md"
    board.write_text(board.read_text().replace("Thing #backlog", "Thing #backlog #front_end"))
    run("sync", "-r", "a")
    assert a.issue("group/api", 1)["labels"] == ["front end"]


def test_spaced_priority_label_typed_as_tag_is_not_applied(env, capsys):
    root, a, b = env
    cfg = root / "work" / "workspace.yaml"
    cfg.write_text(cfg.read_text() + 'priority: {1: "prio low", 2: "prio mid", 3: "prio high"}\n')
    a.add_issue("group/api", "Thing")
    run("pull", "-r", "a")
    board = root / "work" / "BOARD.md"
    board.write_text(board.read_text().replace("Thing #backlog", "Thing #backlog #prio_high"))
    capsys.readouterr()
    run("board")
    assert "use !, !! or !!!" in capsys.readouterr().out


def test_label_cache_fresh_after_project_labels(env, capsys):
    root, a, b = env
    set_policy(root, "refuse")
    a.add_issue("group/api", "Thing")
    run("pull", "-r", "a")
    fm_edit(issue_file(root, "api", 1), tags=["brandnew"])
    run("sync", "-r", "a", "--project-labels")
    capsys.readouterr()
    run("status")
    assert "isn't a label" not in capsys.readouterr().out


def test_label_read_forbidden_reported_once_per_remote(env, capsys):
    root, a, b = env
    add_lab(root, repos="  cli: a:group/cli\n")
    a.labels_forbidden = True
    a.add_issue("group/api", "Thing")
    a.add_issue("group/cli", "Other")
    capsys.readouterr()
    run("pull", "-r", "a")
    out = capsys.readouterr().out
    assert out.count("can't read labels") == 1 and "Label: Read" in out


def test_label_read_404_names_the_real_cause(env, capsys):
    root, a, b = env
    a.labels_missing = True
    a.add_issue("group/api", "Thing")
    capsys.readouterr()
    run("pull", "-r", "a")
    out = capsys.readouterr().out
    assert "can't see it" in out and "Label: Read" not in out


def test_new_with_priority_label_tag_reports_it(env, capsys):
    root, a, b = env
    capsys.readouterr()
    run("new", "work/example/api", "X #priority::high")
    out = capsys.readouterr().out
    assert "use !, !! or !!!" in out and "edited on the list" not in out
    t = (root / "work" / "example" / "api" / "new-x.md").read_text()
    assert "tags: []" in t and "priority: 0" in t


def test_status_warns_only_for_selected_workspaces(env, capsys):
    root, a, b = env
    add_lab(root)
    b.add_issue("ops/cli", "Lab thing")
    run("pull", "-r", "b")
    f = next((root / "lab" / "tools" / "cli").glob("1-*.md"))
    fm_edit(f, tags=["typo"])
    capsys.readouterr()
    run("status", "work")
    assert "#typo" not in capsys.readouterr().out
    run("status", "lab")
    assert "#typo isn't a label" in capsys.readouterr().out


def test_refused_then_label_created_next_sync_pushes(env, capsys):
    root, a, b = env
    set_policy(root, "refuse")
    a.add_issue("group/api", "Thing")
    run("pull", "-r", "a")
    fm_edit(issue_file(root, "api", 1), tags=["typo"], due="2026-12-31")
    run("sync", "-r", "a")
    assert a.issue("group/api", 1)["labels"] == []
    a.add_label("groups", "group", "typo")
    run("sync", "-r", "a")
    i = a.issue("group/api", 1)
    assert i["labels"] == ["typo"] and i["due_date"] == "2026-12-31"


# ----------------------------------------------------------------- phase 3: inbox


def set_remote(root, name, extra):
    """Add YAML flow-map entries to a remote, e.g. set_remote(root, "a", 'username: me')."""
    cfg = root / "iss.yaml"
    lines = cfg.read_text().splitlines()
    for i, l in enumerate(lines):
        if l.startswith(f"  {name}: {{"):
            lines[i] = l[:-1] + f", {extra}}}"
    cfg.write_text("\n".join(lines) + "\n")


def test_inbox_config_validation(env, capsys):
    root, a, b = env
    orig = (root / "iss.yaml").read_text()
    for extra in (
        "inbox: {assigned: server}",
        "inbox: {assigned: server}, inbox_workspace: nope",
        "inbox: {assigned: all}, inbox_workspace: work",
        "watch_groups: [group]",
    ):
        (root / "iss.yaml").write_text(orig)
        set_remote(root, "a", extra)
        assert main(["status"]) == 2, extra
    (root / "iss.yaml").write_text(orig)
    set_remote(
        root,
        "a",
        "inbox: {assigned: server, mentions: server}, inbox_workspace: work, watch_groups: [group], username: me",
    )
    run("status")


def test_watch_flags_parsed(env, capsys):
    root, a, b = env
    (root / "work" / "example" / "project.yaml").write_text(
        "repos:\n  api: {remote: a, path: group/api, watch: true}\n  infra: b:ops/infra\n"
    )
    add_lab(root)
    (root / "lab" / "tools" / "project.yaml").write_text("watch: true\nrepos:\n  cli: b:ops/cli\n")
    r = Root(root)
    got = {repo.name: repo.watch for ws in r.workspaces.values() for repo in ws.repos}
    assert got == {"api": True, "infra": False, "vpn": False, "cli": True}


def test_client_inbox_queries(env, capsys):
    root, a, b = env
    a.add_issue("group/api", "Mine")
    a.add_issue("group/sub/deep", "Deep")
    a.add_issue("other/x", "Elsewhere")
    a.assign("group/api", 1, "me")
    a.add_todo("other/x", 1, "mentioned")
    a.add_todo("other/x", 1, "assigned")
    gl = GitLab("a", Remote(url=a.url, token="secret"))
    assert [issue_ref(i) for i in gl.assigned_issues()] == [("group/api", 1)]
    assert sorted(issue_ref(i) for i in gl.group_issues("group")) == [("group/api", 1), ("group/sub/deep", 1)]
    assert [(t["target"]["references"]["full"], t["action_name"]) for t in gl.todos()] == [("other/x#1", "mentioned")]
    a.todos_forbidden = True
    with pytest.raises(ApiError):
        gl.todos()


def test_check_says_username_missing(env, capsys):
    root, a, b = env
    set_remote(root, "b", "username: me")
    capsys.readouterr()
    main(["check"])
    out = capsys.readouterr().out
    assert "a: no username: set, so assigned/mention triggers are off" in out
    assert "b: no username" not in out


def inbox(root, *events, dry=False):
    """Apply hand-made inbox events the way a sync does at its end; returns the report text."""
    r = Root(root)
    rep = Report()
    apply_inbox(r, [InboxEvent(*e) for e in events], rep, dry)
    if not dry:
        refresh_lists(r)
        r.save_state()
    return "\n".join(m for _, m in rep.lines)


def todo_lines(root):
    return (root / "TODO.md").read_text().splitlines()


def test_inbox_line_added_under_new_heading(env, capsys):
    root, a, b = env
    a.add_issue("group/api", "Thing", labels=["x"])
    run("pull", "-r", "a")
    (root / "TODO.md").write_text("# mine\n\nintro\n\n## today\n- [ ] call vendor\n")
    out = inbox(root, ("a", "group/api", 1, "assigned to you", False))
    assert "+ api#1" in out and "assigned to you" in out
    t = todo_lines(root)
    i = t.index("## inbox")
    assert t.index("intro") < i < t.index("## today")
    assert t[i + 1] == "- [ ] [api#1](work/example/api/1-thing.md) Thing #backlog #x"


def test_inbox_appends_to_existing_section_end(env, capsys):
    root, a, b = env
    a.add_issue("group/api", "One")
    a.add_issue("group/api", "Two")
    run("pull", "-r", "a")
    (root / "TODO.md").write_text("# mine\n\n## inbox\n- [ ] old thing\n\n## later\n- [ ] x\n")
    inbox(root, ("a", "group/api", 1, "new issue", False), ("a", "group/api", 2, "new issue", False))
    t = todo_lines(root)
    assert t[2:6] == [
        "## inbox",
        "- [ ] old thing",
        "- [ ] [api#1](work/example/api/1-one.md) One #backlog",
        "- [ ] [api#2](work/example/api/2-two.md) Two #backlog",
    ]
    assert t[6] == ""


def test_issue_in_todo_gets_bubble_not_second_line(env, capsys):
    root, a, b = env
    a.add_issue("group/api", "Thing")
    run("pull", "-r", "a")
    (root / "TODO.md").write_text(
        "# mine\n\n## a\n- [ ] [api#1](work/example/api/1-thing.md) Thing #backlog\n"
        "## b\n- [ ] [api#1](work/example/api/1-thing.md) Thing #backlog\n"
    )
    out = inbox(root, ("a", "group/api", 1, "new comment", False), ("a", "group/api", 1, "mentioned you", False))
    assert "💬 api#1" in out and "new comment, mentioned you" in out
    t = todo_lines(root)
    assert [l for l in t if "api#1" in l] == ["- [ ] [api#1](work/example/api/1-thing.md) Thing #backlog 💬"] * 2
    assert "## inbox" not in t
    run("board")  # nothing pushed or rewritten from the 💬
    assert "Thing 💬" not in issue_file(root, "api", 1).read_text()


def test_bubble_cleared_by_user_stays_cleared(env, capsys):
    root, a, b = env
    a.add_issue("group/api", "Thing")
    run("pull", "-r", "a")
    (root / "TODO.md").write_text("- [ ] [api#1](work/example/api/1-thing.md) Thing #backlog\n")
    inbox(root, ("a", "group/api", 1, "new comment", False))
    todo = root / "TODO.md"
    todo.write_text(todo.read_text().replace(" 💬", ""))
    run("board")
    run("sync", "-r", "a")
    assert "💬" not in todo.read_text()


def test_struck_line_with_bubble_still_closed_and_title_clean(env, capsys):
    root, a, b = env
    a.add_issue("group/api", "Thing")
    run("pull", "-r", "a")
    (root / "TODO.md").write_text("- [ ] [api#1](work/example/api/1-thing.md) Thing #backlog\n")
    inbox(root, ("a", "group/api", 1, "new comment", False))
    todo = root / "TODO.md"
    todo.write_text(
        todo.read_text().replace(
            "- [ ] [api#1](work/example/api/1-thing.md) Thing #backlog",
            "- [ ] ~~[api#1](work/example/api/1-thing.md) Thing #backlog~~",
        )
    )
    run("sync", "-r", "a")
    i = a.issue("group/api", 1)
    assert i["state"] == "closed" and i["title"] == "Thing"
    assert todo.read_text().rstrip().endswith("~~ 💬")


def test_first_run_goes_to_new_import(env, capsys):
    root, a, b = env
    a.add_issue("group/api", "One")
    a.add_issue("group/api", "Two")
    run("pull", "-r", "a")
    (root / "TODO.md").write_text("# mine\n\n## inbox\n")
    inbox(root, ("a", "group/api", 1, "new issue", True))
    inbox(root, ("a", "group/api", 2, "new issue", False))
    t = todo_lines(root)
    assert t.index("## New import") < t.index("## inbox")
    assert "One" in t[t.index("## New import") + 1] and "Two" in t[t.index("## inbox") + 1]


def watch_api(root):
    (root / "work" / "example" / "project.yaml").write_text(
        "repos:\n  api: {remote: a, path: group/api, watch: true}\n  infra: b:ops/infra\n"
    )


def section(root, heading):
    t = todo_lines(root)
    if heading not in t:
        return []
    out = []
    for l in t[t.index(heading) + 1 :]:
        if l.startswith("## "):
            break
        if l.strip():
            out.append(l)
    return out


def test_watched_repo_first_run_floods_then_new_issue_to_inbox(env, capsys):
    root, a, b = env
    watch_api(root)
    a.add_issue("group/api", "Old one")
    a.add_issue("group/api", "Old closed", state="closed")
    capsys.readouterr()
    run("sync", "-r", "a")
    assert "+ api#1 (new issue)" in capsys.readouterr().out
    assert [l.split(")")[0] for l in section(root, "## New import")] == ["- [ ] [api#1](work/example/api/1-old-one.md"]
    a.add_issue("group/api", "Fresh")
    run("sync", "-r", "a")
    assert "Fresh" in " ".join(section(root, "## inbox")) and len(section(root, "## New import")) == 1
    before = (root / "TODO.md").read_text()
    run("sync", "-r", "a")
    assert (root / "TODO.md").read_text() == before


def test_assigned_to_me_goes_to_inbox_once(env, capsys):
    root, a, b = env
    set_remote(root, "a", "username: me")
    a.add_issue("group/api", "Thing")
    run("sync", "-r", "a")
    assert "## inbox" not in todo_lines(root) and "## New import" not in todo_lines(root)
    a.assign("group/api", 1, "me")
    run("sync", "-r", "a")
    assert len(section(root, "## inbox")) == 1
    todo = root / "TODO.md"
    todo.write_text(todo.read_text().replace(section(root, "## inbox")[0] + "\n", ""))  # user deletes it
    run("sync", "-r", "a")
    run("sync", "-r", "a")
    assert section(root, "## inbox") == []


def test_comment_on_listed_issue_flags_bubble_once(env, capsys):
    root, a, b = env
    set_remote(root, "a", "username: me")
    a.add_issue("group/api", "Thing")
    run("sync", "-r", "a")
    (root / "TODO.md").write_text("- [ ] [api#1](work/example/api/1-thing.md) Thing #backlog\n")
    a.comment("group/api", 1, "looks fine")
    capsys.readouterr()
    run("sync", "-r", "a")
    assert "💬 api#1 (new comment)" in capsys.readouterr().out
    todo = root / "TODO.md"
    assert todo.read_text().rstrip().endswith("💬")
    todo.write_text(todo.read_text().replace(" 💬", ""))
    run("sync", "-r", "a")
    assert "💬" not in todo.read_text()


def test_own_comment_never_flags(env, capsys):
    root, a, b = env
    set_remote(root, "a", "username: me")
    a.add_issue("group/api", "Thing")
    run("sync", "-r", "a")
    (root / "TODO.md").write_text("- [ ] [api#1](work/example/api/1-thing.md) Thing #backlog\n")
    a.comment("group/api", 1, "note to self", author="me")  # in the web UI
    f = issue_file(root, "api", 1)
    run("sync", "-r", "a")
    f.write_text(f.read_text() + "via iss\n")  # through iss
    run("sync", "-r", "a")
    run("sync", "-r", "a")
    assert "💬" not in (root / "TODO.md").read_text()


def test_mention_in_comment_adds_unlisted_issue(env, capsys):
    root, a, b = env
    set_remote(root, "a", "username: me")
    a.add_issue("group/api", "Thing")
    a.add_issue("group/api", "Other")
    run("sync", "-r", "a")
    a.comment("group/api", 1, "@me can you look?")
    a.comment("group/api", 2, "cc @meow")  # someone else
    a.edit("group/api", 2, description="ping @me.")
    capsys.readouterr()
    run("sync", "-r", "a")
    out = capsys.readouterr().out
    assert "+ api#1 (mentioned you)" in out and "+ api#2 (mentioned you)" in out
    assert len(section(root, "## inbox")) == 2


def test_no_username_no_assigned_trigger(env, capsys):
    root, a, b = env
    a.add_issue("group/api", "Thing")
    run("sync", "-r", "a")
    a.assign("group/api", 1, "me")
    a.comment("group/api", 1, "@me hi")
    run("sync", "-r", "a")
    assert "## inbox" not in todo_lines(root)


def test_dry_run_writes_no_inbox_and_keeps_first_run(env, capsys):
    root, a, b = env
    watch_api(root)
    a.add_issue("group/api", "Thing")
    run("pull", "-r", "a")  # downloads; first run happens here
    assert len(section(root, "## New import")) == 1
    a.add_issue("group/api", "Second")
    before = (root / "TODO.md").read_text()
    capsys.readouterr()
    run("sync", "-r", "a", "-n")
    assert (root / "TODO.md").read_text() == before
    run("sync", "-r", "a")
    assert "Second" in " ".join(section(root, "## inbox"))


def test_dry_run_leaves_state_file_unchanged(env, capsys):
    root, a, b = env
    a.add_issue("group/api", "Thing")
    run("pull", "-r", "a")
    state = root / ".sync" / "state.json"
    before = state.read_bytes()
    watch_api(root)
    set_remote(root, "a", "username: me")
    a.add_issue("group/api", "Second")
    run("sync", "-r", "a", "-n")
    assert state.read_bytes() == before


def test_dry_run_first_run_not_marked(env, capsys):
    root, a, b = env
    a.add_issue("group/api", "Thing")
    run("pull", "-r", "a")
    watch_api(root)  # watching switched on later: first run for this repo
    run("sync", "-r", "a", "-n")
    assert "## New import" not in todo_lines(root)
    run("sync", "-r", "a")
    assert len(section(root, "## New import")) == 1


def catchall(root, path):
    return root / "work" / "_assigned" / "a" / path


def test_assigned_server_downloads_unmirrored_to_catchall(env, capsys):
    root, a, b = env
    set_remote(root, "a", "username: me, inbox: {assigned: server}, inbox_workspace: work")
    a.add_issue("other/x", "Elsewhere", labels=["bug"])
    a.assign("other/x", 1, "me")
    capsys.readouterr()
    run("sync", "-r", "a")
    out = capsys.readouterr().out
    f = next(catchall(root, "other/x").glob("1-*.md"))
    assert "Elsewhere" in f.read_text() and "+ x#1 (assigned to you)" in out
    assert section(root, "## New import") == [
        "- [ ] [x#1](work/_assigned/a/other/x/1-elsewhere.md) Elsewhere #backlog #bug"
    ]
    assert "Elsewhere" in (root / "work" / "BOARD.md").read_text()
    a.add_issue("other/x", "Second")
    a.assign("other/x", 2, "me")
    run("sync", "-r", "a")
    assert "Second" in " ".join(section(root, "## inbox"))
    before = (root / "TODO.md").read_text()
    run("sync", "-r", "a")
    assert (root / "TODO.md").read_text() == before


def test_catchall_only_hits_synced_not_whole_project(env, capsys):
    root, a, b = env
    set_remote(root, "a", "username: me, inbox: {assigned: server}, inbox_workspace: work")
    a.add_issue("other/x", "Not mine")
    a.add_issue("other/x", "Mine")
    a.assign("other/x", 2, "me")
    run("sync", "-r", "a")
    assert [p.name for p in catchall(root, "other/x").glob("*.md")] == ["2-mine.md"]


def test_catchall_kept_while_in_todo_then_dropped(env, capsys):
    root, a, b = env
    set_remote(root, "a", "username: me, inbox: {assigned: server}, inbox_workspace: work")
    a.add_issue("other/x", "Mine")
    a.assign("other/x", 1, "me")
    run("sync", "-r", "a")
    a.assign("other/x", 1)  # unassigned, but still in TODO.md
    a.edit("other/x", 1, title="Renamed while listed")
    run("sync", "-r", "a")
    f = next(catchall(root, "other/x").glob("1-*.md"))
    assert "Renamed while listed" in f.read_text()
    todo = root / "TODO.md"
    todo.write_text("\n".join(l for l in todo.read_text().splitlines() if "x#1" not in l) + "\n")
    a.edit("other/x", 1, title="Nobody looks")
    run("sync", "-r", "a")
    assert "Nobody looks" not in f.read_text()


def test_watch_group_new_issue_to_inbox(env, capsys):
    root, a, b = env
    set_remote(root, "a", "username: me, watch_groups: [team], inbox_workspace: work")
    a.add_issue("team/one", "Existing")
    run("sync", "-r", "a")
    assert len(section(root, "## New import")) == 1
    a.add_issue("team/sub/two", "Brand new")
    capsys.readouterr()
    run("sync", "-r", "a")
    assert "+ two#1 (new issue)" in capsys.readouterr().out
    assert next(catchall(root, "team/sub/two").glob("1-*.md"))


def test_todos_mention_and_forbidden_fallback(env, capsys):
    root, a, b = env
    set_remote(root, "a", "username: me, inbox: {mentions: server}, inbox_workspace: work")
    a.add_issue("other/x", "Talks about me")
    run("sync", "-r", "a")  # first run, nothing pending
    a.add_todo("other/x", 1, "mentioned")
    capsys.readouterr()
    run("sync", "-r", "a")
    assert "+ x#1 (mentioned you)" in capsys.readouterr().out
    run("sync", "-r", "a")
    assert len(section(root, "## inbox")) == 1
    a.todos_forbidden = True
    capsys.readouterr()
    run("sync", "-r", "a")
    out = capsys.readouterr().out
    assert out.count("Todo: Read") == 1 and "mirrored" in out


def test_assigned_server_forbidden_reported_once_falls_back(env, capsys):
    root, a, b = env
    set_remote(root, "a", "username: me, inbox: {assigned: server}, inbox_workspace: work")
    a.assigned_forbidden = True
    a.add_issue("group/api", "Mirrored and mine")
    a.assign("group/api", 1, "me")
    capsys.readouterr()
    run("sync", "-r", "a")
    out = capsys.readouterr().out
    assert out.count("Work Item: Read") == 1
    assert "+ api#1 (assigned to you)" in out


def test_labels_command_skips_catchall(env, capsys):
    root, a, b = env
    set_remote(root, "a", "username: me, inbox: {assigned: server}, inbox_workspace: work")
    a.add_issue("other/x", "Mine")
    a.assign("other/x", 1, "me")
    run("sync", "-r", "a")
    capsys.readouterr()
    run("labels", "-r", "a")
    assert "_assigned" not in capsys.readouterr().out


def test_first_run_never_flags_listed_issues(env, capsys):
    root, a, b = env
    a.add_issue("group/api", "Thing")
    run("pull", "-r", "a")
    (root / "TODO.md").write_text("- [ ] [api#1](work/example/api/1-thing.md) Thing #backlog\n")
    watch_api(root)
    run("sync", "-r", "a")
    assert "💬" not in (root / "TODO.md").read_text()


def test_title_containing_bubble_is_not_changed(env, capsys):
    root, a, b = env
    a.add_issue("group/api", "Add 💬 reactions")
    run("sync", "-r", "a")
    run("sync", "-r", "a")
    assert a.issue("group/api", 1)["title"] == "Add 💬 reactions"


def test_catchall_repo_that_becomes_mirrored_leaves_one_copy(env, capsys):
    root, a, b = env
    set_remote(root, "a", "username: me, inbox: {assigned: server}, inbox_workspace: work")
    a.add_issue("other/x", "Elsewhere")
    a.assign("other/x", 1, "me")
    run("sync", "-r", "a")
    (root / "work" / "example" / "project.yaml").write_text(
        "repos:\n  api: a:group/api\n  infra: b:ops/infra\n  x: a:other/x\n"
    )
    run("sync", "-r", "a")
    files = sorted(str(p.relative_to(root)) for p in root.rglob("1-elsewhere.md"))
    assert len(files) == 1
    lines = [l for l in todo_lines(root) if "#1](" in l and "elsewhere" in l]
    assert lines == ["- [ ] [x#1](work/example/x/1-elsewhere.md) Elsewhere #backlog"]


def test_failed_sync_does_not_reflag_cleared_bubble(env, capsys, monkeypatch):
    root, a, b = env
    set_remote(root, "a", "username: me")
    a.add_issue("group/api", "Thing")
    run("sync", "-r", "a")
    todo = root / "TODO.md"
    todo.write_text("- [ ] [api#1](work/example/api/1-thing.md) Thing #backlog\n")
    run("sync", "-r", "a")

    def boom(self, *a_, **k):
        raise ApiError("-> 403 forbidden", 403)

    monkeypatch.setattr(GitLab, "update", boom)
    a.comment("group/api", 1, "hi")
    todo.write_text(todo.read_text().replace("Thing #backlog", "Thing changed #backlog"))
    run("sync", "-r", "a")
    assert "💬" in todo.read_text()
    todo.write_text(todo.read_text().replace(" 💬", ""))
    run("sync", "-r", "a")
    assert "💬" not in todo.read_text()


def test_first_run_failing_partway_does_not_reimport(env, capsys, monkeypatch):
    root, a, b = env
    watch_api(root)
    a.add_issue("group/api", "One")
    a.add_issue("group/api", "Two")
    orig = GitLab.notes
    calls = {"n": 0}

    def flaky(self, proj, iid):
        if iid == 2 and calls["n"] == 0:
            calls["n"] += 1
            raise ApiError("-> 500", 500)
        return orig(self, proj, iid)

    monkeypatch.setattr(GitLab, "notes", flaky)
    run("sync", "-r", "a")
    todo = root / "TODO.md"
    todo.write_text("\n".join(l for l in todo_lines(root) if "api#1" not in l) + "\n")  # user triages #1 away
    run("sync", "-r", "a")
    assert not any("api#1" in l for l in todo_lines(root))


def test_group_event_kept_until_its_repo_is_synced(env, capsys):
    root, a, b = env
    (root / "inb").mkdir()
    shutil.copy(root / "work" / "workspace.yaml", root / "inb" / "workspace.yaml")
    set_remote(root, "a", "username: me, watch_groups: [group], inbox_workspace: inb")
    a.add_issue("group/api", "Old")
    run("sync", "-r", "a")
    a.add_issue("group/api", "Brand new")
    run("sync", "inb", "-r", "a")
    run("sync", "-r", "a")
    t = (root / "TODO.md").read_text()
    assert "Brand new" in t


# --------------------------------------------------------------------------- notes repo


def git_out(d, *args):
    return subprocess.run(["git", "-C", str(d), *args], capture_output=True, text=True, check=True).stdout


def test_commits_into_parent_repo_only_own_paths(env, tmp_path):
    root, a, b = env
    shutil.rmtree(root / ".git")
    subprocess.run(["git", "init", "-q", str(tmp_path)], check=True)
    (tmp_path / "note.md").write_text("mine\n")
    git_out(tmp_path, "add", "note.md")
    a.add_issue("group/api", "Fix login")
    run("pull")
    log = git_out(tmp_path, "log", "--name-only", "--format=%s")
    assert "iss: pull" in log and "issues/work/example/api/1-fix-login.md" in log
    assert "note.md" not in log
    assert git_out(tmp_path, "diff", "--cached", "--name-only").strip() == "note.md"


def test_init_inside_repo_does_not_nest(tmp_path, capsys):
    subprocess.run(["git", "init", "-q", str(tmp_path)], check=True)
    run("init", str(tmp_path / "issues"))
    assert not (tmp_path / "issues" / ".git").exists()
    assert "inside the git repo at" in capsys.readouterr().out


def test_all_closed_fetches_old_closed_but_board_hides_them(env):
    root, a, b = env
    a.add_issue("group/api", "Ancient", state="closed")
    a.issue("group/api", 1)["updated_at"] = "2024-01-01T00:00:00.000Z"
    run("pull")
    assert not list((root / "work" / "example" / "api").glob("1-*.md"))
    run("pull", "--all-closed")
    assert issue_file(root, "api", 1).exists()
    assert "Ancient" not in (root / "work" / "BOARD.md").read_text()


# --------------------------------------------------------------------------- groups


def use_groups(root, text):
    (root / "work" / "example" / "project.yaml").write_text(text)


def test_group_mirrors_subgroups_skips_archived(env, capsys):
    root, a, b = env
    use_groups(root, "groups:\n  - a:grp\n")
    a.add_issue("grp/api", "Top")
    a.add_issue("grp/sub/web", "Nested")
    a.add_issue("grp/old", "Gone")
    a.archive("grp/old")
    a.add_issue("other/x", "Not in group")
    run("pull")
    out = capsys.readouterr().out
    assert "+ sub/web (new in group a:grp)" in out
    proj = root / "work" / "example"
    assert list((proj / "api").glob("1-*.md")) and list((proj / "sub" / "web").glob("1-*.md"))
    assert not (proj / "old").exists() and not (proj / "x").exists()
    assert "[sub/web#1](example/sub/web/1-nested.md) Nested" in (root / "work" / "BOARD.md").read_text()
    run("new", "work/example/sub/web", "Offline new")  # nested name, found offline from state.json
    assert (proj / "sub" / "web" / "new-offline-new.md").exists()


def test_group_explicit_repo_wins_and_name_clash_is_reported(env, capsys):
    root, a, b = env
    use_groups(root, "repos:\n  api: a:grp/api\ngroups:\n  - a:grp\n")
    a.add_issue("grp/api", "One")
    run("pull")
    assert "new in group" not in capsys.readouterr().out  # grp/api is the explicit repo, not a group one
    use_groups(root, "repos:\n  api: a:grp/api\ngroups:\n  - a:grp\n  - a:other\n")
    a.add_issue("other/api", "Two")
    b.add_issue("ops/infra", "Elsewhere")
    use_groups(root, "repos:\n  api: a:grp/api\n  infra: b:ops/infra\ngroups:\n  - a:grp\n  - a:other\n")
    run("pull")
    out = capsys.readouterr().out
    assert (
        "other/api skipped: grp/api already uses the folder example/api; "
        "list one of them under repos: with another name"
    ) in out
    assert "Two" not in issue_file(root, "api", 1).read_text()  # the folder still holds grp/api
    assert issue_file(root, "infra", 1).exists()  # the rest of the pull went ahead
    run("status")
    assert "other/api skipped" in capsys.readouterr().out


def test_group_not_listed_yet_and_dry_run_stores_nothing(env, capsys):
    root, a, b = env
    use_groups(root, "groups:\n  - a:grp\n")
    a.add_issue("grp/api", "Top")
    run("status")
    assert "group a:grp not listed yet; run iss pull" in capsys.readouterr().out
    run("pull", "-n")
    assert "would download “Top”" in capsys.readouterr().out
    state = root / ".sync" / "state.json"
    assert not state.exists() or not json.loads(state.read_text()).get("groups")


def test_folder_dropped_from_config_is_reported_not_deleted(env, capsys):
    root, a, b = env
    a.add_issue("group/api", "Keep me")
    run("pull")
    (root / "work" / "example" / "project.yaml").write_text("repos:\n  infra: b:ops/infra\n")
    capsys.readouterr()
    run("status")
    assert "example/api/: not mapped to any repo; not synced (move or delete it)" in capsys.readouterr().out
    assert issue_file(root, "api", 1).exists()
    run("pull")
    assert "example/api/: not mapped to any repo" in capsys.readouterr().out


def test_project_archived_after_mirroring_left_group_and_unmapped(env, capsys):
    root, a, b = env
    use_groups(root, "groups:\n  - a:grp\n")
    a.add_issue("grp/sub/web", "Nested")
    run("pull")
    a.archive("grp/sub/web")
    capsys.readouterr()
    run("pull")
    out = capsys.readouterr().out
    assert "- sub/web left group a:grp (archived or moved); folder kept" in out
    assert "example/sub/web/: not mapped to any repo" in out
    assert list((root / "work" / "example" / "sub" / "web").glob("1-*.md"))


def test_gitignore_block_written_updated_and_removed(env):
    root, a, b = env
    gi = root / ".gitignore"
    gi.write_text("my-own\n")
    cfg = (root / "iss.yaml").read_text()
    (root / "iss.yaml").write_text(cfg + "ignore_synced: true\n")
    run("board")
    text = gi.read_text()
    assert text.startswith("my-own\n# >>> iss: generated, edits here are overwritten\n")
    assert "/work/example/api/\n" in text and "/work/example/INDEX.md\n" in text and "/work/second/vpn/\n" in text
    assert "/.sync/base/\n" in text and "/.schema/\n" in text
    assert "TODO.md" not in text and "BOARD.md" not in text and "state.json" not in text
    use_groups(root, "repos:\n  infra: b:ops/infra\n")
    run("board")
    assert "/work/example/api/" not in gi.read_text() and "/work/example/infra/\n" in gi.read_text()
    (root / "iss.yaml").write_text(cfg)
    run("board")
    assert gi.read_text() == "my-own\n"


def test_gitignore_not_written_on_dry_run(env):
    root, a, b = env
    (root / "iss.yaml").write_text((root / "iss.yaml").read_text() + "ignore_synced: true\n")
    run("pull", "-n")
    assert not (root / ".gitignore").exists()
    run("pull")
    assert "# <<< iss\n" in (root / ".gitignore").read_text()


def test_fresh_checkout_rebuilt_by_pull(env, capsys):
    root, a, b = env
    a.add_issue("group/api", "Open one")
    run("pull")
    shutil.rmtree(root / "work" / "example" / "api")
    shutil.rmtree(root / ".sync" / "base")
    capsys.readouterr()
    run("pull")
    assert issue_file(root, "api", 1).exists()
    assert "↓ new “Open one”" in capsys.readouterr().out


# --------------------------------------------------------------------------- final review fixes


def test_group_takes_over_catchall_then_archived_no_crash(env, capsys):
    root, a, b = env
    set_remote(root, "a", "username: me, inbox: {assigned: server}, inbox_workspace: work")
    a.add_issue("other/x", "Elsewhere")
    a.assign("other/x", 1, "me")
    run("sync", "-r", "a")
    use_groups(root, "repos:\n  api: a:group/api\ngroups:\n  - a:other\n")
    run("sync", "-r", "a")
    files = sorted(str(p.relative_to(root)) for p in root.rglob("1-elsewhere.md"))
    assert files == ["work/example/x/1-elsewhere.md"]
    assert any("(work/example/x/1-elsewhere.md)" in l for l in todo_lines(root))
    run("sync", "-r", "a")  # still assigned, still in the group: stays put
    assert sorted(str(p.relative_to(root)) for p in root.rglob("1-elsewhere.md")) == files
    a.archive("other/x")
    a.assign("other/x", 1)
    run("sync", "-r", "a")
    run("sync", "-r", "a")


def parent_repo(env, tmp_path):
    root, a, b = env
    shutil.rmtree(root / ".git")
    subprocess.run(["git", "init", "-q", str(tmp_path)], check=True)
    return root


def test_parent_repo_ignoring_the_folder_still_syncs(env, tmp_path, capsys):
    root = parent_repo(env, tmp_path)
    (tmp_path / ".gitignore").write_text("issues/\n")
    env[1].add_issue("group/api", "Fix login")
    run("pull")
    assert issue_file(root, "api", 1).exists()
    assert "git commit skipped: the issues folder is ignored by the enclosing repo" in capsys.readouterr().out


def test_failing_commit_is_reported_not_a_crash(env, tmp_path, capsys):
    # a merge in progress in the enclosing repo refuses partial commits (like a failing hook would)
    root = parent_repo(env, tmp_path)
    (tmp_path / "note.md").write_text("x\n")
    git_out(tmp_path, "add", "note.md")
    git_out(tmp_path, "-c", "user.name=t", "-c", "user.email=t@t", "commit", "-q", "-m", "first")
    (tmp_path / ".git" / "MERGE_HEAD").write_text(git_out(tmp_path, "rev-parse", "HEAD"))
    env[1].add_issue("group/api", "Fix login")
    run("pull")
    assert issue_file(root, "api", 1).exists()
    out = capsys.readouterr().out
    assert "git commit skipped:" in out and "merge" in out


def test_ignore_synced_keeps_unmapped_folder_out_of_git(env):
    root, a, b = env
    (root / "iss.yaml").write_text((root / "iss.yaml").read_text() + "ignore_synced: true\n")
    use_groups(root, "groups:\n  - a:grp\n")
    a.add_issue("grp/api", "Top")
    run("pull")
    a.archive("grp/api")
    run("pull")
    assert "/work/example/api/\n" in (root / ".gitignore").read_text()
    assert "work/example/api/" not in git_out(root, "ls-files")


def test_gitignore_untouched_when_option_off(env):
    root, a, b = env
    gi = root / ".gitignore"
    gi.write_bytes(b"a\r\nb")
    run("board")
    assert gi.read_bytes() == b"a\r\nb"


# --------------------------------------------------------------------------- deferred minors


def test_gitignore_lost_end_marker_keeps_user_lines(env):
    root, a, b = env
    (root / "iss.yaml").write_text((root / "iss.yaml").read_text() + "ignore_synced: true\n")
    gi = root / ".gitignore"
    gi.write_text("top\n# >>> iss: generated, edits here are overwritten\n/.schema/\nmine\n")
    run("board")
    run("board")
    text = gi.read_text()
    assert text.startswith("top\n") and "\nmine\n" in text
    assert text.count("# >>> iss") == 1 and text.count("# <<< iss") == 1
    assert text.index("mine") < text.index("# >>> iss")


def test_group_path_case_differs_from_gitlab(env, capsys):
    root, a, b = env
    use_groups(root, "groups:\n  - a:GRP\n")
    a.add_issue("grp/api", "Top")
    run("pull")
    assert list((root / "work" / "example" / "api").glob("1-*.md"))


def test_group_never_listed_error_message(env, capsys, monkeypatch):
    root, a, b = env
    use_groups(root, "groups:\n  - a:grp\n")

    def boom(self, group):
        raise ApiError("-> 404 Group Not Found", 404)

    monkeypatch.setattr(GitLab, "group_projects", boom)
    run("pull")
    out = capsys.readouterr().out
    assert "can't list group a:grp" in out and "not mirrored until it can be listed" in out
    assert "last listing" not in out


def test_init_in_repo_that_ignores_the_folder_says_so(tmp_path, capsys):
    subprocess.run(["git", "init", "-q", str(tmp_path)], check=True)
    (tmp_path / ".gitignore").write_text("issues/\n")
    run("init", str(tmp_path / "issues"))
    out = capsys.readouterr().out
    assert "which ignores this folder: iss won't commit" in out
    assert "iss commits its own folder there" not in out

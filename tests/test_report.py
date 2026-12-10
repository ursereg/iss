from iss.report import Entry, Report


def test_show_prints_same_text(capsys):
    rep = Report()
    rep.add("w1", "a")
    rep.add("w1", "b")
    rep.add("w2", "c")
    rep.show()
    assert capsys.readouterr().out == "\nw1\n  a\n  b\n\nw2\n  c\n"
    Report().show()
    assert capsys.readouterr().out == "nothing to do\n"


def test_entries_keep_kind_and_address():
    rep = Report()
    rep.add("w", "m", "conflict", "a:g/api#1")
    assert rep.entries[0] == Entry("w", "m", "conflict", "a:g/api#1")
    assert rep.lines == [("w", "m")]
    rep.add("w", "n")
    assert rep.entries[1] == Entry("w", "n", "info", None)


def test_extend_and_as_dicts():
    one, two = Report(), Report()
    one.add("w1", "a")
    two.add("w2", "b", "warning")
    two.add("w2", "c", "refused", "a:g/api#2")
    one.extend(two)
    assert one.lines == [("w1", "a"), ("w2", "b"), ("w2", "c")]
    assert len(two.entries) == 2
    assert one.as_dicts() == [
        {"where": "w1", "msg": "a", "kind": "info", "address": None},
        {"where": "w2", "msg": "b", "kind": "warning", "address": None},
        {"where": "w2", "msg": "c", "kind": "refused", "address": "a:g/api#2"},
    ]
    assert one.entries[2].as_dict() == one.as_dicts()[2]


def _api_repo(r):
    return next(x for x in r.workspaces["work"].repos if x.name == "api")


def _sync_api(root, policy="project"):
    from iss.config import Root
    from iss.gitlab import GitLab
    from iss.sync import sync_repo

    r = Root(root)
    rep = Report()
    sync_repo(r, GitLab("a", r.remotes["a"]), _api_repo(r), True, False, rep, {}, policy=policy)
    return rep


def test_sync_conflict_entry_has_kind_and_address(env):
    from helpers import fm_edit, issue_file, run

    root, a, _ = env
    a.add_issue("group/api", "Title", "body", [])
    run("pull", "-r", "a")
    a.edit("group/api", 1, title="Their title")
    fm_edit(issue_file(root, "api", 1), title="My title")
    rep = _sync_api(root)
    hits = [e for e in rep.entries if "conflict in title" in e.msg]
    assert len(hits) == 1
    assert hits[0].kind == "conflict" and hits[0].address == "a:group/api#1"
    rep = _sync_api(root)
    hits = [e for e in rep.entries if "unresolved conflict" in e.msg]
    assert [(e.kind, e.address) for e in hits] == [("conflict", "a:group/api#1")]


def test_refused_label_entry(env):
    from helpers import fm_edit, issue_file, run

    root, a, _ = env
    a.add_issue("group/api", "Title", "body", [])
    run("pull", "-r", "a")
    fm_edit(issue_file(root, "api", 1), tags=["nosuchlabel"])
    rep = _sync_api(root, policy="refuse")
    hits = [e for e in rep.entries if "doesn't exist in" in e.msg]
    assert len(hits) == 1
    assert hits[0].kind == "refused" and hits[0].address == "a:group/api#1"
    assert a.issue("group/api", 1)["labels"] == []


def test_new_file_entries_have_new_address(env):
    from helpers import run

    root, _, _ = env
    run("new", "work/example/api", "Write docs")
    rep = _sync_api(root)
    created = [e for e in rep.entries if "created" in e.msg]
    assert [(e.kind, e.address) for e in created] == [("info", "a:group/api#1")]


def test_list_edit_entries_have_addresses(env):
    from helpers import run

    from iss.config import Root
    from iss.lists import ingest

    root, a, _ = env
    a.add_issue("group/api", "One", "", ["status::todo"])
    run("pull", "-r", "a")
    board_p = root / "work" / "BOARD.md"
    board_p.write_text(board_p.read_text().replace("One", "One renamed"))
    rep = Report()
    ingest(Root(root), rep, write=False)
    hits = [e for e in rep.entries if "edited on the list" in e.msg]
    assert [(e.kind, e.address) for e in hits] == [("info", "a:group/api#1")]


def test_warning_entries(env):
    from iss.config import Root
    from iss.layout import report_unmapped
    from iss.lists import ingest

    root, _, _ = env
    (root / "work" / "TODO.md").write_text("old\n")
    stray = root / "work" / "example" / "gone"
    stray.mkdir()
    (stray / "1-x.md").write_text("x\n")
    (root / "TODO.md").write_text("# t\n\n- [ ] [x#1](work/example/nowhere/1-x.md)\n")
    r = Root(root)
    rep = Report()
    ingest(r, rep, write=False)
    report_unmapped(r, list(r.workspaces.values()), rep)
    kinds = {e.msg.split(":")[0]: (e.kind, e.address) for e in rep.entries}
    assert kinds["work/TODO.md is no longer used; move its lines to TODO.md"] == ("warning", None)
    assert kinds["work/example/nowhere/1-x.md"] == ("warning", None)
    assert kinds["example/gone/"] == ("warning", None)

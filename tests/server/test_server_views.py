import json

import pytest

pytest.importorskip("fastapi")

from srv_seed import API1, API2, DRAFT, INFRA1, MGMT1, MGMT2

from iss import oplog
from iss.config import Root
from iss.issuefile import FIELDS, set_description
from iss.lists import Item, all_items
from iss.report import Report
from iss.server.models import IssueSummary
from iss.server.views import (
    config_error_view,
    config_files,
    config_view,
    issue_full,
    issue_summary,
    item_facts,
    log_entry_view,
    redact_tokens,
    report_view,
    todo_view,
)
from iss.todo import todo_read


def _item(root: Root, address: str) -> Item:
    items = all_items(root)
    return next(it for it in items.values() if root.address_of(it) == address)


def _summary(
    root: Root,
    address: str,
    *,
    todo_heading: str | None = None,
    on_todo: bool = False,
    bubble: bool = False,
    unknown_tags: list[str] | None = None,
) -> tuple[Item, IssueSummary]:
    it = _item(root, address)
    facts = item_facts(root, it)
    s = issue_summary(
        root, it, facts, todo_heading=todo_heading, on_todo=on_todo, bubble=bubble, unknown_tags=unknown_tags or []
    )
    return it, s


def test_summary_of_unpushed_gitlab_issue(seeded):
    root = Root(seeded)
    _, s = _summary(root, API2)
    assert s.address == API2
    assert s.unpushed == ["title"]
    assert s.short_ref == "api#2"
    assert s.remote == "a"
    assert s.new_issue is False
    assert s.local is False
    assert s.iid == 2
    assert s.title == "Add metrics endpoint"
    assert s.workspace == "work" and s.project == "example" and s.repo == "work/example/api"
    assert s.path == s.key == "work/example/api/2-add-metrics.md"
    assert s.revision and s.recent and not s.conflict
    _, s1 = _summary(root, API1, todo_heading="Now", on_todo=True)
    assert s1.column == "doing" and s1.mark != " " and s1.tags == ["backend"]
    assert s1.comment_count == 1 and s1.comment_waiting is False
    assert s1.on_todo and s1.todo_heading == "Now"
    assert s1.url and s1.updated
    _, closed = _summary(root, INFRA1)
    assert closed.closed is True and closed.recent is True  # updated just now by the fake


def test_summary_of_new_and_local(seeded):
    root = Root(seeded)
    _, d = _summary(root, DRAFT)
    assert d.new_issue is True
    assert d.iid is None
    assert d.unpushed == list(FIELDS)
    _, m = _summary(root, MGMT1, unknown_tags=["x"], bubble=True)
    assert m.local is True
    assert m.unpushed == []
    assert m.priority == 2
    assert m.tags == ["ops"]
    assert m.unknown_tags == ["x"] and m.bubble is True
    assert m.new_issue is False and m.iid == 1


def test_summary_estimate_and_waiting_comment(seeded):
    root = Root(seeded)
    it = _item(root, MGMT1)
    _, before = _summary(root, MGMT1)
    assert before.estimate == 0 and before.estimate_text is None
    text = it.path.read_text(encoding="utf-8")
    assert "estimate: null" in text
    it.path.write_text(text.replace("estimate: null", "estimate: 1h30m").rstrip("\n") + "\n\nplease look\n", "utf-8")
    _, m = _summary(Root(seeded), MGMT1)
    assert m.comment_waiting is True
    assert m.estimate == 5400 and m.estimate_text == "1h30m"
    assert m.revision != before.revision


def test_summary_checklist_counts(seeded):
    root = Root(seeded)
    set_description(_item(root, MGMT1).path, "- [x] a\n- [ ] b")
    _, m = _summary(Root(seeded), MGMT1)
    assert m.checklist == (1, 2)
    assert m.model_dump(mode="json")["checklist"] == [1, 2]
    _, m2 = _summary(Root(seeded), MGMT2)
    assert m2.checklist is None


def test_issue_full_has_checklist(seeded):
    root = Root(seeded)
    set_description(_item(root, MGMT1).path, "- [x] a\n- [ ] b")
    root = Root(seeded)
    it, s = _summary(root, MGMT1)
    assert issue_full(root, it, s).checklist == (1, 2)


def test_full_has_comments_base_and_read_only(seeded):
    root = Root(seeded)
    it, s = _summary(root, API1)
    full = issue_full(root, it, s)
    assert [(c.author, c.body) for c in full.comments] == [("bob", "Seen it too.")]
    assert full.description == "Login fails on Mondays."
    assert full.author and full.url and full.path == it.key
    assert full.base == {}
    assert full.conflict_notes is None
    assert full.new_comment == ""
    it2, s2 = _summary(root, API2)
    full2 = issue_full(root, it2, s2)
    assert full2.base == {"title": "Add metrics"}
    assert full2.unpushed == ["title"]
    d, sd = _summary(root, DRAFT)
    assert issue_full(root, d, sd).base == {}
    json.dumps(full.model_dump())


def _keys(v) -> set[str]:
    if isinstance(v, dict):
        return set(v) | {k for x in v.values() for k in _keys(x)}
    if isinstance(v, list):
        return {k for x in v for k in _keys(x)}
    return set()


def test_config_view_has_no_tokens(seeded):
    root = Root(seeded)
    view = config_view(root)
    dumped = view.model_dump()
    text = json.dumps(dumped)
    assert "secret" not in text
    assert not _keys(dumped) & {"token", "token_env", "token_cmd"}
    assert view.error is None
    (ws,) = view.workspaces
    assert ws.name == "work"
    names = [c.name for c in ws.columns]
    assert names == root.workspaces["work"].columns.names
    assert all(c.mark == root.marks.mark_of(c.name) for c in ws.columns)
    assert ws.default_column == root.workspaces["work"].columns.default
    projects = {p.name: p for p in ws.projects}
    assert {"example", "mgmt", "second"} <= set(projects)
    api = next(r for r in projects["example"].repos if r.name == "api")
    assert api.key == "work/example/api" and api.ref == "a:group/api" and api.local is False
    remotes = {r.name: r for r in view.remotes}
    assert remotes["me"].local is True and remotes["me"].username == "max"
    assert remotes["a"].local is False and remotes["a"].new_labels == "project"
    assert view.marks == root.cfg.marks
    err = config_error_view("iss.yaml: bad")
    assert err.error == "iss.yaml: bad" and err.workspaces == [] and err.remotes == []


def test_config_view_label_colors(seeded):
    state = seeded / ".sync" / "state.json"
    data = json.loads(state.read_text())
    data["label_colors"] = {
        "work/example/api": {"backend": {"color": "#d9534f", "text_color": "#FFFFFF"}},
        "work/mgmt/mgmt": {"x": {"color": "#000000"}},  # never written for a local repo; ignored if there
    }
    state.write_text(json.dumps(data))
    repos = {r.key: r for ws in config_view(Root(seeded)).workspaces for p in ws.projects for r in p.repos}
    api = repos["work/example/api"]
    assert api.label_colors is not None
    assert api.label_colors["backend"].color == "#d9534f" and api.label_colors["backend"].text_color == "#FFFFFF"
    assert repos["work/mgmt/mgmt"].label_colors is None  # local
    assert repos["work/second/vpn"].label_colors is None  # never synced


def test_redact_tokens():
    text = (
        "remotes:\n"
        "  a: {url: x, token: abc}\n"
        "  b:\n"
        '    token: "abc"\n'
        "    token_env: TOK\n"
        "  c: {token: 'abc', url: y}\n"
        "  d:\n"
        "    token:\n"
        "      abc\n"
        "    token_cmd: pass show x\n"
    )
    out = redact_tokens(text)
    assert "abc" not in out
    assert out.count('"***"') == 4
    assert "token_env: TOK" in out and "token_cmd: pass show x" in out
    assert "url: x" in out and "url: y" in out


@pytest.mark.parametrize(
    "text",
    [
        "remotes:\n  a: {url: x, token:\n    glpat-SECRET}\n  b: {url: y}\n",
        "remotes:\n  a:\n    token: glpat-\n      SECRET\n    url: x\n",
        "remotes:\n  a:\n    ? token\n    : glpat-SECRET\n    url: x\n",
        "remotes:\n  a: {url: x,\n    token: glpat-SECRET}\n  b: {url: y}\n",
        'remotes:\n  a: {url: x, "token": "glpat-SECRET"}\n',
        "remotes:\n  a:\n    token: |\n      glpat-SECRET\n\n    url: x\n",
        "remotes:\n  a: [token, {token: glpat-SECRET}]\n",
        "remotes:\n  a: {url: x, token: !!str glpat-SECRET}\n",
        "remotes:\n  a:\n    token: &t glpat-SECRET\n  b:\n    token: *t\n",
        "remotes:\n  a:\n    token: glpat-SECRET\n  bad: [unclosed\n",
        "remotes:\n  a: {url: x, token:\n    glpat-SECRET\n  bad: [\n",
        "remotes:\n  a:\n\ttoken: glpat-SECRET\n",
    ],
)
def test_redact_tokens_never_serves_a_token(text):
    import yaml

    out = redact_tokens(text)
    assert "SECRET" not in out
    try:
        before = yaml.safe_load(text)
    except yaml.YAMLError:
        return
    after = yaml.safe_load(out)  # what isn't a token is still there, and the text still parses
    assert set(after["remotes"]) == set(before["remotes"])
    if "url" in before["remotes"]["a"]:
        assert after["remotes"]["a"]["url"] == "x"
    if "b" in before["remotes"] and isinstance(before["remotes"]["b"], dict) and "url" in before["remotes"]["b"]:
        assert after["remotes"]["b"] == {"url": "y"}


def test_redact_tokens_keeps_the_rest_of_the_text():
    text = "# my remotes\nremotes:\n  a: {url: x,\n    token: glpat-multi}   # comment\n  b: {token_env: T}\n"
    out = redact_tokens(text)
    assert out == '# my remotes\nremotes:\n  a: {url: x,\n    token: "***"}   # comment\n  b: {token_env: T}\n'


def test_config_files_redacted_and_relative(seeded):
    cfg = seeded / "iss.yaml"
    cfg.write_text(cfg.read_text() + "  extra: {url: z, token: s3cr3t}\n")
    files = config_files(seeded)
    paths = [f.path for f in files]
    assert paths[0] == "iss.yaml"
    assert "work/workspace.yaml" in paths and "work/example/project.yaml" in paths
    assert paths.index("work/workspace.yaml") < paths.index("work/example/project.yaml")
    assert "s3cr3t" not in files[0].text and '"***"' in files[0].text


def test_todo_view_flattens_lines(seeded):
    view = todo_view(todo_read(seeded))
    assert view.revision
    heads = [ln for ln in view.lines if ln.kind == "heading"]
    assert [h.heading for h in heads] == ["Now", "Later"]
    assert heads[0].heading == "Now" and heads[0].title is None and heads[0].tags is None
    issue = next(ln for ln in view.lines if ln.kind == "issue" and ln.address == API1)
    assert issue.heading == "Now" and issue.key and issue.title
    task = next(ln for ln in view.lines if ln.kind == "task")
    assert task.title == "call bob" and task.tags == ["phone"] and task.heading == "Later"
    assert task.address is None and task.struck is False
    assert [ln.index for ln in view.lines] == list(range(len(view.lines)))


def test_report_and_log_views(seeded):
    rep = Report()
    rep.add("work", "did it", "warning", API1)
    assert [e.model_dump() for e in report_view(rep)] == [
        {"where": "work", "msg": "did it", "kind": "warning", "address": API1}
    ]
    entry = oplog.read(seeded, limit=1)[0]
    v = log_entry_view(entry)
    assert v.id == entry.id and v.undoable is None and v.undo_refusal is None
    assert v.targets == [t.model_dump() for t in entry.targets]
    assert log_entry_view(entry, None, checked=True).undoable is True
    no = log_entry_view(entry, "nope", checked=True)
    assert no.undoable is False and no.undo_refusal == "nope"

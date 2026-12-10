import json
import shutil
from pathlib import Path

import pytest

pytest.importorskip("fastapi")

from helpers import fm_edit
from srv_seed import API1, API2, DRAFT, INFRA1, MGMT1, MGMT2

from iss import ops
from iss.config import Root
from iss.issuefile import append_comment, set_description
from iss.server import index as index_mod
from iss.server.index import ConfigBroken, Index, NotFound


def _index(root: Path) -> Index:
    idx = Index(root)
    idx.load()
    return idx


def _by_address(idx: Index) -> dict:
    return {s.address: s for s in idx.summaries()}


def _path(idx: Index, address: str) -> Path:
    return idx.find(address).path


def _snapshot(root: Path) -> dict[str, tuple[int, bytes]]:
    return {str(p): (p.stat().st_mtime_ns, p.read_bytes()) for p in sorted(root.rglob("*")) if p.is_file()}


def _todo_line_edit(root: Path, old: str, new: str) -> Path:
    todo = root / "TODO.md"
    text = todo.read_text(encoding="utf-8")
    assert old in text
    todo.write_text(text.replace(old, new), encoding="utf-8")
    return todo


def test_load_lists_all_issues(seeded):
    idx = _index(seeded)
    s = _by_address(idx)
    assert set(s) == {API1, API2, INFRA1, DRAFT, MGMT1, MGMT2}
    assert s[API1].on_todo and s[API1].todo_heading == "Now"
    assert s[MGMT1].on_todo and not s[MGMT2].on_todo
    assert s[INFRA1].closed
    assert idx.config_error is None
    assert idx.problems() == []
    assert isinstance(idx.root(), Root)


def test_scan_without_change_is_empty(seeded):
    idx = _index(seeded)
    assert idx.scan().empty


def test_scan_sees_hand_edit(seeded):
    idx = _index(seeded)
    fm_edit(_path(idx, API1), title="Fix login on Mondays")
    ch = idx.scan()
    assert [c.address for c in ch.changed] == [API1]
    assert ch.changed[0].title == "Fix login on Mondays"
    assert ch.changed[0].unpushed == ["title"]
    assert not ch.removed and not ch.config
    assert _by_address(idx)[API1].title == "Fix login on Mondays"
    assert idx.scan().empty


def test_scan_sees_delete_and_new_file(seeded):
    idx = _index(seeded)
    p2 = _path(idx, MGMT2)
    key2 = idx.find(MGMT2).key
    p2.unlink()
    (seeded / "work" / "mgmt" / "mgmt" / "new-x.md").write_text("---\ntitle: Hand made\n---\n\nBy hand.\n", "utf-8")
    ch = idx.scan()
    assert ch.removed == [(MGMT2, key2)]
    new = [c for c in ch.changed if c.key == "work/mgmt/mgmt/new-x.md"]
    assert len(new) == 1
    # A local issue is never "not yet created in GitLab" (views.issue_summary): it waits to be numbered.
    assert new[0].iid is None and new[0].local and new[0].new_issue is False
    assert new[0].address == "me:mgmt#new-x"
    pend = idx.pending()
    assert pend.count == 1 and pend.addresses == ["me:mgmt#new-x"]
    assert any("would number" in m.msg for m in pend.messages)
    assert ch.lists
    with pytest.raises(NotFound):
        idx.find(MGMT2)


def test_scan_survives_unreadable_file_and_recovers(seeded):
    idx = _index(seeded)
    p = _path(idx, API1)
    good = p.read_bytes()
    p.write_text("---\ntitle: [\n", "utf-8")
    ch = idx.scan()
    assert [a for a, _ in ch.removed] == [API1]
    assert [pr.key for pr in idx.problems()] == ["work/example/api/1-fix-login.md"]
    assert len(idx.summaries()) == 5
    p.write_bytes(good)
    ch = idx.scan()
    assert [c.address for c in ch.changed] == [API1]
    assert idx.problems() == []
    assert len(idx.summaries()) == 6


def test_config_error_then_recovery(seeded):
    idx = _index(seeded)
    cfg = seeded / "iss.yaml"
    good = cfg.read_text()
    cfg.write_text(good + "\nnot: [valid\n")
    ch = idx.scan(reload=True)
    assert ch.config
    assert len(ch.removed) == 6
    assert idx.config_error
    assert idx.summaries() == []
    with pytest.raises(ConfigBroken):
        idx.root()
    assert idx.scan().empty  # unchanged broken config: not reloaded again
    cfg.write_text(good)
    ch = idx.scan()
    assert ch.config and len(ch.changed) == 6
    assert idx.config_error is None
    assert len(idx.summaries()) == 6


def test_reload_retries_once_before_config_error(seeded, monkeypatch):
    real = index_mod.Root
    calls = []

    def flaky(path):
        calls.append(path)
        if len(calls) == 1:
            raise json.JSONDecodeError("half-written", "", 0)
        return real(path)

    monkeypatch.setattr(index_mod, "Root", flaky)
    idx = Index(seeded)
    ch = idx.load()
    assert len(calls) >= 2
    assert idx.config_error is None
    assert len(ch.changed) == 6


def test_pending_from_hand_edited_todo_line(seeded):
    idx = _index(seeded)
    assert idx.pending().count == 0
    _todo_line_edit(seeded, ") Fix login #doing", ") Fix login today #doing")
    ch = idx.scan()
    assert ch.lists and not ch.changed
    pend = idx.pending()
    assert pend.count == 1
    assert pend.addresses == [API1]
    assert pend.messages
    assert _by_address(idx)[API1].title == "Fix login"
    line = next(ln for ln in idx.todo().lines if ln.address == API1)
    assert line.title == "Fix login today"


def test_scan_and_pending_write_nothing(seeded):
    idx = _index(seeded)
    todo = _todo_line_edit(seeded, ") Fix login #doing", ") Fix login today #doing")
    fm_edit(_path(idx, MGMT1), title="Changed by hand")
    (seeded / "work" / "mgmt" / "mgmt" / "new-y.md").write_text("---\ntitle: Y\n---\n", "utf-8")
    before = _snapshot(seeded)
    idx.scan()
    idx.pending()
    idx.scan(reload=True)
    idx.issue_full(API1)
    idx.search("login")
    idx.log()
    assert _snapshot(seeded) == before
    assert str(todo) in before


def test_search_words_in_comments_and_description(seeded):
    idx = _index(seeded)
    append_comment(_path(idx, API1), "carol", "2026-12-02T10:00:00Z", "Looks good to me.")
    set_description(_path(idx, MGMT2), "Budget for the data export tool.")
    idx.scan()
    r = idx.search("looks good")
    assert [(h.address, h.fields) for h in r.hits] == [(API1, ["comments"])]
    assert "Looks good" in r.hits[0].snippet
    r = idx.search("EXPORT")
    assert [(h.address, h.fields) for h in r.hits] == [(MGMT2, ["description"])]
    assert "export" in r.hits[0].snippet
    assert idx.search("nothing-like-this").hits == []
    r = idx.search("login")
    assert r.hits[0].address == API1 and "title" in r.hits[0].fields
    assert idx.search("plan budget").hits[0].fields == ["title", "description"]
    r = idx.search("a", limit=2)
    assert len(r.hits) == 2 and r.truncated
    # open first, then updated descending: the closed INFRA1 comes last
    everything = idx.search("e").hits
    assert everything[-1].address == INFRA1


def test_log_incremental_and_filters(seeded):
    idx = _index(seeded)
    all_before, _ = idx.log(limit=1000)
    res = ops.edit_issue(seeded, API1, {"priority": 3})
    ch = idx.scan()
    assert [e.id for e in ch.log] == [res.entry_id]
    assert [c.address for c in ch.changed] == [API1]
    assert idx.scan().empty

    entries, nxt = idx.log("issue", API2)
    assert any(e.kind == "edit" for e in entries) and nxt is None
    key2 = "work/example/api/2-add-metrics.md"
    assert all(API2 in e.addresses or any(t.key == key2 for t in e.targets) for e in entries)
    assert idx.log("issue", "api#2")[0] == entries

    unpushed, _ = idx.log("unpushed", limit=1000)
    kinds = {(e.kind, tuple(e.addresses)) for e in unpushed}
    assert ("edit", (API2,)) in kinds
    assert ("edit", (API1,)) in kinds
    assert not any(a in (MGMT1, MGMT2) for e in unpushed for a in e.addresses)

    sync, _ = idx.log("sync")
    assert "sync-pull" in [e.kind for e in sync]
    assert {e.kind for e in sync} <= {"sync-pull", "skipped"}  # the seed's pull skipped remote `hidden`

    page1, nxt = idx.log(limit=2)
    assert [e.id for e in page1] == [res.entry_id, all_before[0].id]
    page2, nxt2 = idx.log(limit=2, before=nxt)
    assert [e.id for e in page2] == [e.id for e in all_before[1:3]]
    assert nxt2 == page2[-1].id
    rest, end = idx.log(limit=1000, before=nxt2)
    assert len(rest) == len(all_before) - 3 and end is None


def test_log_waits_for_unterminated_line_and_rereads_shrunk_file(seeded):
    idx = _index(seeded)
    log = seeded / ".sync" / "oplog.jsonl"
    lines = log.read_bytes().splitlines(keepends=True)
    entry = lines[-1].decode()
    other = json.loads(entry) | {"id": "feedfacecafe"}
    half = json.dumps(other)
    with log.open("ab") as f:
        f.write(half[:20].encode())
    assert idx.scan().log == []
    with log.open("ab") as f:
        f.write((half[20:] + "\n").encode())
    assert [e.id for e in idx.scan().log] == ["feedfacecafe"]
    log.write_bytes(b"".join(lines[:2]))
    idx.scan()
    assert len(idx.log(limit=1000)[0]) == 2


def test_base_change_updates_unpushed(seeded):
    idx = _index(seeded)
    assert _by_address(idx)[API2].unpushed == ["title"]
    base = seeded / ".sync" / "base" / "work" / "example" / "api" / "2.json"
    snap = json.loads(base.read_text())
    snap["title"] = "Add metrics endpoint"
    base.write_text(json.dumps(snap, indent=1, sort_keys=True))
    ch = idx.scan()
    assert [(c.address, c.unpushed) for c in ch.changed] == [(API2, [])]


def test_find_and_issue_full(seeded):
    idx = _index(seeded)
    assert idx.find("api#2").key == "work/example/api/2-add-metrics.md"
    with pytest.raises(NotFound, match="no issue"):
        idx.find("api#99")
    full = idx.issue_full(API2)
    assert full.base == {"title": "Add metrics"}
    assert full.revision == _by_address(idx)[API2].revision
    assert idx.todo().revision


def test_duplicate_iid_is_a_problem_until_resolved(seeded):
    idx = _index(seeded)
    p = _path(idx, MGMT2)
    copy = p.with_name("9-copy.md")
    copy.write_bytes(p.read_bytes())
    idx.scan()
    assert [pr.key for pr in idx.problems()] == ["work/mgmt/mgmt/9-copy.md"]
    p.unlink()
    ch = idx.scan()
    assert idx.problems() == []
    assert [c.key for c in ch.changed] == ["work/mgmt/mgmt/9-copy.md"]


def _map_twice(root):
    """a:group/api mapped a second time as work/second/api, with a copy of issue #1."""
    (root / "work" / "second" / "project.yaml").write_text("repos:\n  vpn: hidden:hidden/repo\n  api: a:group/api\n")
    src = next((root / "work" / "example" / "api").glob("1-*.md"))
    (root / "work" / "second" / "api").mkdir()
    shutil.copy(src, root / "work" / "second" / "api" / src.name)
    return [f"{API1}@work/example/api", f"{API1}@work/second/api"]


def test_resolve_returns_candidates_structured(seeded):
    both = _map_twice(seeded)
    idx = _index(seeded)
    r = idx.resolve(API1)
    assert r.key is None and r.candidates == both
    with pytest.raises(NotFound) as e:
        idx.find(API1)
    assert e.value.candidates == both
    assert idx.resolve(both[1]).address == both[1]
    assert idx.resolve("work/second/api/" + next((seeded / "work/second/api").glob("1-*.md")).name).address == both[1]
    assert idx.resolve("api#2").candidates == [] and idx.resolve("api#2").address == f"{API2}@work/example/api"
    url = (idx.root().remotes["a"].url or "").rstrip("/") + "/group/api/-/issues/2"
    assert idx.resolve(url).address == f"{API2}@work/example/api"
    nothing = idx.resolve("api#99")
    assert nothing.key is None and nothing.candidates == [] and nothing.problem

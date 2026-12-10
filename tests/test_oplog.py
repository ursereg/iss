from helpers import run

from iss import oplog
from iss.oplog import Target, append, get, new_entry, read


def _target(n):
    return Target(address=f"a:group/api#{n}", key=f"work/example/api/{n}-x.md", repo="work/example/api")


def test_append_and_read_newest_first(tmp_path):
    first = new_entry("cli", "edit", targets=[_target(1)])
    second = new_entry("app", "close", targets=[_target(2)])
    append(tmp_path, first)
    append(tmp_path, second)
    assert (tmp_path / ".sync" / "oplog.jsonl").read_text().count("\n") == 2
    got = read(tmp_path)
    assert [e.id for e in got] == [second.id, first.id]
    assert got[1] == first
    assert len(first.id) == 12 and first.time.endswith("+00:00") and "." not in first.time
    assert get(tmp_path, first.id) == first
    assert get(tmp_path, "nope") is None
    assert read(tmp_path / "empty") == []


def test_page_with_before(tmp_path):
    ids = []
    for i in range(5):
        e = new_entry("cli", "edit", targets=[_target(i)])
        append(tmp_path, e)
        ids.append(e.id)
    assert [e.id for e in read(tmp_path, limit=2)] == [ids[4], ids[3]]
    assert [e.id for e in read(tmp_path, limit=2, before=ids[3])] == [ids[2], ids[1]]
    assert [e.id for e in read(tmp_path, before=ids[1])] == [ids[0]]
    assert read(tmp_path, before="unknown") == []


def test_trim_keeps_last_5000(tmp_path, monkeypatch):
    monkeypatch.setattr(oplog, "KEEP", 10)
    last = None
    for i in range(600):
        last = new_entry("cli", "edit", targets=[_target(i)])
        append(tmp_path, last)
    lines = (tmp_path / ".sync" / "oplog.jsonl").read_text().splitlines()
    assert 10 <= len(lines) <= 510
    got = read(tmp_path)
    assert got[0] == last
    assert got[0].addresses == ["a:group/api#599"]
    assert list(tmp_path.joinpath(".sync").iterdir()) == [tmp_path / ".sync" / "oplog.jsonl"]


def test_bad_line_skipped(tmp_path):
    first = new_entry("cli", "edit")
    append(tmp_path, first)
    with (tmp_path / ".sync" / "oplog.jsonl").open("a") as f:
        f.write("{not json\n")
        f.write('{"id": "x"}\n')
        f.write("\n")
    second = new_entry("sync", "conflict", report=[{"kind": "conflict"}])
    append(tmp_path, second)
    assert [e.id for e in read(tmp_path)] == [second.id, first.id]


def test_addresses_from_targets():
    e = new_entry("cli", "bulk", targets=[_target(1), _target(2), _target(1)])
    assert e.addresses == ["a:group/api#1", "a:group/api#2"]
    e = new_entry("cli", "edit", targets=[_target(1)], addresses=["given"])
    assert e.addresses == ["given"]
    assert new_entry("external", "edit").addresses == []


def test_oplog_ignored_under_ignore_synced(env):
    root, a, b = env
    (root / "iss.yaml").write_text((root / "iss.yaml").read_text() + "ignore_synced: true\n")
    run("board")
    assert "/.sync/oplog.jsonl\n" in (root / ".gitignore").read_text()

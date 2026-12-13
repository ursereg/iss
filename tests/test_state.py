import json

from iss.state import LabelColor, SyncState

LEGACY = {
    "bubbles": ["work/example/api/1-a.md"],
    "catchall": {"a": ["other/proj"]},
    "inbox_remote": {"a": {"assigned": ["other/proj#3"], "groups": {"team": ["team/x#1"]}, "todos": [7, 9]}},
    "inbox_seen": {"work/example/api": {"1": {"assignees": ["jdoe"], "mention": False, "note": 12}}},
    "labels": {"work/example/api": ["backend", "status::doing"]},
    "rendered": {
        "work/example/api/1-a.md": {
            "closed": False,
            "column": "doing",
            "due": None,
            "est": "3h",
            "mark": "/",
            "priority": 2,
            "tags": ["backend"],
            "title": "A",
        }
    },
    "repos": {"work/example/api": {"inbox": ["jdoe", True], "inbox_flood": False, "last_sync": "2026-12-09T10:00:00Z"}},
}


def test_state_legacy_roundtrip(tmp_path):
    p = tmp_path / "state.json"
    p.write_text(json.dumps(LEGACY))
    st = SyncState.load(p)
    assert st.inbox_seen["work/example/api"]["1"].note == 12 and st.repos["work/example/api"].inbox == ["jdoe", True]
    st.save(p)
    expected = json.loads(json.dumps(LEGACY))  # keys added since come back empty
    expected["groups"] = {}
    expected["label_colors"] = {}
    expected["repos"]["work/example/api"]["next_iid"] = None
    assert json.loads(p.read_text()) == expected


def test_state_missing_file_and_keys(tmp_path):
    assert SyncState.load(tmp_path / "none.json").repos == {}
    p = tmp_path / "state.json"
    p.write_text('{"repos": {}}')
    st = SyncState.load(p)
    assert st.bubbles == [] and st.rendered == {} and st.inbox_remote == {}


def test_state_ignores_unknown_keys(tmp_path):
    p = tmp_path / "state.json"
    p.write_text('{"old_key": 1, "rendered": {"k": {"status": "x"}}}')
    st = SyncState.load(p)
    assert "column" not in st.rendered["k"]  # pre-phase-1 entries have no column: lists skip them


def test_state_groups_roundtrip(tmp_path):
    p = tmp_path / "state.json"
    st = SyncState.load(p)
    st.groups["a:grp"] = ["grp/api", "grp/sub/web"]
    st.save(p)
    assert SyncState.load(p).groups == {"a:grp": ["grp/api", "grp/sub/web"]}


def test_state_label_colors_roundtrip(tmp_path):
    p = tmp_path / "state.json"
    st = SyncState.load(p)
    st.label_colors["work/example/api"] = {"backend": LabelColor(color="#d9534f", text_color="#FFFFFF")}
    st.save(p)
    assert SyncState.load(p).label_colors == st.label_colors


def test_state_without_label_colors_loads(tmp_path):
    p = tmp_path / "state.json"
    p.write_text(json.dumps(LEGACY))
    assert SyncState.load(p).label_colors == {}

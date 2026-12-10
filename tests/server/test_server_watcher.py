import time
from pathlib import Path

import pytest

pytest.importorskip("watchfiles")

from srv_seed import wait_until

from iss.server.watcher import Watcher, classify


@pytest.mark.parametrize(
    ("rel", "expected"),
    [
        ("work/example/api/1-title.md", (True, False)),
        ("TODO.md", (True, False)),
        (".sync/log.jsonl", (True, False)),
        ("iss.yaml", (True, True)),
        ("work/workspace.yaml", (True, True)),
        ("work/example/project.yaml", (True, True)),
        (".sync/state.json", (True, True)),
        ("work/example/api/workspace.yaml", (True, False)),
        ("work/iss.yaml", (True, False)),
        (".git/index", (False, False)),
        ("work/example/api/.git/HEAD", (False, False)),
        (".sync/lock", (False, False)),
        (".sync/serve/lock", (False, False)),
        (".sync/.oplog-abc123.tmp", (False, False)),
        ("work/example/api/.1-title.md.swp", (False, False)),
        ("work/example/api/.1-title.md.swx", (False, False)),
        ("work/example/api/1-title.md~", (False, False)),
        ("work/example/api/.#1-title.md", (False, False)),
        ("work/example/api/4913", (False, False)),
        ("src/__pycache__/x.pyc", (False, False)),
    ],
)
def test_classify(tmp_path, rel, expected):
    assert classify(tmp_path, [tmp_path / rel]) == expected


def test_classify_batches(tmp_path):
    assert classify(tmp_path, []) == (False, False)
    assert classify(tmp_path, [tmp_path / ".sync/lock", tmp_path / "a/b.md"]) == (True, False)
    assert classify(tmp_path, [tmp_path / "a/b.md", tmp_path / "iss.yaml"]) == (True, True)
    assert classify(tmp_path, [tmp_path / ".git/x", tmp_path / ".sync/state.json"]) == (True, True)
    # paths outside the folder are not ours
    assert classify(tmp_path / "issues", [tmp_path / "other/iss.yaml"]) == (False, False)


@pytest.fixture
def watched(tmp_path):
    """A running watcher on an empty folder (warmed up, calls cleared) and its call list."""
    root = tmp_path / "issues"
    (root / ".sync").mkdir(parents=True)
    (root / "work" / "example" / "api").mkdir(parents=True)
    calls: list[bool] = []
    w = Watcher(root, calls.append, debounce_ms=30, step_ms=10)
    w.start()
    probe = root / "probe.md"

    def poke():
        probe.write_text(str(time.monotonic()))
        return calls

    wait_until(poke, step=0.05)
    time.sleep(0.1)
    calls.clear()
    yield root, calls, w
    w.stop()


def quiet(calls: list, n: int) -> None:
    """Asserts that `calls` stays at `n` entries for a while."""
    for _ in range(3):
        time.sleep(0.1)
        assert len(calls) == n


def test_watcher_reports_issue_edit(watched):
    root, calls, _ = watched
    (root / "work" / "example" / "api" / "1-title.md").write_text("x")
    wait_until(lambda: calls)
    quiet(calls, 1)
    assert calls == [False]


def test_watcher_ignores_lock_and_git(watched):
    root, calls, _ = watched
    (root / ".sync" / "lock").write_text("")
    (root / ".git").mkdir()
    (root / ".git" / "x").write_text("")
    quiet(calls, 0)
    (root / "work" / "example" / "api" / "2-real.md").write_text("x")
    wait_until(lambda: calls)
    quiet(calls, 1)
    assert calls == [False]


def test_watcher_reload_on_config(watched):
    root, calls, _ = watched
    (root / "iss.yaml").write_text("remotes: {}\n")
    wait_until(lambda: calls)
    assert calls[0] is True


def test_watcher_survives_callback_error(tmp_path, caplog):
    root = tmp_path / "issues"
    root.mkdir()
    calls: list[bool] = []

    def on_change(reload: bool) -> None:
        calls.append(reload)
        if len(calls) == 1:
            raise RuntimeError("boom")

    w = Watcher(root, on_change, debounce_ms=30, step_ms=10)
    w.start()
    try:
        n = 0

        def poke():
            nonlocal n
            n += 1
            (root / f"f{n}.md").write_text("x")
            return len(calls) >= 2

        wait_until(poke, step=0.05)
    finally:
        w.stop()
    assert "boom" in caplog.text


def test_stop_is_quick(tmp_path):
    w = Watcher(tmp_path, lambda reload: None, debounce_ms=30, step_ms=10)
    w.start()
    time.sleep(0.05)
    t = time.monotonic()
    w.stop()
    assert time.monotonic() - t < 1.0


def test_stop_without_start(tmp_path: Path):
    Watcher(tmp_path, lambda reload: None).stop()

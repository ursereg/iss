import subprocess
import sys
import time
from pathlib import Path

import pytest

from iss import lock
from iss.errors import UserError
from iss.lock import LockHeld, hold, holder_info


def test_second_holder_waits_then_fails(tmp_path: Path):
    with hold(tmp_path, "cli sync"):
        assert "cli sync" in (holder_info(tmp_path) or "")
        with pytest.raises(LockHeld) as e, hold(tmp_path, "app edit", wait=0.2):
            pass
    text = str(e.value)
    assert "cli sync" in text
    assert "waited 0.2s" in text
    assert isinstance(e.value, UserError)


def test_wait_default_read_at_call_time(tmp_path: Path, monkeypatch):
    monkeypatch.setattr(lock, "LOCK_WAIT", 0.1)
    with hold(tmp_path, "cli sync"), pytest.raises(LockHeld, match=r"waited 0\.1s"), hold(tmp_path, "app edit"):
        pass


def test_lock_free_after_release(tmp_path: Path):
    with hold(tmp_path, "a"):
        pass
    with hold(tmp_path, "b", wait=0):
        pass
    assert holder_info(tmp_path) is None


def test_lock_released_after_exception(tmp_path: Path):
    with pytest.raises(ValueError), hold(tmp_path, "a"):
        raise ValueError
    with hold(tmp_path, "x", wait=0):
        pass


def test_lock_released_when_holder_killed(tmp_path: Path):
    code = (
        "import sys, time\n"
        "from pathlib import Path\n"
        "from iss.lock import hold\n"
        "with hold(Path(sys.argv[1]), 'child'):\n"
        "    time.sleep(30)\n"
    )
    proc = subprocess.Popen([sys.executable, "-c", code, str(tmp_path)])
    try:
        deadline = time.monotonic() + 10
        while holder_info(tmp_path) is None:
            assert proc.poll() is None, "child exited early"
            assert time.monotonic() < deadline, "child never took the lock"
            time.sleep(0.05)
    finally:
        proc.kill()
        proc.wait()
    with hold(tmp_path, "x", wait=1):
        pass


def test_lock_file_ignored_by_git(tmp_path: Path):
    with hold(tmp_path, "a"):
        pass
    assert (tmp_path / ".sync/.gitignore").read_text() == "lock\n"

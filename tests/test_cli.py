import importlib.metadata

import pytest

from iss.cli import main


def test_version(capsys):
    with pytest.raises(SystemExit):
        main(["--version"])
    assert capsys.readouterr().out.strip() == f"iss {importlib.metadata.version('iss')}"


@pytest.mark.parametrize(
    "argv",
    [
        ["pull", "-r", "work"],
        ["sync", "-r", "work"],
        ["sync", "-n", "-r", "a", "-r", "work"],
        ["labels", "-r", "work"],
        ["boards", "group", "-r", "work"],
    ],
)
def test_unknown_remote_is_an_error(env, capsys, argv):
    root, a, b = env
    before = sorted(p.relative_to(root) for p in root.rglob("*"))
    assert main(argv) == 2
    captured = capsys.readouterr()
    assert captured.err.strip() == "iss: no remote named 'work' (remotes: a, b, hidden)"
    assert captured.out == ""
    assert sorted(p.relative_to(root) for p in root.rglob("*")) == before  # nothing written
    assert not a.calls and not b.calls


def test_known_remote_still_runs(env):
    root, a, b = env
    assert main(["pull", "-r", "a"]) == 0
    assert a.calls and not b.calls

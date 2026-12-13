"""Label colours: kept in state.json at sync, never shown by the CLI."""

import json

from fake_gitlab import FakeGitLab
from helpers import run

from iss.cli import main


def _state(root):
    return json.loads((root / ".sync" / "state.json").read_text())


def test_pull_keeps_label_colours(env):
    root, a, b = env
    a.add_label("groups", "group", "backend", color="#d9534f", text_color="#FFFFFF")
    a.add_label("projects", "group/api", "plain")
    run("pull", "-r", "a")
    st = _state(root)
    assert st["label_colors"]["work/example/api"] == {"backend": {"color": "#d9534f", "text_color": "#FFFFFF"}}
    assert set(st["labels"]["work/example/api"]) >= {"backend", "plain"}


def test_project_label_colour_wins_over_group(env):
    root, a, b = env
    a.add_label("groups", "group", "backend", color="#000000")
    a.add_label("projects", "group/api", "backend", color="#ff0000")
    run("pull", "-r", "a")
    assert _state(root)["label_colors"]["work/example/api"] == {"backend": {"color": "#ff0000", "text_color": None}}


def test_dry_run_keeps_no_colours(env):
    root, a, b = env
    a.add_label("projects", "group/api", "backend", color="#d9534f", text_color="#FFFFFF")
    run("sync", "--dry-run", "-r", "a")
    path = root / ".sync" / "state.json"
    assert not path.exists() or _state(root).get("label_colors", {}) == {}


def test_unreadable_labels_keep_old_colours(env):
    root, a, b = env
    a.add_label("projects", "group/api", "backend", color="#d9534f", text_color="#FFFFFF")
    run("pull", "-r", "a")
    a.labels_forbidden = True
    run("pull", "-r", "a")
    assert _state(root)["label_colors"]["work/example/api"]["backend"]["color"] == "#d9534f"


def test_label_colours_dont_change_cli_output(tmp_path_factory, monkeypatch, capsys):
    outs = []
    for coloured in (False, True):
        root = tmp_path_factory.mktemp("c") / "issues"
        a = FakeGitLab()
        try:
            main(["init", str(root)])
            remote = f'{{url: "{a.url}", new_labels: project, token_env: TOK, timeout: 3}}'
            (root / "iss.yaml").write_text(f"remotes:\n  a: {remote}\n")
            (root / "work" / "example" / "project.yaml").write_text("repos:\n  api: a:group/api\n")
            monkeypatch.setenv("TOK", "secret")
            monkeypatch.setenv("ISS_ROOT", str(root))
            a.add_issue("group/api", "Fix login", "", ["backend", "status::doing"])
            colour = {"color": "#d9534f", "text_color": "#FFFFFF"} if coloured else {}
            a.add_label("projects", "group/api", "backend", **colour)
            capsys.readouterr()
            assert main(["pull", "-r", "a"]) == 0
            outs.append(capsys.readouterr().out.replace(str(root), "ROOT"))
        finally:
            a.stop()
    assert outs[0] and outs[0] == outs[1]

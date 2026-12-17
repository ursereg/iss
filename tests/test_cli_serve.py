"""`iss serve` at the CLI level. No web imports here: these run without the `web` extra."""

import iss.server
from iss.cli import main


def test_serve_without_extra_says_how(monkeypatch, capsys):
    monkeypatch.setattr(iss.server, "missing_web_deps", lambda: ["fastapi"])
    assert main(["serve"]) == 2
    assert "pip install 'iss[web]'" in capsys.readouterr().err

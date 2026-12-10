import json
import os
from pathlib import Path

from iss.cli import main
from iss.config import CONFIG, ProjectConfig, RootConfig, WorkspaceConfig, load_model
from iss.schema import SCHEMA_DIR, config_markdown

REPO = Path(__file__).resolve().parents[1]


def test_config_docs_up_to_date():
    assert config_markdown() == (REPO / "docs" / "config.md").read_text(), (
        "regenerate: uv run python -m iss.schema > docs/config.md"
    )


def test_init_writes_schemas(tmp_path):
    main(["init", str(tmp_path / "i")])
    root = tmp_path / "i"
    schema = json.loads((root / SCHEMA_DIR / "iss.schema.json").read_text())
    assert "remotes" in schema["properties"]
    assert (root / CONFIG).read_text().splitlines()[0] == "# yaml-language-server: $schema=.schema/iss.schema.json"
    ws_first = (root / "work" / "workspace.yaml").read_text().splitlines()[0]
    assert ws_first == "# yaml-language-server: $schema=../.schema/workspace.schema.json"
    pr_first = (root / "work" / "example" / "project.yaml").read_text().splitlines()[0]
    assert pr_first == "# yaml-language-server: $schema=../../.schema/project.schema.json"


def test_init_templates_validate(tmp_path):
    main(["init", str(tmp_path / "i")])
    root = tmp_path / "i"
    load_model(RootConfig, root / CONFIG, CONFIG)
    load_model(WorkspaceConfig, root / "work" / "workspace.yaml", "work")
    load_model(ProjectConfig, root / "work" / "example" / "project.yaml", "example")


def test_schema_command_idempotent(tmp_path, monkeypatch, capsys):
    main(["init", str(tmp_path / "i")])
    (tmp_path / "i" / SCHEMA_DIR / "iss.schema.json").unlink()
    monkeypatch.setenv("ISS_ROOT", str(tmp_path / "i"))
    capsys.readouterr()
    assert main(["schema"]) == 0
    assert "iss.schema.json" in capsys.readouterr().out
    assert main(["schema"]) == 0
    assert "up to date" in capsys.readouterr().out
    assert os.path.exists(tmp_path / "i" / SCHEMA_DIR / "iss.schema.json")


def test_project_schema_allows_short_repo_form():
    from iss.config import RepoSpec

    schema = RepoSpec.model_json_schema()
    kinds = [s.get("type") for s in schema["anyOf"]]
    assert kinds == ["string", "object"] and schema["anyOf"][0]["pattern"] == "^[^:]+:.+$"


def test_remote_schema_requires_url_unless_local():
    remote = RootConfig.model_json_schema()["$defs"]["Remote"]
    assert remote["if"] == {"properties": {"local": {"const": True}}, "required": ["local"]}
    assert remote["else"] == {"required": ["url"]}
    assert "unless `local: true`" in remote["properties"]["url"]["description"]

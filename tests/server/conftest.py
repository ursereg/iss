import shutil

import pytest
from srv_seed import build_seed


@pytest.fixture(scope="session")
def seed_template(tmp_path_factory):
    """The seeded folder (see srv_seed), built once; tests use a copy (`seeded`)."""
    root = tmp_path_factory.mktemp("seed") / "issues"
    build_seed(root)
    return root


@pytest.fixture
def seeded(tmp_path, seed_template, monkeypatch):
    root = tmp_path / "issues"
    shutil.copytree(seed_template, root, symlinks=True)
    monkeypatch.setenv("TOK", "secret")
    monkeypatch.setenv("ISS_ROOT", str(root))
    return root

from __future__ import annotations

import shutil
from dataclasses import dataclass, field
from pathlib import Path
from typing import TYPE_CHECKING

import pytest
from srv_seed import PORT, build_seed

if TYPE_CHECKING:
    from fastapi.testclient import TestClient

    from iss.server.context import ServerContext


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


@dataclass
class Srv:
    client: TestClient
    root: Path
    ctx: ServerContext
    events: list = field(default_factory=list)  # every Event published since the app started


def _serve(root: Path, static_dir: Path):
    pytest.importorskip("fastapi")
    from fastapi.testclient import TestClient

    from iss.server.app import create_app

    app = create_app(root, port=PORT, watch=False, check_at_start=False, static_dir=static_dir)
    # X-Iss: 1 as the frontend sends it on every API request (labels and boards need it)
    with TestClient(app, base_url=f"http://127.0.0.1:{PORT}", headers={"X-Iss": "1"}) as client:
        srv = Srv(client, root, app.state.ctx)
        unsubscribe = srv.ctx.bus.subscribe(srv.events.append)
        try:
            yield srv
        finally:
            unsubscribe()


@pytest.fixture
def srv(seeded, tmp_path):
    """The app over a copy of the seed, without watcher or start-up check, no frontend."""
    static = tmp_path / "static"
    static.mkdir()
    yield from _serve(seeded, static)


@pytest.fixture
def srv_net(local_env, tmp_path):
    """The app over the live-fake folder (`local_env`) after one issue on `a` and a pull: for
    tests that talk to GitLab (sync, labels, boards, conflicts). The fakes come from `local_env`."""
    from iss import remote_ops

    root, a, _b = local_env
    a.add_issue("group/api", "Fix login", "Login fails on Mondays.", labels=["backend", "status::doing"])
    remote_ops.sync(root, push=False)
    static = tmp_path / "static"
    static.mkdir()
    yield from _serve(root, static)

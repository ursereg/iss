import os

# the fake GitLab listens on localhost: never send it through a proxy
os.environ["NO_PROXY"] = "127.0.0.1,localhost"
os.environ["no_proxy"] = "127.0.0.1,localhost"

import pytest
from fake_gitlab import FakeGitLab

from iss.cli import main


@pytest.fixture
def env(tmp_path, monkeypatch):
    a, b = FakeGitLab(), FakeGitLab()
    root = tmp_path / "issues"
    main(["init", str(root)])
    (root / "iss.yaml").write_text(f"""
remotes:
  a: {{url: "{a.url}", new_labels: project, token_env: TOK, timeout: 3}}
  b: {{url: "{b.url}", new_labels: project, token_env: TOK, timeout: 3}}
  hidden: {{url: "http://127.0.0.1:1", token_env: TOK, timeout: 1}}
""")
    proj = root / "work" / "example"
    (proj / "project.yaml").write_text("repos:\n  api: a:group/api\n  infra: b:ops/infra\n")
    (root / "work" / "second").mkdir()
    (root / "work" / "second" / "project.yaml").write_text("repos:\n  vpn: hidden:hidden/repo\n")
    monkeypatch.setenv("TOK", "secret")
    monkeypatch.setenv("ISS_ROOT", str(root))
    yield root, a, b
    a.stop()
    b.stop()


@pytest.fixture
def local_env(env):
    """`env` plus a local remote `me` (username max) and the repo work/mgmt/mgmt on it."""
    root, a, b = env
    with (root / "iss.yaml").open("a") as f:
        f.write("  me: {local: true, username: max}\n")
    (root / "work" / "mgmt").mkdir()
    (root / "work" / "mgmt" / "project.yaml").write_text("repos:\n  mgmt: me:mgmt\n")
    yield root, a, b

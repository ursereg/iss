"""The folder the server tests run on, built once per session, and small helpers.

Addresses in the seed:
- API1   open, column doing, tag backend, one comment by bob; in TODO.md under Now
- API2   title edited locally, not pushed
- INFRA1 closed
- DRAFT  new issue, not yet in GitLab
- MGMT1  local, tag ops, priority 2; in TODO.md under Now
- MGMT2  local
TODO.md also has the plain task "call bob #phone" under Later. The GitLab remotes `a` and `b`
point at a refused port, so no test on a copy reaches a fake.
"""

import re
import time
from collections.abc import Callable
from pathlib import Path

import pytest
from fake_gitlab import FakeGitLab

from iss import ops, remote_ops, todo
from iss.cli import main

API1 = "a:group/api#1"
API2 = "a:group/api#2"
INFRA1 = "b:ops/infra#1"
DRAFT = "a:group/api#new-draft-idea"
MGMT1 = "me:mgmt#1"
MGMT2 = "me:mgmt#2"

REFUSED_URL = "http://127.0.0.1:1"
PORT = 8777  # the port the test apps think they serve on (Host and Origin checks)


def wait_until(cond: Callable[[], object], timeout: float = 5.0, step: float = 0.02) -> object:
    """The first truthy value of `cond()`, polled every `step` seconds; AssertionError on timeout."""
    end = time.monotonic() + timeout
    while True:
        v = cond()
        if v:
            return v
        if time.monotonic() >= end:
            raise AssertionError(f"condition not met within {timeout}s")
        time.sleep(step)


def _layout(root: Path, a: FakeGitLab, b: FakeGitLab) -> None:
    """The `env` + `local_env` layout of tests/conftest.py."""
    main(["init", str(root)])
    (root / "iss.yaml").write_text(f"""
remotes:
  a: {{url: "{a.url}", new_labels: project, token_env: TOK, timeout: 3}}
  b: {{url: "{b.url}", new_labels: project, token_env: TOK, timeout: 3}}
  hidden: {{url: "http://127.0.0.1:1", token_env: TOK, timeout: 1}}
  me: {{local: true, username: max}}
""")
    proj = root / "work" / "example"
    (proj / "project.yaml").write_text("repos:\n  api: a:group/api\n  infra: b:ops/infra\n")
    (root / "work" / "second").mkdir()
    (root / "work" / "second" / "project.yaml").write_text("repos:\n  vpn: hidden:hidden/repo\n")
    (root / "work" / "mgmt").mkdir()
    (root / "work" / "mgmt" / "project.yaml").write_text("repos:\n  mgmt: me:mgmt\n")


def build_seed(root: Path) -> None:
    a, b = FakeGitLab(), FakeGitLab()
    try:
        with pytest.MonkeyPatch.context() as mp:
            mp.setenv("TOK", "secret")
            _layout(root, a, b)
            a.add_issue("group/api", "Fix login", "Login fails on Mondays.", labels=["backend", "status::doing"])
            a.comment("group/api", 1, "Seen it too.", author="bob")
            a.add_issue("group/api", "Add metrics", labels=["status::todo"])
            b.add_issue("ops/infra", "Rotate certs", labels=["status::done"], state="closed")
            remote_ops.sync(root, push=False)
            ops.edit_issue(root, API2, {"title": "Add metrics endpoint"})
            assert ops.new_issue(root, "work/example/api", "Draft idea").address == DRAFT
            assert ops.new_issue(root, "work/mgmt/mgmt", "Review on-call #ops !!").address == MGMT1
            assert ops.new_issue(root, "work/mgmt/mgmt", "Plan budget").address == MGMT2
            ops.refresh(root)
            todo.todo_add_heading(root, "Now")
            todo.todo_add_heading(root, "Later")
            todo.todo_add(root, API1, "Now")
            todo.todo_add(root, MGMT1, "Now")
            todo.todo_add_task(root, "call bob #phone", "Later")
    finally:
        a.stop()
        b.stop()
    cfg = root / "iss.yaml"
    text = cfg.read_text()
    for fake in (a, b):
        text = text.replace(fake.url, REFUSED_URL)
    cfg.write_text(text)
    assert not re.search(r"127\.0\.0\.1:(?!1\b)\d+", text)

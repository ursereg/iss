import importlib.util
import re
import subprocess
import sys

from srv_seed import API2, MGMT1

from iss import ops
from iss.config import Root
from iss.lists import item_at
from iss.todo import todo_read


def test_missing_web_deps_lists_absent(monkeypatch):
    from iss import server

    real = importlib.util.find_spec
    monkeypatch.setattr(importlib.util, "find_spec", lambda name, *a: None if name == "watchfiles" else real(name, *a))
    assert server.missing_web_deps() == ["watchfiles"]


def test_cli_does_not_import_web_stack():
    code = (
        "import iss.cli, sys; "
        "print(sorted(m for m in ('fastapi','uvicorn','watchfiles','starlette') if m in sys.modules))"
    )
    out = subprocess.run([sys.executable, "-c", code], capture_output=True, text=True, check=True)
    assert out.stdout.strip() == "[]"


def test_seed_has_expected_issues(seeded):
    st = todo_read(seeded)
    assert [t.heading for t in st.lines if t.kind == "heading"] == ["Now", "Later"]
    root = Root(seeded)
    r = root.resolve(API2)
    assert r.key is not None
    it = item_at(root, root.dir / r.key)
    assert it is not None
    assert ops.unpushed_fields(root, it) == ["title"]
    m = root.resolve(MGMT1)
    assert m.key is not None and (root.dir / m.key).exists()
    urls = re.findall(r"url:\s*\"?([^\",}\s]+)", (seeded / "iss.yaml").read_text())
    assert urls and set(urls) == {"http://127.0.0.1:1"}

"""`iss serve` against a real uvicorn server on 127.0.0.1 (a free port): binding, the live event
stream, the one-server-per-folder lock and the port check."""

from __future__ import annotations

import json
import socket
import threading
from collections.abc import Iterator
from dataclasses import dataclass, field
from pathlib import Path

import pytest

pytest.importorskip("fastapi")

import httpx2
import uvicorn
from helpers import fm_edit, issue_file
from srv_seed import API1, wait_until
from starlette.testclient import TestClient

from iss.errors import UserError
from iss.server.app import create_app
from iss.server.run import build_config, serve, server_lock


def _free_port() -> int:
    with socket.socket() as s:
        s.bind(("127.0.0.1", 0))
        return s.getsockname()[1]


@dataclass
class Live:
    server: uvicorn.Server
    root: Path
    url: str


@pytest.fixture
def live(seeded, tmp_path) -> Iterator[Live]:
    port = _free_port()
    static = tmp_path / "static"
    static.mkdir()
    app = create_app(
        seeded, port=port, watch=True, debounce_ms=30, check_at_start=False, static_dir=static, heartbeat=0.1
    )
    server = uvicorn.Server(build_config(app, port))
    thread = threading.Thread(target=server.run, name="iss-live-test", daemon=True)
    thread.start()
    try:
        wait_until(lambda: server.started or not thread.is_alive())
        assert server.started, "the server did not start"
        yield Live(server, seeded, f"http://127.0.0.1:{port}")
    finally:
        server.should_exit = True
        thread.join(5)
        assert not thread.is_alive()


@dataclass
class Stream:
    """The `/api/events` stream read in a thread: parsed events land in `events`."""

    url: str
    events: list[tuple[str, dict]] = field(default_factory=list)
    stop: threading.Event = field(default_factory=threading.Event)
    error: list[BaseException] = field(default_factory=list)

    def run(self) -> None:
        try:
            with httpx2.stream("GET", self.url + "/api/events", timeout=5) as r:
                assert r.status_code == 200
                kind = None
                for line in r.iter_lines():
                    if self.stop.is_set():
                        return
                    if line.startswith("event: "):
                        kind = line[len("event: ") :]
                    elif line.startswith("data: ") and kind is not None:
                        self.events.append((kind, json.loads(line[len("data: ") :])))
                        kind = None
        except BaseException as e:  # reported by the test
            if not self.stop.is_set():
                self.error.append(e)

    def of(self, kind: str) -> list[dict]:
        return [d for k, d in self.events if k == kind]


@pytest.fixture
def stream(live) -> Iterator[Stream]:
    s = Stream(live.url)
    t = threading.Thread(target=s.run, name="iss-live-stream", daemon=True)
    t.start()
    wait_until(lambda: s.events or s.error)
    assert not s.error, s.error
    try:
        yield s
    finally:
        s.stop.set()  # the heartbeat (0.1 s) wakes the reader, which then closes the stream
        t.join(5)


def _titles(issue_events: list[dict]) -> set[str]:
    return {s["title"] for ev in issue_events for s in ev["changed"]}


def _files(root: Path) -> dict[Path, tuple[int, int, bytes]]:
    return {p: (p.stat().st_mtime_ns, p.stat().st_size, p.read_bytes()) for p in root.rglob("*") if p.is_file()}


def test_live_binds_loopback_only(live):
    assert live.server.servers[0].sockets[0].getsockname()[0] == "127.0.0.1"
    assert httpx2.get(live.url + "/api/state").status_code == 200


def test_live_stream_gets_own_edit(live, stream):
    assert stream.events[0][0] == "hello"
    revision = httpx2.get(live.url + "/api/issue", params={"address": API1}).json()["revision"]
    result: list[httpx2.Response] = []

    def edit() -> None:
        body = {"address": API1, "revision": revision, "changes": {"title": "Edited live"}}
        result.append(httpx2.post(live.url + "/api/issue/edit", json=body, timeout=5))

    t = threading.Thread(target=edit)
    t.start()
    wait_until(lambda: "Edited live" in _titles(stream.of("issues")))
    t.join(5)
    assert result and result[0].status_code == 200, result and result[0].text


def test_live_hand_edit_reaches_stream(live, stream):
    path = issue_file(live.root, "api", 1)
    before = _files(live.root)
    fm_edit(path, title="Edited by hand")
    wait_until(lambda: "Edited by hand" in _titles(stream.of("issues")))
    after = _files(live.root)
    assert after.keys() == before.keys()
    assert [p for p in before if before[p] != after[p]] == [path]


def test_server_lock_one_per_folder(seeded):
    with server_lock(seeded, 1), pytest.raises(UserError, match="pid"), server_lock(seeded, 2):
        pass
    with server_lock(seeded, 3):  # released on exit
        pass


def test_port_in_use(seeded):
    with socket.socket() as s:
        s.bind(("127.0.0.1", 0))
        s.listen()
        with pytest.raises(UserError, match="in use"):
            serve(seeded, s.getsockname()[1])


def test_server_lock_kept_out_of_git(tmp_path):
    with server_lock(tmp_path, 1):
        assert (tmp_path / ".sync" / ".gitignore").read_text() == "lock\n"
        assert json.loads((tmp_path / ".sync" / "serve" / "lock").read_text())["url"] == "http://127.0.0.1:1"


def test_host_not_loopback_is_bound_and_answers_on_a_published_port(seeded):
    """`--host 0.0.0.0` in a container: the browser asks for localhost:<another port>."""
    from iss.server import run as run_mod

    seen = {}

    class FakeServer:
        def __init__(self, config):
            seen["config"] = config

        def run(self):
            pass

    with socket.socket() as s:
        s.bind(("127.0.0.1", 0))
        port = s.getsockname()[1]
    with pytest.MonkeyPatch.context() as mp:
        mp.setattr(run_mod.uvicorn, "Server", FakeServer)
        serve(seeded, port, host="0.0.0.0")
    config = seen["config"]
    assert config.host == "0.0.0.0"
    with TestClient(config.app, base_url="http://localhost:10042") as client:
        assert client.get("/api/state").status_code == 200
    with TestClient(config.app, base_url="http://evil.example:10042") as client:
        assert client.get("/api/state").status_code == 403


def test_default_host_refuses_a_published_port(seeded):
    app = create_app(seeded, port=8765, watch=False, check_at_start=False)
    with TestClient(app, base_url="http://localhost:10042") as client:
        assert client.get("/api/state").status_code == 403


def test_host_that_cannot_be_bound_is_named(seeded):
    with pytest.raises(UserError, match=r"cannot listen on 192\.0\.2\.1"):
        serve(seeded, 8765, host="192.0.2.1")


def test_cli_passes_host(seeded, monkeypatch):
    from iss.cli import main
    from iss.server import run as run_mod

    calls = []
    monkeypatch.setattr(run_mod, "serve", lambda root, **kw: calls.append(kw))
    monkeypatch.chdir(seeded)
    assert main(["serve", "--host", "0.0.0.0"]) == 0
    assert main(["serve"]) == 0
    assert [c["host"] for c in calls] == ["0.0.0.0", "127.0.0.1"]

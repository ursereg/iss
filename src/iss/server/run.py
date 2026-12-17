"""Running the server: the uvicorn config (loopback unless `--host`), one server per issues folder,
`serve()`."""

from __future__ import annotations

import errno
import fcntl
import ipaddress
import json
import os
import socket
import threading
import time
import webbrowser
from collections.abc import Generator, Sequence
from contextlib import contextmanager
from pathlib import Path

import uvicorn
from fastapi import FastAPI

from iss.config import SYNC_DIR
from iss.errors import UserError
from iss.server import DEFAULT_PORT
from iss.server.app import create_app
from iss.server.security import check_dev_origin
from iss.server.static import FRONTEND_MISSING, STATIC_DIR, frontend_present

HOST = "127.0.0.1"
OPEN_TIMEOUT = 30.0


def build_config(app: FastAPI, port: int, host: str = HOST) -> uvicorn.Config:
    # a short graceful timeout: open event streams must not hold Ctrl+C up
    return uvicorn.Config(app, host=host, port=port, log_level="warning", timeout_graceful_shutdown=2)


def _ip(host: str) -> ipaddress.IPv4Address | ipaddress.IPv6Address | None:
    try:
        return ipaddress.ip_address(host)
    except ValueError:
        return None


def is_loopback(host: str) -> bool:
    ip = _ip(host)
    return host == "localhost" if ip is None else ip.is_loopback


def _url(host: str, port: int) -> str:
    return f"http://[{host}]:{port}" if ":" in host else f"http://{host}:{port}"


def _lock_path(root_dir: Path) -> Path:
    sync = root_dir / SYNC_DIR
    (sync / "serve").mkdir(parents=True, exist_ok=True)
    ignore = sync / ".gitignore"  # its pattern `lock` keeps serve/lock out of git (as in iss.lock)
    if not ignore.exists():
        ignore.write_text("lock\n", encoding="utf-8")
    return sync / "serve" / "lock"


@contextmanager
def server_lock(root_dir: Path, port: int, host: str = HOST) -> Generator[None]:
    """One `iss serve` per issues folder: an flock on `.sync/serve/lock`, which holds the running
    server's pid and URL. Another holder → UserError naming them."""
    path = _lock_path(root_dir)
    fd = os.open(path, os.O_RDWR | os.O_CREAT, 0o644)
    try:
        try:
            fcntl.flock(fd, fcntl.LOCK_EX | fcntl.LOCK_NB)
        except BlockingIOError:
            try:
                info = json.loads(path.read_text() or "{}")
            except (OSError, ValueError):
                info = {}
            url, pid = info.get("url", "?"), info.get("pid", "?")
            raise UserError(f"iss serve already runs for this folder ({url}, pid {pid})") from None
        os.ftruncate(fd, 0)
        os.write(fd, json.dumps({"pid": os.getpid(), "url": _url(host, port)}).encode())
        try:
            yield
        finally:
            os.ftruncate(fd, 0)
            fcntl.flock(fd, fcntl.LOCK_UN)
    finally:
        os.close(fd)


def _check_port(port: int, host: str = HOST) -> None:
    family = socket.AF_INET6 if ":" in host else socket.AF_INET
    with socket.socket(family, socket.SOCK_STREAM) as s:
        s.setsockopt(socket.SOL_SOCKET, socket.SO_REUSEADDR, 1)  # as uvicorn does
        try:
            s.bind((host, port))
        except OSError as e:
            if e.errno == errno.EADDRINUSE:
                raise UserError(f"port {port} is in use; pick another with --port") from None
            raise UserError(f"cannot listen on {host}, port {port}: {e.strerror or e}") from None


def _open_when_started(server: uvicorn.Server, url: str) -> None:
    end = time.monotonic() + OPEN_TIMEOUT
    while not server.started:
        if server.should_exit or time.monotonic() >= end:
            return
        time.sleep(0.05)
    webbrowser.open(url)


def serve(
    root_dir: Path,
    port: int = DEFAULT_PORT,
    open_browser: bool = False,
    allow_origins: Sequence[str] = (),
    host: str = HOST,
) -> None:
    """`host` other than loopback is for a container that publishes the port to the host's
    loopback: requests must still name 127.0.0.1 or localhost, on whatever port they come by."""
    origins = [check_dev_origin(o) for o in allow_origins]
    _check_port(port, host)
    url = _url(host, port)
    with server_lock(root_dir, port, host):
        print(f"iss serve: {url}  ({root_dir})", flush=True)
        if not frontend_present(STATIC_DIR):
            print(FRONTEND_MISSING, flush=True)
        app = create_app(root_dir, port=port, allow_origins=origins, any_port=not is_loopback(host))
        server = uvicorn.Server(build_config(app, port, host))
        if open_browser:
            ip = _ip(host)
            local = _url(HOST, port) if ip is not None and ip.is_unspecified else url
            threading.Thread(target=_open_when_started, args=(server, local), name="iss-open", daemon=True).start()
        server.run()

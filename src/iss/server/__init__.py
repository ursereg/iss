"""`iss serve`: the local web app's server. This module imports nothing from the web stack, so
`iss serve` can say what is missing before loading it."""

import importlib.util

DEFAULT_PORT = 8765
WEB_DEPS = ("fastapi", "uvicorn", "watchfiles")
INSTALL_HINT = "iss serve needs the web extra: uv tool install --reinstall '.[web]' (or: pip install 'iss[web]')"


def missing_web_deps() -> list[str]:
    """The web packages that are not installed."""
    return [name for name in WEB_DEPS if importlib.util.find_spec(name) is None]

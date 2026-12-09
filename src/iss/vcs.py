from __future__ import annotations

import shutil
import subprocess
from pathlib import Path

from iss.config import Root


def git(root: Root, *args, check=True):
    return subprocess.run(["git", "-C", str(root.dir), *args], capture_output=True, text=True, check=check)


def git_top(path: Path) -> Path | None:
    """The work tree `path` is in (its own or a parent's), or None."""
    if not shutil.which("git"):
        return None
    r = subprocess.run(["git", "-C", str(path), "rev-parse", "--show-toplevel"], capture_output=True, text=True)
    return Path(r.stdout.strip()).resolve() if r.returncode == 0 and r.stdout.strip() else None


def git_commit(root: Root, msg: str) -> str | None:
    """Commit what changed under the iss root, and only that: in an enclosing repo (e.g. notes),
    anything the user staged elsewhere stays staged and out of this commit.
    Returns why nothing was committed when git refused (None when fine or there's no repo)."""
    if git_top(root.dir) is None:
        return None
    if git(root, "check-ignore", "-q", str(root.dir), check=False).returncode == 0:
        return "the issues folder is ignored by the enclosing repo"
    try:
        git(root, "add", "-A", "--", ".")
        if git(root, "diff", "--cached", "--quiet", "--", ".", check=False).returncode == 0:
            return None
        ident = (
            []
            if git(root, "config", "user.name", check=False).stdout.strip()
            else ["-c", "user.name=iss", "-c", "user.email=iss@localhost"]
        )
        git(root, *ident, "commit", "-q", "-m", msg, "--", ".")
    except subprocess.CalledProcessError as e:
        return "; ".join(l for l in (e.stderr or e.stdout or str(e)).strip().splitlines() if l) or str(e)
    return None

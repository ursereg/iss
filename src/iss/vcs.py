from __future__ import annotations

import shutil
import subprocess

from iss.config import Root


def git(root: Root, *args, check=True):
    return subprocess.run(["git", "-C", str(root.dir), *args], capture_output=True, text=True, check=check)


def git_commit(root: Root, msg: str):
    if not (root.dir / ".git").exists() or not shutil.which("git"):
        return
    git(root, "add", "-A")
    if git(root, "diff", "--cached", "--quiet", check=False).returncode == 0:
        return
    ident = (
        []
        if git(root, "config", "user.name", check=False).stdout.strip()
        else ["-c", "user.name=iss", "-c", "user.email=iss@localhost"]
    )
    git(root, *ident, "commit", "-q", "-m", msg)

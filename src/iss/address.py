"""Issue addresses: `<remote>:<path>#<iid>` (design 1.2).

`#new-<stem after "new-">` names an issue not yet created in GitLab; the suffix
`@<workspace>/<project>/<repo name>` is added only when that `remote:path` is mapped more
than once. The file-path key (`root.key(path)`) stays the internal key; addresses are for
the API, the log and people."""

from __future__ import annotations

import re
from collections.abc import Mapping
from dataclasses import dataclass, field
from pathlib import Path, PurePosixPath
from typing import TYPE_CHECKING
from urllib.parse import urlsplit

if TYPE_CHECKING:
    from iss.config import Repo, Root
    from iss.lists import Item

AMBIGUOUS = "fits several repos; use one of the addresses with @"
_URL_TAIL = re.compile(r"(?P<path>.+?)/-/(?:issues|work_items)/(?P<iid>\d+)/?")
_IDENT = re.compile(r"\d+|new-.+")


@dataclass
class Resolved:
    key: str | None
    address: str | None
    candidates: list[str] = field(default_factory=list)
    problem: str | None = None


def all_repos(root: Root) -> list[Repo]:
    return [r for ws in root.workspaces.values() for r in ws.repos]


def mapped_more_than_once(root: Root) -> dict[str, list[Repo]]:
    """ref -> its non-catch-all repos, only refs mapped two or more times."""
    by_ref: dict[str, list[Repo]] = {}
    for r in all_repos(root):
        if not r.catchall:
            by_ref.setdefault(r.ref, []).append(r)
    return {ref: rs for ref, rs in by_ref.items() if len(rs) > 1}


def repo_address(root: Root, repo: Repo, ident: int | str) -> str:
    addr = f"{repo.ref}#{ident}"
    if not repo.catchall and repo.ref in mapped_more_than_once(root):
        addr += f"@{repo.key}"
    return addr


def _ident_of_stem(stem: str) -> str | None:
    m = re.match(r"\d+", stem)
    if m:
        return str(int(m.group()))
    if stem.startswith("new-"):
        return stem
    return None


def _item_ident(it: Item) -> str:
    iid = it.meta.get("iid")
    if iid not in (None, ""):
        return str(int(iid))
    return "new-" + it.path.stem.removeprefix("new-")


def key_address(root: Root, key: str, iid: int | None = None) -> str | None:
    """Address of the issue with this file-path key; the file need not exist (renames, deletes)."""
    p = PurePosixPath(key)
    folder = p.parent.as_posix()
    repo = next((r for r in all_repos(root) if r.key == folder), None)
    if repo is None:
        return None
    ident = str(iid) if iid is not None else _ident_of_stem(p.stem)
    if ident is None:
        return None
    return repo_address(root, repo, ident)


def address_renames(root: Root, renames: Mapping[str, str]) -> dict[str, str]:
    """File-path key renames (old -> new) as address renames, those whose address changes."""
    out = {}
    for old, new in renames.items():
        a, b = key_address(root, old), key_address(root, new)
        if a is not None and b is not None and a != b:
            out[a] = b
    return out


def item_address(root: Root, it: Item) -> str:
    return repo_address(root, it.repo, _item_ident(it))


def short_ref(root: Root, it: Item) -> str:
    """`api#12`; `<project>/api#12` when another repo has the same name (the repo key if that clashes too)."""
    repo = it.repo
    others = [r for r in all_repos(root) if r.key != repo.key]
    if not any(r.name == repo.name for r in others):
        name = repo.name
    elif not any((r.project, r.name) == (repo.project, repo.name) for r in others):
        name = f"{repo.project}/{repo.name}"
    else:
        name = repo.key
    return f"{name}#{_item_ident(it)}"


def _matching(items: Mapping[str, Item], repos: list[Repo], ident: str) -> list[Item]:
    keys = {r.key for r in repos}
    out = []
    for it in items.values():
        if it.repo.key in keys and _item_ident(it) == ident:
            out.append(it)
    return out


def _from_items(root: Root, found: list[Item], text: str) -> Resolved:
    if len(found) == 1:
        return Resolved(found[0].key, item_address(root, found[0]))
    if found:
        return Resolved(None, None, sorted(item_address(root, it) for it in found), AMBIGUOUS)
    return Resolved(None, None, [], f"no issue {text}")


def _by_url(root: Root, text: str) -> tuple[list[Repo], str] | None:
    parts = urlsplit(text)
    bare = f"{parts.scheme}://{parts.netloc}{parts.path}"
    for name, rc in root.remotes.items():
        if rc.local or not rc.url:
            continue
        base = rc.url.rstrip("/") + "/"
        if not bare.startswith(base):
            continue
        m = _URL_TAIL.fullmatch(bare[len(base) :])
        if m:
            ref = f"{name}:{m['path']}"
            return [r for r in all_repos(root) if r.ref == ref], m["iid"]
    return None


def _by_address(root: Root, text: str) -> tuple[list[Repo], str] | None:
    head, sep, ident = text.rpartition("#")
    suffix = None
    if "@" in ident:
        ident, _, suffix = ident.partition("@")
    if not sep or not head or not _IDENT.fullmatch(ident):
        return None
    ident = str(int(ident)) if ident.isdigit() else ident
    repos = all_repos(root)
    remote, colon, path = head.partition(":")
    if colon and remote in root.remotes:
        found = [r for r in repos if r.remote == remote and r.path == path]
    elif not colon:  # short forms: name, project/name, repo key
        n = head.count("/")
        if n == 0:
            found = [r for r in repos if r.name == head and not r.catchall]
        elif n == 1:
            found = [r for r in repos if f"{r.project}/{r.name}" == head and not r.catchall]
        else:
            found = []
        found += [r for r in repos if r.key == head and r not in found]
    else:
        return [], ident
    if suffix is not None:
        found = [r for r in found if r.key == suffix]
    return found, ident


def _by_path(root: Root, text: str, items: Mapping[str, Item], cwd: Path | None) -> str | None:
    p = Path(text).expanduser()
    tries = [p] if p.is_absolute() else [*([cwd / p] if cwd is not None else []), root.dir / p]
    for t in tries:
        key = root.key(t)
        if key in items:
            return key
    return None


def resolve(root: Root, text: str, items: Mapping[str, Item], cwd: Path | None = None) -> Resolved:
    """The issue for an address, a short form, a file path or a GitLab issue URL."""
    text = text.strip()
    if re.match(r"https?://", text):
        hit = _by_url(root, text)
        if hit is not None:
            return _from_items(root, _matching(items, *hit), text)
        return Resolved(None, None, [], f"no issue {text}")
    key = _by_path(root, text, items, cwd)
    if key is not None:
        return Resolved(key, item_address(root, items[key]))
    hit = _by_address(root, text)
    if hit is None:
        return Resolved(None, None, [], f"no issue {text}")
    return _from_items(root, _matching(items, *hit), text)

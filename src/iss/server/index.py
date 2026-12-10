"""The in-memory index: every issue's summary, the TODO structure, pending list edits, the parsed
log and a full-text corpus, rebuilt from the files at start and rescanned by file signature.

It only reads (design 1.3): nothing here writes a byte anywhere in the folder. It is a view of
the files, never a second copy of the truth: whatever it holds can be rebuilt from them."""

from __future__ import annotations

import contextlib
import dataclasses
import hashlib
import threading
import time
from dataclasses import dataclass, field
from pathlib import Path
from typing import Literal

from iss.address import resolve
from iss.config import CONFIG, SYNC_DIR, Repo, Root
from iss.errors import Refused, UserError
from iss.issuefile import read_comments, read_local
from iss.lists import Item, in_conflict, item_at, resolve_link
from iss.oplog import LOG_FILE, OpEntry
from iss.report import Report
from iss.server.models import (
    IssueFull,
    IssueSummary,
    PendingView,
    Problem,
    SearchHit,
    SearchResponse,
    TodoView,
)
from iss.server.views import ItemFacts, config_view, issue_full, issue_summary, item_facts, report_view, todo_view
from iss.session import apply_external
from iss.todo import TodoStructure, parse_todo

RETRY_DELAY = 0.1
SNIPPET = 80

Sig = tuple[int, int, int] | None  # (st_ino, st_mtime_ns, st_size); None: missing
LogFilter = Literal["all", "unpushed", "sync", "issue"]

_SYNC_KINDS = {"sync-push", "sync-pull", "conflict", "skipped"}
_UNPUSHED_ORIGINS = {"app", "cli", "external"}
_UNPUSHED_KINDS = {"edit", "close", "bulk", "new", "undo"}


class ConfigBroken(UserError):
    """The config failed to load; the text is the error."""


class NotFound(Refused):
    """No issue (or several) for an address."""


@dataclass
class Changes:
    changed: list[IssueSummary] = field(default_factory=list)
    removed: list[tuple[str, str]] = field(default_factory=list)  # (address, key)
    lists: bool = False  # TODO structure or pending list edits
    config: bool = False
    log: list[OpEntry] = field(default_factory=list)  # new entries, oldest first

    @property
    def empty(self) -> bool:
        return not (self.changed or self.removed or self.lists or self.config or self.log)


@dataclass
class _File:
    """One `*.md` in a repo folder as last read: an issue, or an error."""

    sig: Sig
    base_sig: Sig
    repo: Repo
    item: Item | None = None
    facts: ItemFacts | None = None
    comments: str = ""  # the comment bodies, for search
    error: str | None = None
    dup: bool = False  # an error that depends on other files: read again on every scan


def _sig(path: Path) -> Sig:
    try:
        st = path.stat()
    except OSError:
        return None
    return (st.st_ino, st.st_mtime_ns, st.st_size)


def _base_path(root: Root, repo: Repo, item: Item | None) -> Path | None:
    if item is None or repo.local:
        return None
    iid = item.meta.get("iid")
    return None if iid in (None, "") else root.base_dir(repo) / f"{int(iid)}.json"


def _snippet(text: str, pos: int, length: int) -> str:
    start = max(0, pos - (SNIPPET - length) // 2)
    end = min(len(text), start + SNIPPET)
    start = max(0, end - SNIPPET)
    s = " ".join(text[start:end].split())
    return ("…" if start > 0 else "") + s + ("…" if end < len(text) else "")


class Index:
    def __init__(self, root_dir: Path):
        self.root_dir = root_dir
        self._lock = threading.RLock()
        self._root: Root | None = None
        self._config_error: str | None = None
        self._config_sig: dict[str, Sig] | None = None
        self._config_dump: dict | None = None
        self._files: dict[str, _File] = {}
        self._summaries: dict[str, IssueSummary] = {}
        self._todo_sig: Sig = None
        self._todo = TodoStructure([], "")
        self._todo_keys: dict[str, str | None] = {}  # issue key -> TODO heading (first line wins)
        self._lists_sig: dict[str, Sig] = {}  # BOARD.md files
        self._pending = PendingView(count=0, addresses=[], messages=[])
        self._log: list[OpEntry] = []
        self._log_offset = 0
        self._log_ino: int | None = None

    # ------------------------------------------------------------------ scanning

    def _config_sigs(self) -> dict[str, Sig]:
        d = self.root_dir
        paths = [d / CONFIG, d / SYNC_DIR / "state.json"]
        paths += sorted(d.glob("*/workspace.yaml")) + sorted(d.glob("*/*/project.yaml"))
        return {str(p): _sig(p) for p in paths}

    def load(self) -> Changes:
        """Full reload: the config again, then every file."""
        with self._lock:
            ch = Changes()
            self._config_sig = self._config_sigs()
            old_error = self._config_error
            root = None
            try:
                root = Root(self.root_dir)
            except Exception:
                time.sleep(RETRY_DELAY)  # a file read mid-write (state.json, an editor's save)
                self._config_sig = self._config_sigs()
                try:
                    root = Root(self.root_dir)
                except Exception as e:
                    self._config_error = str(e) or type(e).__name__
            if root is None:
                self._root = None
                ch.config = True
                ch.removed = [(s.address, s.key) for s in self._summaries.values()]
                ch.lists = bool(self._todo.lines or self._pending.count)
                self._files, self._summaries, self._todo_keys = {}, {}, {}
                self._todo, self._todo_sig, self._lists_sig = TodoStructure([], ""), None, {}
                self._pending = PendingView(count=0, addresses=[], messages=[])
                self._config_dump = None
                self._scan_log(ch)
                return ch
            self._root, self._config_error = root, None
            dump = config_view(root).model_dump()
            ch.config = old_error is not None or dump != self._config_dump
            self._config_dump = dump
            self._files = {}  # the Root's repos and workspaces are new objects: read everything again
            self._todo_sig, self._lists_sig = None, {}
            self._scan_files(ch, reload=True)
            self._scan_log(ch)
            return ch

    def scan(self, reload: bool = False) -> Changes:
        """Read what changed since the last scan; only real differences go into the result."""
        with self._lock:
            if reload or self._config_sig != self._config_sigs():
                return self.load()
            ch = Changes()
            if self._root is not None:
                self._scan_files(ch, reload=False)
            self._scan_log(ch)
            return ch

    def _scan_files(self, ch: Changes, reload: bool) -> None:
        root = self._root
        assert root is not None
        old_keys = {k for k, f in self._files.items() if f.item is not None}
        files: dict[str, _File] = {}
        local_changed = False
        for ws in root.workspaces.values():
            for repo in ws.repos:
                if not repo.dir.is_dir():
                    continue
                for p in sorted(repo.dir.glob("*.md")):
                    key = root.key(p)
                    sig = _sig(p)
                    if sig is None:  # gone since the glob
                        continue
                    prev = self._files.get(key)
                    if prev is not None and prev.sig == sig and prev.repo is repo and not prev.dup:
                        bp = _base_path(root, repo, prev.item)
                        if (_sig(bp) if bp else None) == prev.base_sig:
                            files[key] = prev
                            continue
                    files[key] = self._read(root, repo, p, sig)
                    local_changed |= repo.local
        for key in self._dupes(files):
            f = files[key]
            assert f.item is not None
            error = f"{f.item.path.name}: duplicate iid {f.item.meta.get('iid')}"
            files[key] = dataclasses.replace(f, item=None, facts=None, error=error, dup=True)
        local_changed |= any(f.repo.local for k, f in self._files.items() if k not in files)
        self._files = files
        items = self._items()
        keys_changed = set(items) != old_keys

        todo_path = self.root_dir / "TODO.md"
        todo_sig = _sig(todo_path)
        todo_changed = reload or todo_sig != self._todo_sig or keys_changed
        if todo_changed:
            self._todo_sig = todo_sig
            old_rev = self._todo.revision, [(tl.text, tl.key) for tl in self._todo.lines]
            self._read_todo(root, items, todo_path)
            new_rev = self._todo.revision, [(tl.text, tl.key) for tl in self._todo.lines]
            ch.lists |= old_rev != new_rev

        lists_sig = {str(ws.dir / "BOARD.md"): _sig(ws.dir / "BOARD.md") for ws in root.workspaces.values()}
        boards_changed = lists_sig != self._lists_sig
        self._lists_sig = lists_sig

        summaries = self._build_summaries(root, items)
        for key, s in summaries.items():
            if self._summaries.get(key) != s:
                ch.changed.append(s)
        for key, s in self._summaries.items():
            if key not in summaries:
                ch.removed.append((s.address, key))
        self._summaries = summaries

        if reload or todo_changed or boards_changed or local_changed or keys_changed:
            pending = self._compute_pending(root)
            if pending is not None and pending != self._pending:
                self._pending = pending
                ch.lists = True

    def _read(self, root: Root, repo: Repo, p: Path, sig: Sig) -> _File:
        """Parse one issue file; anything that goes wrong (half-written, vanished) is its error."""
        L = read_local(p, repo.ws)
        if L.rec is None:
            return _File(sig, None, repo, error=L.error or f"{p.name}: can't read the issue file")
        it = Item(root.key(p), p, repo, dict(L.rec), dict(L.meta), in_conflict(repo, L))
        bp = _base_path(root, repo, it)
        base_sig = _sig(bp) if bp else None
        try:
            facts = item_facts(root, it)
            comments = "\n\n".join(c["body"] for c in read_comments(p))
        except Exception as e:
            return _File(sig, None, repo, error=f"{p.name}: {e}")
        return _File(sig, base_sig, repo, it, facts, comments)

    @staticmethod
    def _dupes(files: dict[str, _File]) -> list[str]:
        """Per repo, the keys of files whose iid an earlier file (by name) already has."""
        seen: dict[tuple[str, int], str] = {}
        out: list[str] = []
        for key in sorted(files):
            it = files[key].item
            if it is None or it.meta.get("iid") in (None, ""):
                continue
            k = (it.repo.key, int(it.meta["iid"]))
            if k in seen:
                out.append(key)
            else:
                seen[k] = key
        return out

    def _items(self) -> dict[str, Item]:
        return {k: f.item for k, f in self._files.items() if f.item is not None}

    def _read_todo(self, root: Root, items: dict[str, Item], path: Path) -> None:
        try:
            data = path.read_bytes()
        except OSError:
            self._todo, self._todo_keys = TodoStructure([], ""), {}
            return
        lines = parse_todo(data.decode("utf-8", errors="replace"))
        heads: dict[str, str | None] = {}
        for tl in lines:
            if tl.kind == "issue" and tl.parsed is not None:
                key, _ = resolve_link(root, root.dir, tl.parsed["link"], items)
                if key is not None:
                    tl.key, tl.address = key, root.address_of(items[key])
                    heads.setdefault(key, tl.heading)
        self._todo = TodoStructure(lines, hashlib.sha256(data).hexdigest()[:16])
        self._todo_keys = heads

    def _build_summaries(self, root: Root, items: dict[str, Item]) -> dict[str, IssueSummary]:
        bubbles = set(root.state.bubbles)
        out = {}
        for key in sorted(items):
            it = items[key]
            facts = self._files[key].facts
            assert facts is not None
            cached = root.state.labels.get(it.repo.key)  # lists.warn_unknown_tags' rule
            unknown = [] if cached is None or it.repo.local else [t for t in it.rec["tags"] if t not in cached]
            out[key] = issue_summary(
                root,
                it,
                facts,
                todo_heading=self._todo_keys.get(key),
                on_todo=key in self._todo_keys,
                bubble=key in bubbles,
                unknown_tags=unknown,
            )
        return out

    def _compute_pending(self, root: Root) -> PendingView | None:
        """What the next writing operation would apply from outside (list edits, local files to
        number, local comments to file): a dry run on a separate Root, whose `ws.pending` must
        never reach this index's items. None if it could not be worked out now."""
        try:
            dry = Root(self.root_dir)
            rep = Report()
            apply_external(dry, rep, write=False)
        except Exception:
            self._lists_sig = {}  # try again on the next scan
            return None
        keys: set[str] = set()
        for ws in dry.workspaces.values():
            keys |= {root.key(p) for p in ws.pending}
        for key, f in self._files.items():
            it = f.item
            if (
                it is not None
                and it.repo.local
                and f.facts is not None
                and (it.meta.get("iid") in (None, "") or f.facts.comment_waiting)
            ):
                keys.add(key)
        addresses = sorted({self._summaries[k].address for k in keys if k in self._summaries})
        return PendingView(count=len(addresses), addresses=addresses, messages=report_view(rep))

    def _scan_log(self, ch: Changes) -> None:
        path = self.root_dir / SYNC_DIR / LOG_FILE
        try:
            st = path.stat()
        except OSError:
            if self._log:
                self._log, self._log_offset, self._log_ino = [], 0, None
            return
        if st.st_ino != self._log_ino or st.st_size < self._log_offset:  # replaced or trimmed: read it all
            old_ids = {e.id for e in self._log}
            self._log, self._log_offset, self._log_ino = [], 0, st.st_ino
        else:
            old_ids = None
        if st.st_size == self._log_offset:
            return
        try:
            with path.open("rb") as f:
                f.seek(self._log_offset)
                data = f.read()
        except OSError:
            return
        end = data.rfind(b"\n") + 1  # an unterminated last line waits for the rest
        self._log_offset += end
        new = []
        for line in data[:end].splitlines():
            if not line.strip():
                continue
            try:
                new.append(OpEntry.model_validate_json(line))
            except ValueError:
                continue
        self._log.extend(new)
        ch.log.extend(e for e in new if old_ids is None or e.id not in old_ids)

    # ------------------------------------------------------------------ accessors

    @property
    def config_error(self) -> str | None:
        with self._lock:
            return self._config_error

    def root(self) -> Root:
        with self._lock:
            if self._root is None:
                raise ConfigBroken(self._config_error or "the config is not loaded")
            return self._root

    def summaries(self) -> list[IssueSummary]:
        with self._lock:
            return [s.model_copy(deep=True) for s in self._summaries.values()]

    def problems(self) -> list[Problem]:
        with self._lock:
            return [Problem(key=k, error=f.error) for k, f in sorted(self._files.items()) if f.error is not None]

    def find(self, address: str) -> Item:
        with self._lock:
            root = self.root()
            items = self._items()
            r = resolve(root, address, items)
            if r.key is None:
                msg = r.problem or f"no issue {address}"
                if r.candidates:
                    msg += ": " + ", ".join(r.candidates)
                raise NotFound(msg)
            it = items[r.key]
            return dataclasses.replace(it, rec=dict(it.rec), meta=dict(it.meta))

    def issue_full(self, address: str) -> IssueFull:
        """Read from disk now (design decision 22), so the revision matches the file's bytes."""
        with self._lock:
            root = self.root()
            found = self.find(address)
            it = item_at(root, found.path)
            if it is None:
                raise NotFound(f"{found.key}: can't read the issue file")
            prev = self._summaries.get(it.key)
            summary = issue_summary(
                root,
                it,
                item_facts(root, it),
                todo_heading=self._todo_keys.get(it.key),
                on_todo=it.key in self._todo_keys,
                bubble=it.key in set(root.state.bubbles),
                unknown_tags=list(prev.unknown_tags) if prev else [],
            )
            return issue_full(root, it, summary)

    def todo(self) -> TodoView:
        with self._lock:
            return todo_view(self._todo)

    def pending(self) -> PendingView:
        with self._lock:
            return self._pending.model_copy(deep=True)

    def search(self, q: str, limit: int = 200) -> SearchResponse:
        """Every word (case-insensitive) in the title, description or comments."""
        words = q.lower().split()
        if not words:
            return SearchResponse(hits=[], truncated=False)
        with self._lock:
            found: list[tuple[IssueSummary, SearchHit]] = []
            for key, s in self._summaries.items():
                f = self._files[key]
                assert f.item is not None
                texts = {"title": s.title, "description": f.item.rec["description"], "comments": f.comments}
                lower = {k: v.lower() for k, v in texts.items()}
                if not all(any(w in t for t in lower.values()) for w in words):
                    continue
                fields = [k for k, t in lower.items() if any(w in t for w in words)]
                snip = ""
                for name in ("description", "comments", "title"):
                    hits = [(i, len(w)) for w in words if (i := lower[name].find(w)) >= 0]
                    if hits:
                        pos, length = min(hits)
                        snip = _snippet(texts[name], pos, length)
                        break
                found.append((s, SearchHit(address=s.address, key=key, fields=fields, snippet=snip)))
        found.sort(key=lambda x: x[0].updated or "", reverse=True)
        found.sort(key=lambda x: x[0].closed)
        return SearchResponse(hits=[h for _, h in found[:limit]], truncated=len(found) > limit)

    def _matches(self, e: OpEntry, filter: LogFilter, address: str | None, by_key: dict[str, IssueSummary]) -> bool:
        if filter == "sync":
            return e.kind in _SYNC_KINDS
        if filter == "issue":
            if address is None:
                return False
            if address in e.addresses:
                return True
            key = next((s.key for s in by_key.values() if s.address == address), None)
            return key is not None and any(t.key == key for t in e.targets)
        if filter == "unpushed":
            if e.origin not in _UNPUSHED_ORIGINS or e.kind not in _UNPUSHED_KINDS:
                return False
            for t in e.targets:
                s = by_key.get(t.key)
                if s is None or s.local:
                    continue
                if set(s.unpushed) & set(t.fields) or (e.kind == "new" and s.new_issue):
                    return True
            return False
        return True

    def log(
        self,
        filter: LogFilter = "all",
        address: str | None = None,
        before: str | None = None,
        limit: int = 100,
    ) -> tuple[list[OpEntry], str | None]:
        """Entries newest first; the second value is the `before` of the next page (None at the end)."""
        with self._lock:
            entries = self._log[::-1]
            if before is not None:
                idx = next((i for i, e in enumerate(entries) if e.id == before), None)
                entries = [] if idx is None else entries[idx + 1 :]
            if filter == "issue" and address is not None and self._root is not None:
                with contextlib.suppress(NotFound):  # a short form too: match on the canonical address
                    address = self._root.address_of(self.find(address))
            out: list[OpEntry] = []
            more = False
            for e in entries:
                if not self._matches(e, filter, address, self._summaries):
                    continue
                if len(out) == limit:
                    more = True
                    break
                out.append(e.model_copy(deep=True))
            return out, (out[-1].id if more and out else None)

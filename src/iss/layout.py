"""Which folders iss owns: issue folders no repo maps to, and the generated .gitignore block."""

from __future__ import annotations

from pathlib import Path

from iss.config import Root, Workspace
from iss.report import Report
from iss.util import rel


def unmapped_dirs(ws: Workspace) -> list[Path]:
    """Folders under ws's project folders that hold *.md files but are no repo's folder
    (dropped from project.yaml, or a group repo that was archived or moved)."""
    mapped = {r.dir.resolve() for r in ws.repos}
    out = []
    for pfile in sorted(ws.dir.glob("*/project.yaml")):
        for d in sorted(p for p in pfile.parent.rglob("*") if p.is_dir()):
            if d.resolve() not in mapped and any(d.glob("*.md")):
                out.append(d)
    return out


def report_unmapped(root: Root, wss: list[Workspace], rep: Report) -> None:
    """Folders no repo maps to, and group repos skipped because their folder is taken."""
    for ws in wss:
        for c in ws.clashes:
            rep.add(ws.name, c, "warning")
        for d in unmapped_dirs(ws):
            rep.add(ws.name, f"{rel(d, ws.dir)}/: not mapped to any repo; not synced (move or delete it)", "warning")


BEGIN = "# >>> iss: generated, edits here are overwritten"
END = "# <<< iss"


def ignore_lines(root: Root) -> list[str]:
    """What `iss pull` rebuilds: issue folders, INDEX.md, .schema/, .sync/base/; and the operation
    log. Folders no repo maps to any more stay listed, so their issues don't enter git. Not catch-all
    folders: their issues aren't always fetched again. Not local repos' folders: nothing can rebuild
    them."""
    lines = {"/.schema/", "/.sync/base/", "/.sync/oplog.jsonl"}
    for ws in root.workspaces.values():
        for p in ws.projects:
            if (ws.dir / p / "project.yaml").exists():
                lines.add(f"/{rel(ws.dir / p / 'INDEX.md', root.dir)}")
        for r in ws.repos:
            if not r.catchall and not r.local:
                lines.add(f"/{rel(r.dir, root.dir)}/")
        for d in unmapped_dirs(ws):
            lines.add(f"/{rel(d, root.dir)}/")
    return sorted(lines)


def write_gitignore(root: Root) -> bool:
    """Keep the marked block of the root .gitignore in step with `ignore_synced` (removed when off).
    Text outside the markers is kept byte for byte. True if the file changed."""
    path = root.dir / ".gitignore"
    on = root.cfg.ignore_synced
    old = path.read_bytes().decode() if path.exists() else ""
    lines = old.splitlines(keepends=True)
    bare = [l.rstrip("\r\n") for l in lines]
    if bare.count(BEGIN) == 1 and bare.count(END) == 1 and bare.index(BEGIN) < bare.index(END):
        i, j = bare.index(BEGIN), bare.index(END)
        before, after = lines[:i], lines[j + 1 :]
    elif BEGIN in bare or END in bare:  # a marker lost or doubled: drop only the markers, keep every other line
        before, after = [l for l, b in zip(lines, bare, strict=True) if b not in (BEGIN, END)], []
    elif not on:
        return False
    else:
        before, after = lines, []
    nl = "\r\n" if "\r\n" in old else "\n"
    if before and not before[-1].endswith("\n"):
        before[-1] += nl
    block = [f"{l}{nl}" for l in (BEGIN, *ignore_lines(root), END)] if on else []
    new = "".join(before + block + after)
    if new == old:
        return False
    path.write_bytes(new.encode())
    return True

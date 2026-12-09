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
    for ws in wss:
        for d in unmapped_dirs(ws):
            rep.add(ws.name, f"{rel(d, ws.dir)}/: not mapped to any repo; not synced (move or delete it)")


BEGIN = "# >>> iss: generated, edits here are overwritten"
END = "# <<< iss"


def ignore_lines(root: Root) -> list[str]:
    """What `iss pull` rebuilds: issue folders, INDEX.md, .schema/, .sync/base/. Not catch-all
    folders: their issues aren't always fetched again."""
    lines = {"/.schema/", "/.sync/base/"}
    for ws in root.workspaces.values():
        for p in ws.projects:
            if (ws.dir / p / "project.yaml").exists():
                lines.add(f"/{rel(ws.dir / p / 'INDEX.md', root.dir)}")
        for r in ws.repos:
            if not r.catchall:
                lines.add(f"/{rel(r.dir, root.dir)}/")
    return sorted(lines)


def write_gitignore(root: Root) -> bool:
    """Keep the marked block of the root .gitignore in step with `ignore_synced` (removed when off).
    Lines outside the markers are never touched. True if the file changed."""
    path = root.dir / ".gitignore"
    old = path.read_text() if path.exists() else ""
    lines = old.splitlines()
    if BEGIN in lines and END in lines[lines.index(BEGIN) :]:
        i = lines.index(BEGIN)
        j = lines.index(END, i)
        before, after = lines[:i], lines[j + 1 :]
    else:
        before, after = lines, []
    block = [BEGIN, *ignore_lines(root), END] if root.cfg.ignore_synced else []
    new = "\n".join(before + block + after)
    new = new + "\n" if new else ""
    if new == old:
        return False
    path.write_text(new)
    return True

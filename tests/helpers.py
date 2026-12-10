from iss.cli import main
from iss.issuefile import update_frontmatter


def run(*args):
    assert main(list(args)) == 0


def issue_file(root, repo, iid):
    return next((root / "work" / "example" / repo).glob(f"{iid}-*.md"))


def fm_edit(path, **kw):
    update_frontmatter(path, kw)


def set_remote(root, name, extra):
    """Add YAML flow-map entries to a remote, e.g. set_remote(root, "a", 'username: me')."""
    cfg = root / "iss.yaml"
    lines = cfg.read_text().splitlines()
    for i, l in enumerate(lines):
        if l.startswith(f"  {name}: {{"):
            lines[i] = l[:-1] + f", {extra}}}"
    cfg.write_text("\n".join(lines) + "\n")


def todo_lines(root):
    return (root / "TODO.md").read_text().splitlines()


def section(root, heading):
    t = todo_lines(root)
    if heading not in t:
        return []
    out = []
    for l in t[t.index(heading) + 1 :]:
        if l.startswith("## "):
            break
        if l.strip():
            out.append(l)
    return out

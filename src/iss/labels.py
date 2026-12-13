from __future__ import annotations

from iss.config import LabelPolicy, Repo, Workspace
from iss.errors import ApiError
from iss.gitlab import GitLab
from iss.issuefile import IssueRecord
from iss.report import Report
from iss.state import LabelColor


class LabelGate:
    """Decides whether a push may add labels that don't exist yet (GitLab would silently
    create them at project level). Policy: refuse (default), project, group."""

    def __init__(self, gl: GitLab, repo: Repo, policy: LabelPolicy, rep: Report, dry: bool, push: bool = True):
        self.gl, self.repo, self.policy, self.rep, self.dry = gl, repo, policy, rep, dry
        self.known: set[str] | None = None
        # colours of the listed labels that have one; labels created during the run get theirs next sync
        self.colors: dict[str, LabelColor] = {}
        if gl.labels_unreadable:  # already reported for this remote
            return
        try:
            listed = gl.labels(repo.path)
            self.known = {l["name"] for l in listed}
            self.colors = {
                l["name"]: LabelColor(color=l["color"], text_color=l.get("text_color") or None)
                for l in listed
                if l.get("color")
            }
        except ApiError as e:
            if push and e.status not in (401, 403, 404):
                raise
            # pull never needs labels: whatever went wrong, it goes on without them
            if e.status in (401, 403):
                gl.labels_unreadable = True
                rep.add(
                    f"remote {gl.name}",
                    "can't read labels (token needs Label: Read); new labels not checked",
                    "warning",
                )
            elif e.status == 404:
                rep.add(
                    repo.key,
                    f"can't read labels: {repo.path} not found, or the token can't see it; new labels not checked",
                    "warning",
                )
            else:
                rep.add(repo.key, f"can't read labels ({e}); new labels not checked", "warning")

    def admit(self, names: set[str], what: str, address: str | None = None) -> bool:
        """`address`: the issue being pushed or created, set on the report lines."""
        if self.known is None:
            return True
        unknown = sorted(set(names) - self.known)
        if not unknown:
            return True
        lst, key, path = ", ".join(unknown), self.repo.key, self.repo.path
        if self.policy == "project":
            if not self.dry:
                self.known |= set(unknown)
            return True
        if self.policy == "group":
            group = path.rpartition("/")[0]
            if not group:
                self.rep.add(
                    key,
                    f"{what}: ✗ can't create group label {lst}: {path} isn't in a group; nothing pushed",
                    "refused",
                    address,
                )
                return False
            if self.dry:
                self.rep.add(key, f"{what}: would create group label {lst} in {group}", address=address)
                return True
            for n in unknown:
                try:
                    self.gl.create_group_label(group, n)
                except ApiError as e:
                    self.rep.add(
                        key,
                        f"{what}: ✗ couldn't create group label {n} in {group} ({e}); nothing pushed",
                        "refused",
                        address,
                    )
                    return False
                self.known.add(n)
                self.rep.add(key, f"created group label {n} in {group}", address=address)
            return True
        self.rep.add(
            key,
            f"{what}: ✗ label {lst} doesn't exist in {path} or its groups; nothing pushed. "
            "Create it in GitLab, fix the tag, or sync with --project-labels / --group-labels",
            "refused",
            address,
        )
        return False


def new_issue_labels(ws: Workspace, rec: IssueRecord) -> list[str]:
    labels = list(rec["tags"])
    if col := ws.columns.label[rec["column"]]:
        labels.append(col)
    if rec["priority"]:
        labels.append(ws.prio.label[rec["priority"]])
    return labels

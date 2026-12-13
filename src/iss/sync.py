from __future__ import annotations

import datetime as dt
import re
import shutil
from pathlib import Path

from iss.address import repo_address
from iss.config import CATCHALL, LabelPolicy, Repo, Root, Workspace, add_catchall
from iss.errors import ApiError
from iss.gitlab import GitLab, issue_ref
from iss.inbox import InboxEvent, Triggers
from iss.issuefile import Local, from_remote, load_base, load_locals, render_issue, save_base
from iss.labels import LabelGate, new_issue_labels
from iss.lists import all_items, todo_keys
from iss.merge import changed_fields, describe_payload, has_markers, merge, push_payload
from iss.report import Report
from iss.state import InboxRemoteState, RepoState, SeenIssue
from iss.util import slug, write_if_changed


def refresh_groups(root: Root, gl: GitLab, remote: str, wss: list[Workspace], rep: Report) -> None:
    """List the projects of every group of `remote` in wss, store the lists (state `groups`)
    and rebuild the workspaces' group repos from them."""
    for ws in wss:
        for g in ws.groups:
            if g.spec.remote != remote:
                continue
            where = f"{ws.name}/{g.project}"
            try:
                paths = gl.group_projects(g.spec.path)
            except ApiError as e:
                kept = "using its last listing" if g.ref in root.state.groups else "not mirrored until it can be listed"
                rep.add(where, f"✗ can't list group {g.ref} ({e}); {kept}", "warning")
                continue
            before = {r.path: r.name for r in ws.repos if r.group == g.ref}
            root.state.groups[g.ref] = paths
            root.apply_groups(ws)
            after = {r.path: r.name for r in ws.repos if r.group == g.ref}
            for p in sorted(set(after) - set(before)):
                rep.add(where, f"+ {after[p]} (new in group {g.ref})")
            for p in sorted(set(before) - set(after)):
                rep.add(where, f"- {before[p]} left group {g.ref} (archived or moved); folder kept")


def sync_repo(
    root: Root,
    gl: GitLab,
    repo: Repo,
    push: bool,
    dry: bool,
    rep: Report,
    renames: dict,
    held: frozenset = frozenset(),
    policy: LabelPolicy = "refuse",
    events: list | None = None,
    listing: dict | None = None,
    all_closed: bool = False,
):
    ws = repo.ws
    gate = LabelGate(gl, repo, policy, rep, dry, push)
    st = root.state.repos.setdefault(repo.key, RepoState())
    me = root.remotes[repo.remote].username
    marker = [me, repo.watch]  # a change of either is a fresh start for the inbox
    all_seen = root.state.inbox_seen
    seen: dict[str, SeenIssue]
    if st.inbox != marker:  # fresh start: forget what was seen, flood until a full pass
        seen = {}
        flooding = True
        if not dry:
            st.inbox, st.inbox_flood, all_seen[repo.key] = marker, True, seen
    else:
        flooding = st.inbox_flood
        seen = all_seen.setdefault(repo.key, {}) if not dry else dict(all_seen.get(repo.key, {}))
    if dry:
        seen = {k: v.model_copy(deep=True) for k, v in seen.items()}  # a dry run records nothing
    trig = Triggers(repo, me, flooding, seen, events if events is not None else [])
    last = st.last_sync
    locals_, new_locals, errors = load_locals(repo)
    for e in errors:
        m = re.match(r"(\d+)-", e)
        rep.add(
            repo.key, f"skipped (can't read) {e}", "warning", repo_address(root, repo, int(m.group(1))) if m else None
        )
    # issues whose file can't be read are left completely alone: writing GitLab's version
    # to that path would throw away whatever the user has in it
    unreadable = {int(m.group(1)) for e in errors if (m := re.match(r"(\d+)-", e))}
    bases = load_base(root, repo)

    fetched: dict[int, dict] = {}
    if listing is not None:  # catch-all repo: only the inbox finds, never the whole project
        fetched.update(listing)
    else:
        for js in gl.issues(repo.path, state="opened", **repo.query):
            fetched[js["iid"]] = js
        # Closed issues: the closed_days window, re-listed every time (a new comment doesn't change
        # updated_at, only user_notes_count), widened to the last sync if that's older.
        since = (dt.datetime.now(dt.UTC) - dt.timedelta(days=ws.closed_days)).isoformat()
        if last and last < since:
            since = last
        window = {} if all_closed else {"updated_after": since}
        for js in gl.issues(repo.path, state="closed", **window, **repo.query):
            fetched[js["iid"]] = js
    max_upd = max([js["updated_at"] for js in fetched.values()] + ([last] if last else []), default=None)

    for iid, L in locals_.items():
        if iid not in fetched and (iid not in bases or changed_fields(L.rec, bases[iid]) or L.new_comment):
            try:
                fetched[iid] = gl.issue(repo.path, iid)
            except ApiError as e:
                rep.add(
                    repo.key,
                    f"#{iid}: can't fetch from GitLab ({e}); left alone",
                    "warning",
                    repo_address(root, repo, iid),
                )

    for iid in sorted(set(fetched) - unreadable):
        sync_issue(root, gl, repo, fetched[iid], locals_.get(iid), bases.get(iid), push, dry, rep, gate, trig)

    for L in new_locals:
        new_addr = repo_address(root, repo, "new-" + L.path.stem.removeprefix("new-"))
        if root.key(L.path) in held:
            rep.add(repo.key, f"{L.path.name}: not created while its list copies disagree", "refused", new_addr)
            continue
        if not push:
            rep.add(repo.key, f"{L.path.name}: new, will be created on `iss sync`", address=new_addr)
            continue
        if not gate.admit(set(new_issue_labels(ws, L.rec)), L.path.name, new_addr):
            continue
        if dry:
            rep.add(repo.key, f"{L.path.name}: would create “{L.rec['title']}”", address=new_addr)
            continue
        create_issue(root, gl, repo, L, rep, renames)

    if gate.known is not None and not dry:
        root.state.labels[repo.key] = sorted(gate.known)  # after the loop: includes labels created here
        root.state.label_colors[repo.key] = gate.colors
    if not dry and max_upd:
        st.last_sync = max_upd
    if not dry:
        st.inbox_flood = False  # a full pass: the flood is over


def inbox_server(
    root: Root,
    gl: GitLab,
    rname: str,
    push: bool,
    dry: bool,
    rep: Report,
    renames: dict,
    held: frozenset,
    policy: LabelPolicy,
    events: list,
    synced: frozenset = frozenset(),
):
    """Server-wide inbox queries of one remote (assigned: server, watch_groups, mentions: server).
    Finds in repos that aren't mirrored are synced into catch-all repos of inbox_workspace."""
    rc = root.remotes[rname]
    ib, groups, me = rc.inbox, rc.watch_groups, rc.username
    if not (ib.assigned == "server" or ib.mentions == "server" or groups) or rc.inbox_workspace is None:
        return
    ws = root.workspaces[rc.inbox_workspace]
    rs = root.state.inbox_remote.setdefault(rname, InboxRemoteState())
    new_rs = InboxRemoteState()
    hits: dict[tuple[str, int], dict] = {}
    where = f"remote {rname}"
    mirrored = {r.path for w in root.workspaces.values() for r in w.repos if r.remote == rname and not r.catchall}

    def delivered(js) -> bool:
        """A find in a mirrored repo that wasn't synced this time can't reach TODO.md yet:
        not recorded as seen, so it fires on the next sync that includes its repo."""
        path = issue_ref(js)[0]
        return path not in mirrored or path in synced

    def found(js, reason, first):
        path, iid = issue_ref(js)
        hits[(path, iid)] = js
        events.append(InboxEvent(rname, path, iid, reason, first))

    def refused(e: ApiError, what: str, perm: str, trigger: str) -> bool:
        if e.status in (401, 403):
            rep.add(where, f"can't list {what} (token needs {perm}); {trigger}: using mirrored repos only", "warning")
            return True
        rep.add(where, f"✗ listing {what}: {e}", "warning")
        return True

    if ib.assigned == "server":
        if not me:
            rep.add(where, "inbox assigned: server needs username:; using mirrored repos only", "warning")
        else:
            try:
                lst = gl.assigned_issues()
            except ApiError as e:
                refused(e, "issues assigned to you server-wide", "user-level Work Item: Read", "assigned")
                lst = None
            if lst is not None:
                prev = rs.assigned
                for js in lst:
                    ref = js["references"]["full"]
                    hits[issue_ref(js)] = js
                    if prev is None or ref not in prev:
                        found(js, "assigned to you", prev is None)
                new_rs.assigned = [js["references"]["full"] for js in lst if delivered(js)]
    for g in groups:
        try:
            lst = gl.group_issues(g)
        except ApiError as e:
            refused(e, f"issues of group {g}", "Work Item: Read on the group", "watch_groups")
            continue
        prev = rs.groups.get(g)
        for js in lst:
            hits[issue_ref(js)] = js
            if prev is None or (
                js["references"]["full"] not in prev and (js.get("author") or {}).get("username") != me
            ):
                found(js, "new issue", prev is None)
        new_rs.groups[g] = [js["references"]["full"] for js in lst if delivered(js)]
    if ib.mentions == "server":
        try:
            todos = gl.todos()
        except ApiError as e:
            refused(e, "your GitLab to-dos", "Todo: Read", "mentions")
            todos = None
        if todos is not None:
            prev = rs.todos
            for t in todos:
                if prev is None or t["id"] not in prev:
                    found(t["target"], "mentioned you", prev is None)
            new_rs.todos = sorted({t["id"] for t in todos if delivered(t["target"])} | set(prev or []))

    # catch-all: this sync's finds, plus issues already stored there that TODO.md links to
    by_path: dict[str, dict[int, dict]] = {}
    for (path, iid), js in hits.items():
        if path not in mirrored:
            by_path.setdefault(path, {})[iid] = js
    items = all_items(root)
    for k, _ in todo_keys(root, items):
        it = items[k]
        if it.repo.catchall and it.repo.remote == rname and it.meta.get("iid"):
            by_path.setdefault(it.repo.path, {})
            if it.meta["iid"] not in by_path[it.repo.path]:
                try:
                    by_path[it.repo.path][it.meta["iid"]] = gl.issue(it.repo.path, it.meta["iid"])
                except ApiError as e:
                    rep.add(
                        it.repo.key,
                        f"#{it.meta['iid']}: can't fetch from GitLab ({e}); left alone",
                        "warning",
                        repo_address(root, it.repo, it.meta["iid"]),
                    )
    for path, listing in sorted(by_path.items()):
        repo = add_catchall(ws, rname, path)
        sync_repo(root, gl, repo, push, dry, rep, renames, held, policy, events, listing=listing)
        if not dry:
            paths = root.state.catchall.setdefault(rname, [])
            if path not in paths:
                paths.append(path)
    if not dry:
        # refused this time: keep what we knew
        if new_rs.assigned is None:
            new_rs.assigned = rs.assigned
        if new_rs.todos is None:
            new_rs.todos = rs.todos
        new_rs.groups = {**{g: v for g, v in rs.groups.items() if g in groups}, **new_rs.groups}
        root.state.inbox_remote[rname] = new_rs


def retire_catchall(root: Root, rep: Report, renames: dict, dry: bool, remotes: set):
    """A project whose inbox finds were kept in the catch-all folder is mirrored now: point
    TODO.md at the mirrored files and delete the old copies (only those without local changes)."""
    retired = [
        (root.workspaces[rc.inbox_workspace], rname, path, mrepo)
        for rname, rc in root.remotes.items()
        if rname in remotes and rc.inbox_workspace is not None
        for path in list(root.state.catchall.get(rname, []))
        if (
            mrepo := next(
                (
                    r
                    for w in root.workspaces.values()
                    for r in w.repos
                    if not r.catchall and r.remote == rname and r.path == path
                ),
                None,
            )
        )
    ]
    for ws, rname, path, mrepo in retired:
        old = Repo(ws, CATCHALL, path.rpartition("/")[2], rname, path, {}, catchall=True)
        locals_, _, errors = load_locals(old)
        bases = load_base(root, old)
        kept = [Path(e.split(":")[0]).name for e in errors]
        for iid, L in locals_.items():
            new_f = next(mrepo.dir.glob(f"{iid}-*.md"), None) if mrepo.dir.exists() else None
            if new_f is None:
                kept.append(L.path.name)
                continue
            renames[root.key(L.path)] = root.key(new_f)
            if iid in bases and not changed_fields(L.rec, bases[iid]) and not L.new_comment:
                if not dry:
                    L.path.unlink()
            else:
                kept.append(L.path.name)
        where = old.key
        if kept:
            rep.add(
                where,
                f"{path} is mirrored now as {mrepo.key}; kept {', '.join(sorted(kept))} here "
                "(local changes, or not found there): move what you need over, then delete this folder",
            )
            continue
        rep.add(
            where, f"{path} is mirrored now as {mrepo.key}; {'would move' if dry else 'moved'} its inbox copies there"
        )
        if not dry:
            shutil.rmtree(old.dir, ignore_errors=True)
            shutil.rmtree(root.base_dir(old), ignore_errors=True)
            root.state.catchall[rname].remove(path)
            root.state.bubbles = [renames.get(k, k) for k in root.state.bubbles]


def sync_issue(
    root, gl, repo, js, L: Local | None, B: dict | None, push, dry, rep, gate: LabelGate, trig: Triggers | None = None
):
    ws = repo.ws
    R = from_remote(js, ws)
    iid = R["meta"]["iid"]
    assert iid is not None  # an issue fetched from GitLab always has one
    where = repo.key
    addr = repo_address(root, repo, iid)
    # a new comment does not change updated_at on gitlab.com, so compare the count too
    if (
        B
        and B["meta"].get("updated") == R["meta"]["updated"]
        and B["meta"].get("notes_count") == R["meta"]["notes_count"]
    ):
        notes = B.get("notes", [])
    else:
        notes = gl.notes(repo.path, iid)
    if trig:
        trig.check(R, L, notes)
    path = L.path if L else repo.dir / f"{iid}-{slug(R['title'])}.md"
    n_new = len(notes) - len(B.get("notes", [])) if B else 0
    new_notes = f"{n_new} new comment{'s' if n_new != 1 else ''}" if n_new > 0 else ""
    several = [l for l in R["meta"]["labels_raw"] if l in ws.columns.labels]
    if len(several) > 1:
        rep.add(
            where,
            f"#{iid}: has {len(several)} board labels ({', '.join(several)}); treated as "
            f"“{R['column']}”, the others go when you next change its column",
            address=addr,
        )

    if L is None:
        if dry:
            rep.add(where, f"#{iid}: would download “{R['title']}”", address=addr)
            return
        write_if_changed(path, render_issue(R, R["meta"], repo, notes))
        save_base(root, repo, R, notes)
        if not B or changed_fields(R, B):
            rep.add(where, f"#{iid}: ↓ {'new' if not B else 'restored'} “{R['title']}”", address=addr)
        elif new_notes:
            rep.add(where, f"#{iid}: ↓ {new_notes}", address=addr)
        return

    lrec = L.rec
    assert lrec is not None  # load_locals only hands over files that parsed
    if L.conflict or has_markers(lrec["description"]):
        rep.add(
            where,
            f"#{iid}: ⚠ unresolved conflict in {path.name}; fix it and remove the `conflict:` key",
            "conflict",
            addr,
        )
        return

    base = B or {}
    merged, conflicts = merge(base, lrec, R)
    remote_changed = [f for f in changed_fields(R, base)] if B else []
    local_changed = changed_fields(lrec, B) if B else changed_fields(lrec, R)

    if conflicts:
        rep.add(
            where,
            f"#{iid}: ⚠ conflict in {', '.join(conflicts)}, edited on both sides; see {path.name}",
            "conflict",
            addr,
        )
        if not dry:
            write_if_changed(path, render_issue(merged, R["meta"], repo, notes, L.new_comment, conflicts))
            save_base(root, repo, R, notes)
        return

    data, est = push_payload(merged, R, ws)
    refused = False
    if push and (data or est or L.new_comment):
        adding = {l for l in data.get("add_labels", "").split(",") if l}
        refused = bool(adding) and not gate.admit(adding, f"#{iid}", addr)
    if push and not refused and (data or est or L.new_comment):
        what = describe_payload(data, est, merged)
        if L.new_comment:
            what = (what + ", " if what else "") + "comment"
        if dry:
            rep.add(where, f"#{iid}: would push {what}", address=addr)
            return
        if data:
            gl.update(repo.path, iid, data)
        if est:
            gl.set_estimate(repo.path, iid, merged["estimate"])
        if L.new_comment:
            gl.add_note(repo.path, iid, L.new_comment)
        R = from_remote(gl.issue(repo.path, iid), ws)
        notes = gl.notes(repo.path, iid)
        write_if_changed(path, render_issue(R, R["meta"], repo, notes))
        save_base(root, repo, R, notes)
        rep.add(where, f"#{iid}: ↑ {what}", address=addr)
        if remote_changed or new_notes:
            changed = [*remote_changed, new_notes] if new_notes else remote_changed
            rep.add(where, f"#{iid}: ↓ merged remote change in {', '.join(changed)}", address=addr)
        return

    down = remote_changed + ([new_notes] if new_notes else [])
    if dry:
        if down:
            rep.add(where, f"#{iid}: would merge remote change in {', '.join(down)}", address=addr)
        return
    meta = R["meta"].copy()
    write_if_changed(path, render_issue(merged, meta, repo, notes, L.new_comment))
    save_base(root, repo, R, notes)
    if down:
        rep.add(where, f"#{iid}: ↓ {', '.join(down)}", address=addr)
    if local_changed and not push and not refused:
        rep.add(where, f"#{iid}: local change in {', '.join(local_changed)} (push with `iss sync`)", address=addr)


def create_issue(root, gl, repo, L: Local, rep, renames):
    ws, rec = repo.ws, L.rec
    assert rec is not None  # load_locals only hands over files that parsed
    labels = new_issue_labels(ws, rec)
    data = {"title": rec["title"], "description": rec["description"], "labels": ",".join(labels)}
    if rec["due"]:
        data["due_date"] = rec["due"]
    js = gl.create(repo.path, data)
    iid = js["iid"]
    if rec["closed"]:
        gl.update(repo.path, iid, {"state_event": "close"})
    if rec["estimate"]:
        gl.set_estimate(repo.path, iid, rec["estimate"])
    if L.new_comment:
        gl.add_note(repo.path, iid, L.new_comment)
    R = from_remote(gl.issue(repo.path, iid), ws)
    notes = gl.notes(repo.path, iid)
    new_path = repo.dir / f"{iid}-{slug(R['title'])}.md"
    write_if_changed(new_path, render_issue(R, R["meta"], repo, notes))
    save_base(root, repo, R, notes)
    if new_path != L.path:
        renames[root.key(L.path)] = root.key(new_path)
        L.path.unlink()
    rep.add(
        repo.key,
        f"#{iid}: ↑ created “{R['title']}” ({L.path.name} → {new_path.name})",
        address=repo_address(root, repo, iid),
    )

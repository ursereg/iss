from __future__ import annotations

import os
import re
import subprocess
from urllib.parse import quote

import requests

from iss.config import Remote
from iss.errors import ApiError, Unreachable
from iss.util import fmt_dur, norm_text


def token_env_name(remote: str) -> str:
    """The variable that overrides a remote's token: ISS_TOKEN_NSF for `nsf`, ISS_TOKEN_MY_WORK
    for `my-work`. With `_FILE` added: the path of a file that holds the token."""
    return "ISS_TOKEN_" + re.sub(r"[^A-Za-z0-9]", "_", remote).upper()


def token_override(remote: str) -> str | None:
    """The remote's token from the environment (it wins over iss.yaml), or None when unset."""
    name = token_env_name(remote)
    value, path = os.environ.get(name), os.environ.get(f"{name}_FILE")
    if value and path:
        raise ApiError(f"use only one of {name} and {name}_FILE")
    if value:
        return value
    if not path:
        return None
    try:
        with open(path, encoding="utf-8") as f:
            token = f.read().strip()
    except (OSError, UnicodeDecodeError) as e:
        raise ApiError(f"{name}_FILE: cannot read {path}: {e.__class__.__name__}: {e}") from None
    if not token:
        raise ApiError(f"{name}_FILE: {path} is empty")
    return token


class GitLab:
    def __init__(self, name: str, cfg: Remote):
        self.name = name
        assert cfg.url is not None, f"remote {name} is local: it has no server"
        self.url = cfg.url.rstrip("/")
        self.timeout = cfg.timeout
        self.cfg = cfg
        self.readonly = cfg.readonly
        self.labels_unreadable = False  # set once the token turned out not to read labels
        self.s = requests.Session()
        self._token: str | None = None

    def token(self) -> str:
        if self._token is None:
            c = self.cfg
            override = token_override(self.name)
            if override is not None:
                self._token = override
            elif c.token_env:
                self._token = os.environ.get(c.token_env) or ""
                if not self._token:
                    raise ApiError(f"environment variable {c.token_env} is not set")
            elif c.token_cmd:
                r = subprocess.run(c.token_cmd, shell=True, capture_output=True, text=True)
                if r.returncode:
                    raise ApiError(f"token_cmd failed: {r.stderr.strip()}")
                self._token = r.stdout.strip().splitlines()[0] if r.stdout.strip() else ""
            else:
                self._token = c.token or ""
        return self._token

    def req(self, method, path, **kw):
        if self.readonly and method != "GET":
            raise ApiError(f"{self.name}: read-only remote, refusing {method} {path}")
        url = f"{self.url}/api/v4{path}"
        try:
            r = self.s.request(method, url, timeout=self.timeout, headers={"PRIVATE-TOKEN": self.token()}, **kw)
        except requests.RequestException as e:
            raise Unreachable(f"{self.name}: {e.__class__.__name__}: {e}") from None
        if r.status_code >= 400:
            raise ApiError(f"{self.name}: {method} {path} -> {r.status_code} {r.text[:200]}", r.status_code)
        return r

    @staticmethod
    def pid(path):
        return quote(path, safe="")

    def check(self):
        """Reachable and token accepted. A 403 still proves both: fine-grained tokens
        often can't read /version (it needs the instance-level Metadata permission)."""
        try:
            return self.req("GET", "/version").json()
        except ApiError as e:
            if e.status == 403:
                return {"version": "? (token can't read /version; that's fine)"}
            raise

    def pages(self, path, params):
        params = dict(params, per_page=100, page=1)
        while True:
            r = self.req("GET", path, params=params)
            yield from r.json()
            nxt = r.headers.get("X-Next-Page")
            if not nxt:
                return
            params["page"] = int(nxt)

    def issues(self, proj, **params):
        return list(self.pages(f"/projects/{self.pid(proj)}/issues", params))

    def group_projects(self, group: str) -> list[str]:
        """Paths of the group's projects with issues on, subgroups included, archived ones left out."""
        found = self.pages(
            f"/groups/{self.pid(group)}/projects",
            {"include_subgroups": "true", "archived": "false", "with_issues_enabled": "true"},
        )
        return sorted(p["path_with_namespace"] for p in found)

    def issue(self, proj, iid):
        return self.req("GET", f"/projects/{self.pid(proj)}/issues/{iid}").json()

    def update(self, proj, iid, data):
        return self.req("PUT", f"/projects/{self.pid(proj)}/issues/{iid}", json=data).json()

    def create(self, proj, data):
        return self.req("POST", f"/projects/{self.pid(proj)}/issues", json=data).json()

    def set_estimate(self, proj, iid, secs):
        base = f"/projects/{self.pid(proj)}/issues/{iid}"
        if secs:
            self.req("POST", f"{base}/time_estimate", json={"duration": fmt_dur(secs)})
        else:
            self.req("POST", f"{base}/reset_time_estimate")

    def notes(self, proj, iid):
        out = self.pages(f"/projects/{self.pid(proj)}/issues/{iid}/notes", {"sort": "asc", "order_by": "created_at"})
        return [
            {
                "id": n["id"],
                "author": (n.get("author") or {}).get("username", "?"),
                "created": n.get("created_at", ""),
                "body": norm_text(n.get("body")),
            }
            for n in out
            if not n.get("system")
        ]

    def add_note(self, proj, iid, body):
        self.req("POST", f"/projects/{self.pid(proj)}/issues/{iid}/notes", json={"body": body})

    def labels(self, proj):
        """Labels the project can use: its own and its ancestor groups' (is_project_label tells)."""
        return list(self.pages(f"/projects/{self.pid(proj)}/labels", {"include_ancestor_groups": "true"}))

    def create_group_label(self, group, name):
        return self.req("POST", f"/groups/{self.pid(group)}/labels", json={"name": name, "color": "#6699cc"}).json()

    def assigned_issues(self):
        return list(self.pages("/issues", {"scope": "assigned_to_me", "state": "opened"}))

    def group_issues(self, group):
        return list(self.pages(f"/groups/{self.pid(group)}/issues", {"state": "opened", "include_subgroups": "true"}))

    def todos(self):
        """Pending to-dos that mention the user on an issue."""
        return [
            t
            for t in self.pages("/todos", {"state": "pending"})
            if t.get("target_type") == "Issue" and t.get("action_name") in ("mentioned", "directly_addressed")
        ]

    def boards(self, path):
        """Boards of a group, or of a project if `path` is not a group."""
        try:
            return "group", self.req("GET", f"/groups/{self.pid(path)}/boards").json()
        except ApiError as e:
            if "-> 404" not in str(e):
                raise
        return "project", self.req("GET", f"/projects/{self.pid(path)}/boards").json()


def issue_ref(js: dict) -> tuple[str, int]:
    """(project path, iid) of an issue from a cross-project listing."""
    path, _, iid = js["references"]["full"].rpartition("#")
    return path, int(iid)

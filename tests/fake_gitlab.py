"""Minimal in-memory GitLab REST API (just the endpoints iss uses), for tests."""

import datetime as dt
import json
import re
import threading
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from urllib.parse import parse_qs, unquote, urlsplit

TOKEN = "secret"


class FakeGitLab:
    def __init__(self):
        self.projects = {}  # path -> {"issues": {iid: dict}, "notes": {iid: [..]}, "next": int}
        self.clock = dt.datetime(2026, 12, 1, 9, 0, tzinfo=dt.UTC)
        self.note_id = 1000
        self.calls = []
        self.version_forbidden = False  # like a fine-grained token without Metadata
        self.boards = {}  # ("groups"|"projects", path) -> [board]
        self.labels: dict[tuple[str, str], set[str]] = {}  # ("groups"|"projects", path) -> names
        self.label_colors: dict[tuple[str, str, str], dict] = {}  # (kind, path, name) -> {color, text_color}
        self.labels_forbidden = False  # 403 on listing labels (token without Label: Read)
        self.group_labels_forbidden = False  # 403 on creating group labels
        self.labels_broken = False  # 500 on listing labels
        self.labels_missing = False  # 404 on listing labels (project the token can't see)
        self.todos: list[dict] = []  # the token owner's ("me") GitLab to-do list
        self.todos_forbidden = False  # 403 on /todos (token without Todo: Read)
        self.assigned_forbidden = False  # 403 on /issues (no user-level Work Item: Read)
        self.lock = threading.Lock()
        handler = type("H", (Handler,), {"gl": self})
        self.server = ThreadingHTTPServer(("127.0.0.1", 0), handler)
        self.url = f"http://127.0.0.1:{self.server.server_port}"
        threading.Thread(target=self.server.serve_forever, daemon=True).start()

    def stop(self):
        self.server.shutdown()
        self.server.server_close()

    def tick(self):
        self.clock += dt.timedelta(seconds=1)
        return self.clock.strftime("%Y-%m-%dT%H:%M:%S.000Z")

    def project(self, path):
        return self.projects.setdefault(path, {"issues": {}, "notes": {}, "next": 1, "archived": False})

    def add_project(self, path):
        return self.project(path)

    def archive(self, path):
        self.project(path)["archived"] = True

    def add_label(self, kind, path, name, color=None, text_color=None):
        self.labels.setdefault((kind, path), set()).add(name)
        if color is not None:
            self.label_colors[(kind, path, name)] = {"color": color, "text_color": text_color}

    def listed_label(self, kind, path, name, is_project_label):
        """A label as the listing shows it: colours only for labels added with one; for a
        project, its own label's colour wins over a group's (like `known`)."""
        out = {"name": name, "is_project_label": is_project_label}
        if kind == "projects":
            parts = path.split("/")
            owners = [("groups", "/".join(parts[:n])) for n in range(1, len(parts))] + [("projects", path)]
            owners = [o for o in owners if name in self.labels.get(o, ())]
            owner = owners[-1] if owners else None
        else:
            owner = (kind, path)
        if owner and (c := self.label_colors.get((*owner, name))):
            out.update(c)
        return out

    def known(self, path):
        """Labels a project can use: its own (True) and its ancestor groups' (False)."""
        out = {}
        parts = path.split("/")
        for n in range(1, len(parts)):
            for name in self.labels.get(("groups", "/".join(parts[:n])), ()):
                out[name] = False
        for name in self.labels.get(("projects", path), ()):
            out[name] = True
        return out

    def autocreate(self, path, labels):
        # like gitlab.com: a label put on an issue that doesn't exist becomes a project label
        for name in labels:
            if name not in self.known(path):
                self.add_label("projects", path, name)

    # helpers for tests (simulate someone else working in GitLab)
    def add_issue(self, path, title, description="", labels=(), state="opened", due=None, estimate=0):
        p = self.project(path)
        iid = p["next"]
        p["next"] += 1
        p["issues"][iid] = {
            "iid": iid,
            "title": title,
            "description": description,
            "state": state,
            "labels": sorted(labels),
            "due_date": due,
            "updated_at": self.tick(),
            "web_url": f"{self.url}/{path}/-/issues/{iid}",
            "author": {"username": "alice"},
            "assignees": [],
            "milestone": None,
            "time_stats": {"time_estimate": estimate},
            "user_notes_count": 0,
            "references": {"full": f"{path}#{iid}"},
        }
        p["notes"][iid] = []
        self.autocreate(path, labels)
        return p["issues"][iid]

    def edit(self, path, iid, **kw):
        i = self.project(path)["issues"][iid]
        i.update(kw)
        i["updated_at"] = self.tick()
        return i

    def comment(self, path, iid, body, author="bob"):
        p = self.project(path)
        self.note_id += 1
        p["notes"][iid].append(
            {
                "id": self.note_id,
                "body": body,
                "author": {"username": author},
                "created_at": self.tick(),
                "system": False,
            }
        )
        p["issues"][iid]["user_notes_count"] += 1  # like gitlab.com: updated_at does NOT change

    def issue(self, path, iid):
        return self.project(path)["issues"][iid]

    def assign(self, path, iid, *users):
        i = self.issue(path, iid)
        i["assignees"] = [{"username": u} for u in users]
        i["updated_at"] = self.tick()

    def add_todo(self, path, iid, action="mentioned"):
        self.note_id += 1
        self.todos.append(
            {
                "id": self.note_id,
                "action_name": action,
                "target_type": "Issue",
                "state": "pending",
                "target": self.issue(path, iid),
            }
        )

    def listing(self, items, q):
        items = sorted(items, key=lambda i: i["references"]["full"])
        st = q.get("state", "all")
        if st != "all":
            items = [i for i in items if i["state"] == st]
        per, page = int(q.get("per_page", 20)), int(q.get("page", 1))
        chunk = items[(page - 1) * per : page * per]
        nxt = str(page + 1) if page * per < len(items) else ""
        return chunk, nxt


class Handler(BaseHTTPRequestHandler):
    gl: FakeGitLab

    def log_message(self, format, *args):
        pass

    def send(self, code, obj, headers=None):
        body = json.dumps(obj).encode()
        self.send_response(code)
        self.send_header("Content-Type", "application/json")
        for k, v in (headers or {}).items():
            self.send_header(k, v)
        self.send_header("Content-Length", str(len(body)))
        self.end_headers()
        self.wfile.write(body)

    def body(self):
        n = int(self.headers.get("Content-Length") or 0)
        return json.loads(self.rfile.read(n) or b"{}") if n else {}

    def route(self, method):
        gl = self.gl
        if self.headers.get("PRIVATE-TOKEN") != TOKEN:
            return self.send(401, {"message": "401 Unauthorized"})
        u = urlsplit(self.path)
        q = {k: v[0] for k, v in parse_qs(u.query).items()}
        parts = u.path.split("/")[3:]  # after /api/v4
        gl.calls.append((method, u.path, q))
        with gl.lock:
            if parts == ["version"]:
                if gl.version_forbidden:
                    return self.send(403, {"message": "403 Forbidden"})
                return self.send(200, {"version": "17.0.0-fake"})
            if len(parts) == 3 and parts[2] == "boards":
                key = (parts[0], unquote(parts[1]))
                if key not in gl.boards:
                    return self.send(404, {"message": "404 Group Not Found"})
                return self.send(200, gl.boards[key])
            if len(parts) == 3 and parts[2] == "labels":
                kind, path = parts[0], unquote(parts[1])
                if method == "GET":
                    if gl.labels_forbidden:
                        return self.send(403, {"message": "403 Forbidden"})
                    if gl.labels_missing:
                        return self.send(404, {"message": "404 Project Not Found"})
                    if gl.labels_broken:
                        return self.send(500, {"message": "500 Internal Server Error"})
                    if kind == "projects":
                        found = gl.known(path)
                    else:
                        found = {n: False for n in gl.labels.get(("groups", path), ())}
                    return self.send(
                        200,
                        [gl.listed_label(kind, path, n, v) for n, v in sorted(found.items())],
                        {"X-Next-Page": ""},
                    )
                if method == "POST" and kind == "groups":
                    if gl.group_labels_forbidden:
                        return self.send(403, {"message": "403 Forbidden"})
                    name = self.body()["name"]
                    if name in gl.labels.get(("groups", path), ()):
                        return self.send(409, {"message": "Label already exists"})
                    gl.add_label("groups", path, name)
                    return self.send(201, {"name": name, "is_project_label": False})
                return self.send(404, {"message": "404"})
            if parts == ["issues"] and method == "GET":
                if gl.assigned_forbidden:
                    return self.send(403, {"message": "403 Forbidden"})
                items = [i for pr in gl.projects.values() for i in pr["issues"].values()]
                if q.get("scope") == "assigned_to_me":
                    items = [i for i in items if any(a["username"] == "me" for a in i["assignees"])]
                chunk, nxt = gl.listing(items, q)
                return self.send(200, chunk, {"X-Next-Page": nxt})
            if len(parts) == 3 and parts[0] == "groups" and parts[2] == "issues" and method == "GET":
                g = unquote(parts[1])
                sub = q.get("include_subgroups") == "true"
                items = [
                    i
                    for path, pr in gl.projects.items()
                    if path.rpartition("/")[0] == g or (sub and path.startswith(g + "/"))
                    for i in pr["issues"].values()
                ]
                chunk, nxt = gl.listing(items, q)
                return self.send(200, chunk, {"X-Next-Page": nxt})
            if len(parts) == 3 and parts[0] == "groups" and parts[2] == "projects" and method == "GET":
                g = unquote(parts[1]).lower()  # GitLab finds groups whatever the case
                sub = q.get("include_subgroups") == "true"
                found = [
                    {"path_with_namespace": path, "archived": pr["archived"]}
                    for path, pr in sorted(gl.projects.items())
                    if path.rpartition("/")[0] == g or (sub and path.startswith(g + "/"))
                ]
                if q.get("archived") == "false":
                    found = [f for f in found if not f["archived"]]
                per, page = int(q.get("per_page", 20)), int(q.get("page", 1))
                nxt = str(page + 1) if page * per < len(found) else ""
                return self.send(200, found[(page - 1) * per : page * per], {"X-Next-Page": nxt})
            if parts == ["todos"] and method == "GET":
                if gl.todos_forbidden:
                    return self.send(403, {"message": "403 Forbidden"})
                items = [t for t in gl.todos if t["state"] == q.get("state", t["state"])]
                return self.send(200, items, {"X-Next-Page": ""})
            if len(parts) < 3 or parts[0] != "projects" or parts[2] != "issues":
                return self.send(404, {"message": "404"})
            proj = gl.project(unquote(parts[1]))
            rest = parts[3:]
            if not rest and method == "GET":
                items = sorted(proj["issues"].values(), key=lambda i: i["iid"])
                st = q.get("state", "all")
                if st != "all":
                    items = [i for i in items if i["state"] == st]
                if "updated_after" in q:
                    ua = q["updated_after"]
                    items = [i for i in items if norm(i["updated_at"]) >= norm(ua)]
                if "labels" in q:
                    want = set(q["labels"].split(","))
                    items = [i for i in items if want <= set(i["labels"])]
                per, page = int(q.get("per_page", 20)), int(q.get("page", 1))
                chunk = items[(page - 1) * per : page * per]
                nxt = str(page + 1) if page * per < len(items) else ""
                return self.send(200, chunk, {"X-Next-Page": nxt})
            if not rest and method == "POST":
                b = self.body()
                labels = b.get("labels") or []
                if isinstance(labels, str):
                    labels = [l for l in labels.split(",") if l]
                i = gl.add_issue(
                    unquote(parts[1]), b["title"], b.get("description") or "", labels, due=b.get("due_date") or None
                )
                i["author"] = {"username": "me"}
                return self.send(201, i)
            iid = int(rest[0])
            if iid not in proj["issues"]:
                return self.send(404, {"message": "404 Issue Not Found"})
            i = proj["issues"][iid]
            if len(rest) == 1 and method == "GET":
                return self.send(200, i)
            if len(rest) == 1 and method == "PUT":
                b = self.body()
                for k in ("title", "description"):
                    if k in b:
                        i[k] = b[k]
                if "due_date" in b:
                    i["due_date"] = b["due_date"] or None
                if b.get("state_event") == "close":
                    i["state"] = "closed"
                if b.get("state_event") == "reopen":
                    i["state"] = "opened"
                labels = set(i["labels"])
                if "labels" in b:
                    labels = {l for l in b["labels"].split(",") if l}
                labels |= {l for l in b.get("add_labels", "").split(",") if l}
                labels -= {l for l in b.get("remove_labels", "").split(",") if l}
                i["labels"] = sorted(labels)
                gl.autocreate(unquote(parts[1]), labels)
                i["updated_at"] = gl.tick()
                return self.send(200, i)
            if rest[1:] == ["time_estimate"] and method == "POST":
                d = self.body().get("duration") or q.get("duration")
                secs = sum(
                    int(n) * {"h": 3600, "m": 60, "d": 28800, "w": 144000}[u]
                    for n, u in re.findall(r"(\d+)([wdhm])", str(d))
                )
                i["time_stats"]["time_estimate"] = secs
                i["updated_at"] = gl.tick()
                return self.send(201, i["time_stats"])
            if rest[1:] == ["reset_time_estimate"] and method == "POST":
                i["time_stats"]["time_estimate"] = 0
                i["updated_at"] = gl.tick()
                return self.send(200, i["time_stats"])
            if rest[1:] == ["notes"] and method == "GET":
                return self.send(200, proj["notes"][iid], {"X-Next-Page": ""})
            if rest[1:] == ["notes"] and method == "POST":
                gl.note_id += 1
                n = {
                    "id": gl.note_id,
                    "body": self.body()["body"],
                    "author": {"username": "me"},
                    "created_at": gl.tick(),
                    "system": False,
                }
                proj["notes"][iid].append(n)
                i["user_notes_count"] += 1
                return self.send(201, n)
            return self.send(404, {"message": "404"})

    def do_GET(self):
        self.route("GET")

    def do_POST(self):
        self.route("POST")

    def do_PUT(self):
        self.route("PUT")


def norm(ts):
    return dt.datetime.fromisoformat(ts.replace("Z", "+00:00"))

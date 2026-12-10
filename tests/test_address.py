from helpers import issue_file, run

from iss.address import key_address, short_ref
from iss.config import Root
from iss.lists import all_items


def pulled(env, title="Thing"):
    root, a, _ = env
    a.add_issue("group/api", title)
    run("pull", "-r", "a")
    return root, a


def item(root: Root, key: str):
    return all_items(root)[key]


def test_address_of_issue_and_new_issue(env):
    root, _ = pulled(env)
    r = Root(root)
    key = r.key(issue_file(root, "api", 1))
    assert r.address_of(item(r, key)) == "a:group/api#1"
    run("new", "work/example/api", "Write docs")
    r = Root(root)
    assert r.address_of(item(r, "work/example/api/new-write-docs.md")) == "a:group/api#new-write-docs"
    assert short_ref(r, item(r, "work/example/api/new-write-docs.md")) == "api#new-write-docs"
    assert r.resolve("a:group/api#new-write-docs").key == "work/example/api/new-write-docs.md"


def test_local_address(local_env):
    root, _, _ = local_env
    d = root / "work" / "mgmt" / "mgmt"
    d.mkdir(parents=True)
    (d / "2-x.md").write_text("---\niid: 2\ntitle: x\n---\nbody\n")
    r = Root(root)
    assert r.address_of(item(r, "work/mgmt/mgmt/2-x.md")) == "me:mgmt#2"
    assert r.resolve("me:mgmt#2").key == "work/mgmt/mgmt/2-x.md"
    assert r.resolve("mgmt#2").key == "work/mgmt/mgmt/2-x.md"


def test_address_suffix_only_when_mapped_twice(env):
    root, _ = pulled(env)
    (root / "work" / "other").mkdir()
    (root / "work" / "other" / "project.yaml").write_text("repos:\n  api2: a:group/api\n")
    run("pull", "-r", "a")
    r = Root(root)
    assert list(r.mapped_more_than_once()) == ["a:group/api"]
    k1 = r.key(issue_file(root, "api", 1))
    k2 = r.key(next((root / "work" / "other" / "api2").glob("1-*.md")))
    assert r.address_of(item(r, k1)) == "a:group/api#1@work/example/api"
    assert r.address_of(item(r, k2)) == "a:group/api#1@work/other/api2"
    res = r.resolve("a:group/api#1")
    assert res.key is None
    assert sorted(res.candidates) == ["a:group/api#1@work/example/api", "a:group/api#1@work/other/api2"]
    assert res.problem == "fits several repos; use one of the addresses with @"
    res = r.resolve("a:group/api#1@work/other/api2")
    assert res.key == k2
    assert res.address == "a:group/api#1@work/other/api2"
    # b's repo is mapped once: no suffix
    assert "b:ops/infra" not in r.mapped_more_than_once()


def test_resolve_short_path_and_url(env):
    root, a = pulled(env)
    r = Root(root)
    path = issue_file(root, "api", 1)
    key = r.key(path)
    assert key == "work/example/api/1-thing.md"
    for text in [
        "a:group/api#1",
        "api#1",
        "example/api#1",
        "work/example/api#1",
        "work/example/api/1-thing.md",
        str(path),
        f"{a.url}/group/api/-/issues/1",
        f"{a.url}/group/api/-/work_items/1?x=1",
        f"{a.url}/group/api/-/issues/1#note_3",
    ]:
        res = r.resolve(text)
        assert (res.key, res.address, res.problem) == (key, "a:group/api#1", None), text
    assert r.resolve("1-thing.md", cwd=path.parent).key == key
    assert r.resolve("api/1-thing.md", cwd=root / "work" / "example").key == key


def test_short_form_ambiguous_names(env):
    root, _ = pulled(env)
    (root / "work" / "other").mkdir()
    (root / "work" / "other" / "project.yaml").write_text("repos:\n  api: b:other/api\n")
    _, _, b = env
    b.add_issue("other/api", "Other")
    run("pull")
    r = Root(root)
    key = r.key(issue_file(root, "api", 1))
    assert short_ref(r, item(r, key)) == "example/api#1"
    res = r.resolve("api#1")
    assert res.key is None
    assert sorted(res.candidates) == ["a:group/api#1", "b:other/api#1"]
    assert r.resolve("other/api#1").key == "work/other/api/1-other.md"


def test_resolve_unknown(env):
    root, a = pulled(env)
    r = Root(root)
    for text in ["a:group/api#99", "nosuch#1", "zz:group/api#1", "work/example/api/9-x.md", f"{a.url}/x/-/issues/1"]:
        res = r.resolve(text)
        assert (res.key, res.address, res.candidates) == (None, None, [])
        assert res.problem == f"no issue {text}"


def test_key_address_of_missing_file(env):
    root, _ = pulled(env)
    r = Root(root)
    assert key_address(r, "work/example/api/new-gone.md") == "a:group/api#new-gone"
    assert key_address(r, "work/example/api/7-gone.md") == "a:group/api#7"
    assert key_address(r, "work/example/api/new-gone.md", iid=8) == "a:group/api#8"
    assert key_address(r, "work/nowhere/x/1-a.md") is None

import getpass

import pytest
from pydantic import ValidationError

from iss.config import ProjectConfig, RepoSpec, Root, WorkspaceConfig
from iss.errors import UserError


def make_root(tmp_path, iss_yaml, project="repos:\n  api: work:group/api\n"):
    tmp_path.mkdir(exist_ok=True)
    (tmp_path / "iss.yaml").write_text(iss_yaml)
    (tmp_path / "w" / "p").mkdir(parents=True)
    (tmp_path / "w" / "workspace.yaml").write_text("")
    (tmp_path / "w" / "p" / "project.yaml").write_text(project)
    return Root(tmp_path)


def test_valid_config_loads(tmp_path):
    root = make_root(tmp_path, "remotes:\n  work: {url: http://x, token_env: T}\n")
    assert root.remotes["work"].timeout == 10 and root.remotes["work"].new_labels == "refuse"
    assert root.workspaces["w"].repos[0].ref == "work:group/api"


def test_remote_unknown_key_refused(tmp_path):
    with pytest.raises(UserError, match=r"iss\.yaml: remotes\.work\.inbox_worksapce"):
        make_root(tmp_path, "remotes:\n  work: {url: http://x, inbox_worksapce: w}\n")


def test_remote_two_token_sources_refused(tmp_path):
    with pytest.raises(UserError, match="only one of token_env, token_cmd, token"):
        make_root(tmp_path, "remotes:\n  work: {url: http://x, token_env: T, token_cmd: pass}\n")


def test_remote_yaml_bool_name(tmp_path):
    with pytest.raises(UserError, match="non-string"):
        make_root(tmp_path, "remotes:\n  on: {url: http://x}\n")


def test_error_names_file_and_key(tmp_path):
    with pytest.raises(UserError, match=r"iss\.yaml: remotes\.work\.url: Field required"):
        make_root(tmp_path, "remotes:\n  work: {token_env: T}\n")


def test_remote_empty_body(tmp_path):
    with pytest.raises(UserError, match=r"remotes\.work"):
        make_root(tmp_path, "remotes:\n  work:\n")


def test_new_labels_must_be_policy(tmp_path):
    with pytest.raises(UserError, match="new_labels"):
        make_root(tmp_path, "remotes:\n  work: {url: http://x, new_labels: maybe}\n")


def test_inbox_server_needs_workspace(tmp_path):
    with pytest.raises(UserError, match="inbox_workspace is needed"):
        make_root(tmp_path, "remotes:\n  work: {url: http://x, inbox: {assigned: server}}\n")


def test_repo_short_form():
    assert ProjectConfig.model_validate({"repos": {"api": "work:group/api"}}).repos["api"] == RepoSpec(
        remote="work", path="group/api"
    )


def test_repo_short_form_without_colon(tmp_path):
    with pytest.raises(UserError, match="<remote>:<group/path>"):
        make_root(tmp_path, "remotes:\n  work: {url: http://x}\n", "repos:\n  api: group/api\n")


def test_marks_bare_string_refused(tmp_path):
    with pytest.raises(UserError, match=r"iss\.yaml: marks\.x: Input should be a valid list"):
        make_root(tmp_path, "remotes:\n  work: {url: http://x}\nmarks:\n  x: done\n")


def test_unknown_remote_in_project(tmp_path):
    with pytest.raises(UserError, match="unknown remote"):
        make_root(tmp_path, "remotes:\n  work: {url: http://x}\n", "repos:\n  api: other:group/api\n")


def test_empty_value_refused(tmp_path):
    with pytest.raises(UserError, match=r"remotes\.work\.watch_groups: Input should be a valid list"):
        make_root(tmp_path, "remotes:\n  work: {url: http://x, watch_groups: }\n")


def test_empty_columns_refused():
    with pytest.raises(ValidationError, match="columns"):
        WorkspaceConfig.model_validate({"columns": {}})


def test_repo_query_lists_and_null_pass_through(tmp_path):
    root = make_root(
        tmp_path,
        "remotes:\n  work: {url: http://x}\n",
        "repos:\n  api: {remote: work, path: g/api, query: {labels: [a, b], iids: [1, 2], milestone: null}}\n",
    )
    assert root.workspaces["w"].repos[0].query == {"labels": ["a", "b"], "iids": [1, 2], "milestone": None}


LOCAL = "remotes:\n  work: {url: http://x}\n  me: {local: true}\n"


def test_local_remote_loads(tmp_path):
    root = make_root(tmp_path, LOCAL, "repos:\n  mgmt: me:mgmt\n  api: work:group/api\n")
    repos = {r.name: r for r in root.workspaces["w"].repos}
    assert repos["mgmt"].local and not repos["api"].local
    assert root.remotes["me"].url is None and root.remotes["me"].local


@pytest.mark.parametrize(
    "extra, key",
    [
        ("token_env: T", "token_env"),
        ("readonly: true", "readonly"),
        ("new_labels: project", "new_labels"),
        ("inbox: {assigned: server}", "inbox"),
        ("watch_groups: [g]", "watch_groups"),
        ("inbox_workspace: w", "inbox_workspace"),
        ("url: http://x", "url"),
    ],
)
def test_local_remote_refuses_server_keys(tmp_path, extra, key):
    with pytest.raises(UserError, match=rf"remotes\.me: {key}: not used by a local remote \(only username is\)"):
        make_root(tmp_path, f"remotes:\n  me: {{local: true, {extra}}}\n", "repos:\n  mgmt: me:mgmt\n")


def test_local_remote_username_default(tmp_path):
    root = make_root(tmp_path / "1", LOCAL, "repos:\n  mgmt: me:mgmt\n")
    assert root.remotes["me"].comment_author() == getpass.getuser()
    root = make_root(tmp_path / "2", "remotes:\n  me: {local: true, username: max}\n", "repos:\n  mgmt: me:mgmt\n")
    assert root.remotes["me"].comment_author() == "max"


def test_groups_on_local_remote_refused(tmp_path):
    with pytest.raises(UserError, match="group things: remote me is local; local remotes have no groups"):
        make_root(tmp_path, LOCAL, "groups:\n  - me:things\n")


def test_local_path_unique(tmp_path):
    (tmp_path / "w" / "q").mkdir(parents=True)
    (tmp_path / "w" / "q" / "project.yaml").write_text("repos:\n  mgmt2: me:mgmt\n  api: work:group/api\n")
    with pytest.raises(
        UserError, match=r"repo mgmt2: me:mgmt is already the repo w/p/mgmt; a local repo's path must be unique"
    ):
        make_root(tmp_path, LOCAL, "repos:\n  mgmt: me:mgmt\n")


def test_gitlab_path_may_repeat(tmp_path):
    (tmp_path / "w" / "q").mkdir(parents=True)
    (tmp_path / "w" / "q" / "project.yaml").write_text("repos:\n  api: work:group/api\n")
    root = make_root(tmp_path, LOCAL)
    assert [r.ref for r in root.workspaces["w"].repos] == ["work:group/api", "work:group/api"]


def test_gitlab_remote_still_needs_url(tmp_path):
    with pytest.raises(UserError, match=r"iss\.yaml: remotes\.work\.url: Field required"):
        make_root(tmp_path, "remotes:\n  work: {username: max}\n")

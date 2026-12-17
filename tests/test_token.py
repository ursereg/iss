"""Where a remote's token comes from: iss.yaml, or the environment, which wins."""

import pytest

from iss.config import Remote
from iss.errors import ApiError
from iss.gitlab import GitLab


def gl(name="nsf", **kw):
    return GitLab(name, Remote(url="http://x", **kw))


def test_token_from_config_without_override(monkeypatch):
    monkeypatch.delenv("ISS_TOKEN_NSF", raising=False)
    monkeypatch.delenv("ISS_TOKEN_NSF_FILE", raising=False)
    assert gl(token="fromyaml").token() == "fromyaml"


def test_env_token_wins_over_config(monkeypatch):
    monkeypatch.setenv("ISS_TOKEN_NSF", "fromenv")
    assert gl(token="fromyaml").token() == "fromenv"


def test_env_token_wins_without_running_token_cmd(monkeypatch, tmp_path):
    monkeypatch.setenv("ISS_TOKEN_NSF", "fromenv")
    ran = tmp_path / "ran"
    assert gl(token_cmd=f"touch {ran}; echo fromcmd").token() == "fromenv"
    assert not ran.exists()


def test_env_token_wins_over_token_env(monkeypatch):
    monkeypatch.delenv("OTHER", raising=False)
    monkeypatch.setenv("ISS_TOKEN_NSF", "fromenv")
    assert gl(token_env="OTHER").token() == "fromenv"


def test_token_file_wins_over_config(monkeypatch, tmp_path):
    secret = tmp_path / "nsf_token"
    secret.write_text("fromfile\n")
    monkeypatch.setenv("ISS_TOKEN_NSF_FILE", str(secret))
    assert gl(token_cmd="echo fromcmd").token() == "fromfile"


def test_override_is_per_remote(monkeypatch):
    monkeypatch.setenv("ISS_TOKEN_NSF", "fromenv")
    assert gl("work", token="fromyaml").token() == "fromyaml"


def test_remote_name_is_uppercased_and_punctuation_becomes_underscore(monkeypatch):
    monkeypatch.setenv("ISS_TOKEN_MY_WORK_2", "fromenv")
    assert gl("my-work.2", token="fromyaml").token() == "fromenv"


def test_empty_env_token_is_not_an_override(monkeypatch):
    monkeypatch.setenv("ISS_TOKEN_NSF", "")
    assert gl(token="fromyaml").token() == "fromyaml"


def test_token_file_missing_is_an_error_not_a_fallback(monkeypatch, tmp_path):
    monkeypatch.setenv("ISS_TOKEN_NSF_FILE", str(tmp_path / "absent"))
    with pytest.raises(ApiError, match="ISS_TOKEN_NSF_FILE"):
        gl(token="fromyaml").token()


def test_token_file_empty_is_an_error(monkeypatch, tmp_path):
    secret = tmp_path / "nsf_token"
    secret.write_text("\n")
    monkeypatch.setenv("ISS_TOKEN_NSF_FILE", str(secret))
    with pytest.raises(ApiError, match=r"ISS_TOKEN_NSF_FILE.*empty"):
        gl(token="fromyaml").token()


def test_both_env_and_file_refused(monkeypatch, tmp_path):
    monkeypatch.setenv("ISS_TOKEN_NSF", "fromenv")
    monkeypatch.setenv("ISS_TOKEN_NSF_FILE", str(tmp_path / "x"))
    with pytest.raises(ApiError, match="only one of ISS_TOKEN_NSF and ISS_TOKEN_NSF_FILE"):
        gl(token="fromyaml").token()

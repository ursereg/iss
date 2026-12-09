import importlib.metadata

import pytest

from iss import core


def test_version(capsys):
    with pytest.raises(SystemExit):
        core.main(["--version"])
    assert capsys.readouterr().out.strip() == f"iss {importlib.metadata.version('iss')}"

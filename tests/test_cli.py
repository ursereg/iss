import importlib.metadata

import pytest

from iss.cli import main


def test_version(capsys):
    with pytest.raises(SystemExit):
        main(["--version"])
    assert capsys.readouterr().out.strip() == f"iss {importlib.metadata.version('iss')}"

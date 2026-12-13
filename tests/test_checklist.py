import json
from pathlib import Path

import pytest

from iss.checklist import parse, progress

CASES_FILE = Path(__file__).parent / "fixtures" / "checklist_cases.json"
CASES = json.loads(CASES_FILE.read_text(encoding="utf-8"))


@pytest.mark.parametrize("c", CASES, ids=[c["name"] for c in CASES])
def test_shared_case(c):
    assert [[i.line, i.depth, i.checked, i.text] for i in parse(c["text"])] == c["items"]
    assert progress(c["text"]) == (tuple(c["progress"]) if c["progress"] else None)


def test_cases_file_is_shared():
    # web/src/lib/checklist.test.ts reads this same file: a rename or a lost case shows up on both sides
    assert CASES_FILE.relative_to(Path(__file__).parent.parent).as_posix() == "tests/fixtures/checklist_cases.json"
    assert len(CASES) >= 11
    assert len({c["name"] for c in CASES}) == len(CASES)

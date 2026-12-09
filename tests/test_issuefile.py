import datetime as dt

import pytest
from pydantic import ValidationError

from iss.issuefile import FrontMatter


def fm(**kw):
    return FrontMatter.model_validate({"title": "T", **kw})


def test_frontmatter_priority_forms():
    assert fm(priority="!!").priority == 2
    assert fm(priority="2").priority == 2
    assert fm(priority=5).priority == 3
    assert fm(priority=None).priority == 0


def test_frontmatter_estimate():
    assert fm(estimate="1h30m").estimate == 5400
    assert fm(estimate=2).estimate == 7200
    assert fm(estimate=None).estimate == 0


def test_frontmatter_due_date_object():
    assert fm(due=dt.date(2026, 12, 10)).due == "2026-12-10"
    with pytest.raises(ValidationError, match="YYYY-MM-DD"):
        fm(due="10.12.2026")


def test_frontmatter_tags_single_string():
    assert fm(tags="a").tags == ["a"]
    assert fm(tags=["#b", "a"]).tags == ["a", "b"]


def test_frontmatter_closed_string_refused():
    with pytest.raises(ValidationError, match="closed must be true or false"):
        fm(closed="true")


def test_frontmatter_unknown_key_refused():
    with pytest.raises(ValidationError, match="colum"):
        fm(colum="doing")


def test_frontmatter_title_empty():
    with pytest.raises(ValidationError, match="title is empty"):
        FrontMatter.model_validate({"title": "  "})
    assert fm(title=2024).title == "2024"

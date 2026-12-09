import sys
from pathlib import Path

import pytest

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

import iss  # noqa: E402


def test_marks_defaults_and_lookup():
    m = iss.Marks(None)
    assert m.mark_of("todo") == " " and m.mark_of("doing") == "/" and m.mark_of("on_hold") == "h"
    assert m.columns_of("x") == ["done"] and m.columns_of("X") == ["done"] and m.columns_of("?") == []


def test_marks_reject_bad_config():
    with pytest.raises(iss.UserError):
        iss.Marks({"xx": ["done"]})            # key not one char
    with pytest.raises(iss.UserError):
        iss.Marks({" ": ["a"], "/": ["a"]})    # column in two marks


def test_columns_defaults_order_and_null():
    c = iss.Columns({}, "w")
    assert c.names == ["backlog", "todo", "doing", "on_hold", "done"] and c.default == "backlog"
    assert c.label["doing"] == "status::doing"
    g = iss.Columns({"columns": {"open": None, "backlog": "backlog"}}, "w")
    assert g.default == "open" and g.labels == {"backlog"}
    assert g.column_of(["aaa"]) == "open" and g.column_of(["backlog", "x"]) == "backlog"
    assert c.column_of(["status::todo", "status::doing"]) == "doing"           # furthest wins


def test_columns_for_mark():
    m, g = iss.Marks(None), iss.Columns({"columns": {"backlog": "b", "doing": "d"}}, "w")
    assert g.for_mark(" ", m) == "backlog" and g.for_mark("/", m) == "doing" and g.for_mark("h", m) is None


def test_columns_reject_old_flow_and_two_nulls_and_bad_default():
    with pytest.raises(iss.UserError, match="old `flow:` format.*iss boards"):
        iss.Columns({"flow": []}, "w")
    with pytest.raises(iss.UserError):
        iss.Columns({"columns": {"a": None, "b": None}}, "w")
    with pytest.raises(iss.UserError):
        iss.Columns({"columns": {"a": "a"}, "default_column": "z"}, "w")


def test_check_marks_requires_every_column():
    with pytest.raises(iss.UserError, match="open.*marks"):
        iss.check_marks(iss.Columns({"columns": {"open": None}}, "test"), iss.Marks(None), "test")


def test_column_names_must_be_tag_safe():
    with pytest.raises(iss.UserError, match="to do"):
        iss.Columns({"columns": {"to do": "To Do"}}, "w")


def test_two_columns_cannot_share_a_label():
    with pytest.raises(iss.UserError, match="same label"):
        iss.Columns({"columns": {"a": "x", "b": "x"}}, "w")

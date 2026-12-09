import pytest

from iss.config import Columns, Marks, RootConfig, WorkspaceConfig, check_marks, validate
from iss.errors import UserError


def marks(cfg=None):
    return Marks(validate(RootConfig, {} if cfg is None else {"marks": cfg}, "iss.yaml").marks)


def columns(cfg):
    return Columns(validate(WorkspaceConfig, cfg, "w"))


def test_marks_defaults_and_lookup():
    m = marks()
    assert m.mark_of("todo") == " " and m.mark_of("doing") == "/" and m.mark_of("on_hold") == "h"
    assert m.columns_of("x") == ["done"] and m.columns_of("X") == ["done"] and m.columns_of("?") == []


def test_marks_reject_bad_config():
    with pytest.raises(UserError, match="single character"):
        marks({"xx": ["done"]})
    with pytest.raises(UserError, match=r"both \[ \] and \[/\]"):
        marks({" ": ["a"], "/": ["a"]})


def test_columns_defaults_order_and_null():
    c = columns({})
    assert c.names == ["backlog", "todo", "doing", "on_hold", "done"] and c.default == "backlog"
    assert c.label["doing"] == "status::doing"
    g = columns({"columns": {"open": None, "backlog": "backlog"}})
    assert g.default == "open" and g.labels == {"backlog"}
    assert g.column_of(["aaa"]) == "open" and g.column_of(["backlog", "x"]) == "backlog"
    assert c.column_of(["status::todo", "status::doing"]) == "doing"  # furthest wins


def test_columns_for_mark():
    m, g = marks(), columns({"columns": {"backlog": "b", "doing": "d"}})
    assert g.for_mark(" ", m) == "backlog" and g.for_mark("/", m) == "doing" and g.for_mark("h", m) is None


def test_columns_reject_old_flow_and_two_nulls_and_bad_default():
    with pytest.raises(UserError, match=r"old `flow:` format.*iss boards"):
        columns({"flow": []})
    with pytest.raises(UserError, match="only one column"):
        columns({"columns": {"a": None, "b": None}})
    with pytest.raises(UserError, match="default_column"):
        columns({"columns": {"a": "a"}, "default_column": "z"})


def test_check_marks_requires_every_column():
    with pytest.raises(UserError, match=r"open.*marks"):
        check_marks(columns({"columns": {"open": None}}), marks(), "test")


def test_column_names_must_be_tag_safe():
    with pytest.raises(UserError, match="to do"):
        columns({"columns": {"to do": "To Do"}})


def test_two_columns_cannot_share_a_label():
    with pytest.raises(UserError, match="same label"):
        columns({"columns": {"a": "x", "b": "x"}})


def test_column_and_priority_label_clash():
    with pytest.raises(UserError, match="both as a column and as a priority"):
        columns({"columns": {"a": "x"}, "priority": {1: "x"}})

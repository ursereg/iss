from iss.report import Entry, Report


def test_show_prints_same_text(capsys):
    rep = Report()
    rep.add("w1", "a")
    rep.add("w1", "b")
    rep.add("w2", "c")
    rep.show()
    assert capsys.readouterr().out == "\nw1\n  a\n  b\n\nw2\n  c\n"
    Report().show()
    assert capsys.readouterr().out == "nothing to do\n"


def test_entries_keep_kind_and_address():
    rep = Report()
    rep.add("w", "m", "conflict", "a:g/api#1")
    assert rep.entries[0] == Entry("w", "m", "conflict", "a:g/api#1")
    assert rep.lines == [("w", "m")]
    rep.add("w", "n")
    assert rep.entries[1] == Entry("w", "n", "info", None)


def test_extend_and_as_dicts():
    one, two = Report(), Report()
    one.add("w1", "a")
    two.add("w2", "b", "warning")
    two.add("w2", "c", "refused", "a:g/api#2")
    one.extend(two)
    assert one.lines == [("w1", "a"), ("w2", "b"), ("w2", "c")]
    assert len(two.entries) == 2
    assert one.as_dicts() == [
        {"where": "w1", "msg": "a", "kind": "info", "address": None},
        {"where": "w2", "msg": "b", "kind": "warning", "address": None},
        {"where": "w2", "msg": "c", "kind": "refused", "address": "a:g/api#2"},
    ]
    assert one.entries[2].as_dict() == one.as_dicts()[2]

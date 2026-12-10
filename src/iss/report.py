from __future__ import annotations

from dataclasses import asdict, dataclass
from typing import Literal

Kind = Literal["info", "warning", "refused", "conflict"]


@dataclass(frozen=True)
class Entry:
    where: str
    msg: str
    kind: Kind = "info"
    address: str | None = None

    def as_dict(self) -> dict[str, str | None]:
        return asdict(self)


class Report:
    def __init__(self):
        self.entries: list[Entry] = []

    @property
    def lines(self) -> list[tuple[str, str]]:
        return [(e.where, e.msg) for e in self.entries]

    def add(self, where: str, msg: str, kind: Kind = "info", address: str | None = None) -> None:
        self.entries.append(Entry(where, msg, kind, address))

    def extend(self, other: Report) -> None:
        self.entries.extend(other.entries)

    def as_dicts(self) -> list[dict[str, str | None]]:
        return [e.as_dict() for e in self.entries]

    def show(self):
        if not self.entries:
            print("nothing to do")
        cur = None
        for where, msg in self.lines:
            if where != cur:
                print(f"\n{where}")
                cur = where
            print(f"  {msg}")

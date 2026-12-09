from __future__ import annotations


class Report:
    def __init__(self):
        self.lines: list[tuple[str, str]] = []

    def add(self, where, msg):
        self.lines.append((where, msg))

    def show(self):
        if not self.lines:
            print("nothing to do")
        cur = None
        for where, msg in self.lines:
            if where != cur:
                print(f"\n{where}")
                cur = where
            print(f"  {msg}")

from __future__ import annotations

import datetime as dt
import os
import re
from pathlib import Path

import yaml

UNITS = {"w": 5 * 8 * 3600, "d": 8 * 3600, "h": 3600, "m": 60}  # GitLab: 1d = 8h, 1w = 5d


def parse_dur(v) -> int:
    if v in (None, "", 0):
        return 0
    if isinstance(v, (int, float)):
        return int(v * 3600)  # bare number = hours
    s = str(v).strip().replace(" ", "")
    if not re.fullmatch(r"(\d+(\.\d+)?[wdhm])+", s):
        raise ValueError(f"bad estimate {v!r} (use e.g. 3h, 1h30m, 2d)")
    return int(sum(float(n) * UNITS[u] for n, u in re.findall(r"(\d+(?:\.\d+)?)([wdhm])", s)))


def fmt_dur(sec) -> str | None:
    if not sec:
        return None
    h, rem = divmod(int(sec), 3600)
    m = rem // 60
    return (f"{h}h" if h else "") + (f"{m}m" if m else "") or "0m"


def norm_text(s) -> str:
    return (s or "").replace("\r\n", "\n").strip()


def norm_due(v):
    if v in (None, ""):
        return None
    if isinstance(v, (dt.date, dt.datetime)):
        return v.strftime("%Y-%m-%d")
    s = str(v).strip()
    if not re.fullmatch(r"\d{4}-\d{2}-\d{2}", s):
        raise ValueError(f"bad due date {v!r} (use YYYY-MM-DD)")
    return s


def norm_tags(v) -> list[str]:
    if v in (None, ""):
        return []
    if isinstance(v, str):
        v = v.split(",")
    return sorted({str(t).strip().lstrip("#") for t in v if str(t).strip()})


def slug(s: str) -> str:
    return re.sub(r"[^a-z0-9]+", "-", s.lower()).strip("-")[:50] or "issue"


def tagify(label: str) -> str:
    return label.replace(" ", "_")


def rel(path: Path, start: Path) -> str:
    return Path(os.path.relpath(path, start)).as_posix()


def write_if_changed(path: Path, text: str) -> bool:
    if path.exists() and path.read_text(encoding="utf-8") == text:
        return False
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(text, encoding="utf-8")
    return True


def load_yaml(path: Path) -> dict:
    return yaml.safe_load(path.read_text(encoding="utf-8")) or {}

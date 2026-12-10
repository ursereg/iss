from __future__ import annotations

from collections.abc import Sequence


class Unreachable(Exception):
    """The GitLab server can't be reached (VPN down, timeout...)."""


class ApiError(Exception):
    def __init__(self, msg, status=None):
        super().__init__(msg)
        self.status = status


class UserError(Exception):
    pass


class Refused(UserError):
    """An operation refused for a reason people can read (`iss: <reason>`, exit 2).
    `candidates`: the addresses an ambiguous address fits (the text names them too)."""

    def __init__(self, *args: object, candidates: Sequence[str] = ()):
        super().__init__(*args)
        self.candidates = list(candidates)

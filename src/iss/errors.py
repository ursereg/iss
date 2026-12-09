from __future__ import annotations


class Unreachable(Exception):
    """The GitLab server can't be reached (VPN down, timeout...)."""


class ApiError(Exception):
    def __init__(self, msg, status=None):
        super().__init__(msg)
        self.status = status


class UserError(Exception):
    pass

"""Shared identities, storage location and errors for the local workspace."""
from datetime import datetime, timezone
import os
import time
from pathlib import Path
from uuid import uuid4

from .core import Error


class WorkspaceError(Error):
    def __init__(self, code, message, details=None):
        super().__init__(message)
        self.details = details
        self.code = code
        self.message = message


def remaining_budget(deadline, cap):
    if deadline is None:
        return cap
    left = deadline - time.monotonic()
    if left <= 0:
        raise WorkspaceError('HOOK_TIMEOUT', 'Hook time budget exhausted')
    return min(cap, left)


def uid():
    return uuid4().hex


def now():
    return datetime.now(timezone.utc).isoformat(timespec="microseconds")


def database_path(path=None):
    if path is not None:
        return Path(path).expanduser().absolute()
    root = os.environ.get("CREW_WORKSPACE_HOME")
    data = Path(os.environ.get("XDG_DATA_HOME") or Path.home() / ".local/share")
    return (Path(root).expanduser() if root else data / "crew").absolute() / "workspace.sqlite3"

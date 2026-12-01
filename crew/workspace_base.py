"""Shared identities, storage location and errors for the local workspace."""
from datetime import datetime, timezone
import os
from pathlib import Path
from uuid import uuid4

from .core import Error


class WorkspaceError(Error):
    def __init__(self, code, message):
        super().__init__(message)
        self.code = code
        self.message = message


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

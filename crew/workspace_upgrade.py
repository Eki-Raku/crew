"""Explicit, atomic migration of workspace runtime records."""
import os
from pathlib import Path
import subprocess
import sys

from .workspace_base import WorkspaceError

DDL = """
ALTER TABLE sessions ADD COLUMN workdir_identity TEXT;
ALTER TABLE sessions ADD COLUMN identity_rev INTEGER NOT NULL DEFAULT 0 CHECK(identity_rev >= 0);

ALTER TABLE runtime_starts ADD COLUMN workdir_identity TEXT;
ALTER TABLE runtime_starts ADD COLUMN auth_snapshot TEXT;
ALTER TABLE runtime_starts ADD COLUMN error_code TEXT;
ALTER TABLE runtime_starts ADD COLUMN wake_gen INTEGER NOT NULL DEFAULT 0 CHECK(wake_gen >= 0);
ALTER TABLE runtime_starts ADD COLUMN woken_at TEXT;
ALTER TABLE runtime_starts ADD COLUMN observed_at TEXT;
ALTER TABLE runtime_starts ADD COLUMN consumed_at TEXT;
ALTER TABLE runtime_starts ADD COLUMN authorized_at TEXT;
ALTER TABLE runtime_starts ADD COLUMN finished_at TEXT;
ALTER TABLE runtime_starts ADD COLUMN process_evidence TEXT;
ALTER TABLE runtime_starts ADD COLUMN revision INTEGER NOT NULL DEFAULT 0 CHECK(revision >= 0);

ALTER TABLE runtime_launches ADD COLUMN workdir_identity TEXT;
ALTER TABLE runtime_launches ADD COLUMN auth_snapshot TEXT;
ALTER TABLE runtime_launches ADD COLUMN error_code TEXT;
ALTER TABLE runtime_launches ADD COLUMN wake_gen INTEGER NOT NULL DEFAULT 0 CHECK(wake_gen >= 0);
ALTER TABLE runtime_launches ADD COLUMN woken_at TEXT;
ALTER TABLE runtime_launches ADD COLUMN consumed_at TEXT;
ALTER TABLE runtime_launches ADD COLUMN authorized_at TEXT;
ALTER TABLE runtime_launches ADD COLUMN finished_at TEXT;
ALTER TABLE runtime_launches ADD COLUMN process_evidence TEXT;
ALTER TABLE runtime_launches ADD COLUMN revision INTEGER NOT NULL DEFAULT 0 CHECK(revision >= 0);

CREATE TABLE runtime_open_ops (
  open_id TEXT PRIMARY KEY NOT NULL,
  project_id TEXT NOT NULL REFERENCES projects(project_id),
  session_id TEXT NOT NULL REFERENCES sessions(session_id),
  task_id TEXT REFERENCES tasks(task_id),
  role_id TEXT REFERENCES roles(role_id),
  attempt_id TEXT REFERENCES attempts(attempt_id),
  request_id TEXT,
  ticket TEXT UNIQUE,
  channel TEXT,
  action TEXT NOT NULL CHECK(action IN ('resume','focus','locate')),
  state TEXT NOT NULL CHECK(state IN (
    'reserved','open_requested','claimed','opened','unknown',
    'finished','not_started','stopped','failed'
  )),
  workdir_identity TEXT,
  auth_snapshot TEXT,
  process_evidence TEXT,
  error_code TEXT,
  result_json TEXT,
  detail TEXT,
  created_at TEXT NOT NULL,
  observed_at TEXT,
  consumed_at TEXT,
  authorized_at TEXT,
  finished_at TEXT,
  wake_gen INTEGER NOT NULL DEFAULT 0 CHECK(wake_gen >= 0),
  woken_at TEXT,
  revision INTEGER NOT NULL DEFAULT 0 CHECK(revision >= 0),
  UNIQUE(project_id,request_id)
);

CREATE TABLE runtime_ticket_decisions (
  kind TEXT NOT NULL CHECK(kind IN ('start','launch','open')),
  ticket_id TEXT NOT NULL,
  project_id TEXT NOT NULL REFERENCES projects(project_id),
  session_id TEXT REFERENCES sessions(session_id),
  operation TEXT NOT NULL CHECK(operation IN ('cancel','reconcile')),
  disposition TEXT NOT NULL CHECK(disposition IN ('not_started','stopped')),
  prior_state TEXT NOT NULL,
  prior_revision INTEGER NOT NULL CHECK(prior_revision >= 0),
  reason TEXT NOT NULL CHECK(length(trim(reason)) > 0),
  evidence_json TEXT NOT NULL,
  source TEXT NOT NULL CHECK(source='user'),
  decided_at TEXT NOT NULL,
  PRIMARY KEY(kind,ticket_id)
);

CREATE TABLE session_rebindings (
  session_id TEXT NOT NULL REFERENCES sessions(session_id),
  identity_rev INTEGER NOT NULL CHECK(identity_rev > 0),
  project_id TEXT NOT NULL REFERENCES projects(project_id),
  old_workdir TEXT NOT NULL,
  old_identity TEXT,
  new_workdir TEXT NOT NULL,
  new_identity TEXT NOT NULL,
  reason TEXT NOT NULL CHECK(length(trim(reason)) > 0),
  source TEXT NOT NULL CHECK(source='user'),
  changed_at TEXT NOT NULL,
  PRIMARY KEY(session_id,identity_rev)
);

CREATE INDEX runtime_starts_project_pending
  ON runtime_starts(project_id,state,finished_at);
CREATE INDEX runtime_starts_session_pending
  ON runtime_starts(session_id,finished_at);
CREATE INDEX runtime_launches_session_pending
  ON runtime_launches(session_id,state,finished_at);
CREATE INDEX runtime_open_ops_project_pending
  ON runtime_open_ops(project_id,state,finished_at);
CREATE INDEX runtime_open_ops_session_pending
  ON runtime_open_ops(session_id,finished_at);
CREATE INDEX session_links_by_session ON session_links(session_id,project_id);
CREATE INDEX bindings_by_session ON bindings(session_id,project_id);
"""


def candidates(db, *, current=False):
    pending = []
    for kind, table, key in (
        ('start', 'runtime_starts', 'start_id'),
        ('launch', 'runtime_launches', 'attempt_id'),
        ('open', 'runtime_openings', 'ticket'),
    ):
        sql = f"SELECT {key},state FROM {table} WHERE state NOT IN ('not_started','stopped','failed','finished')"
        if current and kind != 'open':
            sql += ' AND finished_at IS NULL'
        pending.extend((kind, ticket, state) for ticket, state in db.execute(sql + ' ORDER BY 1'))
    return pending


def worker_arguments():
    """Read exact argv boundaries. A PID or a substring of a command is insufficient."""
    if sys.platform == 'darwin':
        import ctypes
        libc = ctypes.CDLL(None, use_errno=True)
        proc = ctypes.CDLL('/usr/lib/libproc.dylib')
        capacity = proc.proc_listallpids(None, 0) + 256
        pids = (ctypes.c_int * capacity)()
        count = proc.proc_listallpids(pids, ctypes.sizeof(pids))
        for pid in pids[:max(0, count)]:
            name = ctypes.create_string_buffer(256)
            if proc.proc_name(pid, name, len(name)) <= 0 or b'python' not in name.value.lower():
                continue
            mib = (ctypes.c_int * 3)(1, 49, pid)  # CTL_KERN, KERN_PROCARGS2
            size = ctypes.c_size_t(os.sysconf('SC_ARG_MAX'))
            buf = ctypes.create_string_buffer(size.value)
            if libc.sysctl(mib, 3, buf, ctypes.byref(size), None, 0) == 0:
                raw = buf.raw[:size.value]
                argc = int.from_bytes(raw[:4], sys.byteorder)
                if argc == 5:
                    yield raw[raw.index(b'\0', 4):].lstrip(b'\0').split(b'\0')[:argc]
    elif sys.platform.startswith('linux'):
        for entry in Path('/proc').glob('[0-9]*/cmdline'):
            try:
                yield entry.read_bytes().rstrip(b'\0').split(b'\0')
            except OSError:
                continue
    elif os.name == 'nt':
        import ctypes
        import json
        query = ("[Console]::OutputEncoding=[Text.UTF8Encoding]::new($false); "
                 "Get-CimInstance Win32_Process -Filter \"Name LIKE 'python%.exe'\" | "
                 "Select-Object -ExpandProperty CommandLine | ConvertTo-Json -Compress")
        try:
            result = subprocess.run(['powershell.exe', '-NoProfile', '-Command', query],
                                    capture_output=True, encoding='utf-8', timeout=10)
            lines = json.loads(result.stdout or '[]')
        except (OSError, ValueError, subprocess.TimeoutExpired):
            return  # No independently verifiable evidence. Leave candidates pending.
        parse = ctypes.windll.shell32.CommandLineToArgvW
        parse.restype = ctypes.POINTER(ctypes.c_wchar_p)
        for line in ([lines] if isinstance(lines, str) else lines):
            if line:
                count = ctypes.c_int()
                argv = parse(ctypes.c_wchar_p(line), ctypes.byref(count))
                if argv:
                    try:
                        yield argv[:count.value]
                    finally:
                        ctypes.windll.kernel32.LocalFree(ctypes.cast(argv, ctypes.c_void_p))


def live_workers(path, tickets):
    wanted = {(kind, ticket) for kind, ticket, state in tickets}
    live = set()
    if wanted:
        for argv in worker_arguments():
            if len(argv) != 5:
                continue
            exe, script, action, database, ticket = map(os.fsdecode, argv)
            if action == 'dispatch':
                action = 'launch'
            if action == 'open':
                ticket = ticket.removeprefix('desktop:')
            if ('python' in Path(exe).name.lower() and Path(script).parts[-2:] == ('crew', 'runtime.py')
                    and (action, ticket) in wanted and Path(database).is_absolute()
                    and Path(database).resolve() == path.resolve()):
                live.add(ticket)
    return sorted(live)


def install(db):
    for statement in DDL.split(';'):
        if statement.strip():
            db.execute(statement)
    if db.execute('PRAGMA foreign_key_check').fetchone():
        raise WorkspaceError('CONFLICT', 'Workspace contains an invalid foreign key')
    db.execute('PRAGMA user_version=2')

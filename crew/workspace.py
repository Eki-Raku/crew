"""Transactional entry point shared by the CLI, terminal, dashboard and host hooks."""
import hashlib
import json
import os
from pathlib import Path
import sqlite3
import stat
import tempfile
from contextlib import closing

from . import core
from .workspace_base import WorkspaceError, database_path

SCHEMA_VERSION = 1
REQUESTS = """
CREATE TABLE IF NOT EXISTS workspace_requests (
    scope TEXT NOT NULL, request_id TEXT NOT NULL, fingerprint TEXT NOT NULL,
    result TEXT NOT NULL, PRIMARY KEY (scope, request_id)
);
"""

READ_ACTIONS = frozenset(('list', 'get', 'events', 'preview-file', 'names', 'avatars', 'prompt', 'explain', 'status',
                          'resolve', 'read', 'history', 'open'))
BOOLEAN_OPTIONS = frozenset(('apply', 'probe', 'launch', 'execute', 'include_archived', 'archived',
                             'enabled', 'disabled', 'effective'))


def _modules():
    from . import catalog, runtime, task_engine, workspace_migration
    return catalog, runtime, task_engine, workspace_migration


def _handler(command):
    catalog, runtime, tasks, migration = _modules()
    group = command.partition('.')[0]
    if group in ('project', 'role', 'route'):
        return catalog
    if group in ('runtime', 'session', 'binding'):
        return runtime
    if group == 'task':
        return tasks
    if group == 'workspace':
        return migration
    raise WorkspaceError('INVALID_COMMAND', f'Unknown workspace command: {command}')


def _connect(path, *, read_only=False, timeout=3):
    # Check the database and sidecar names without opening any of their inodes.
    missing = False
    for suffix in ('', '-wal', '-shm', '-journal'):
        leaf = Path(str(path) + suffix)
        try:
            mode = leaf.lstat().st_mode
        except FileNotFoundError:
            if not suffix:
                missing = True
            continue
        if not stat.S_ISREG(mode):
            raise WorkspaceError('INVALID_PATH', f'Invalid workspace database file: {leaf}')
    if missing and not read_only:
        path.parent.mkdir(mode=0o700, parents=True, exist_ok=True)
        fd, temporary = tempfile.mkstemp(prefix='.workspace-', dir=path.parent)
        try:
            # Closing after publication could drop another SQLite connection's POSIX locks.
            os.close(fd)
            try:
                os.link(temporary, path)
            except FileExistsError:
                if not stat.S_ISREG(path.lstat().st_mode):
                    raise WorkspaceError('INVALID_PATH', f'Invalid workspace database file: {path}') from None
        finally:
            os.unlink(temporary)
    mode = 'ro' if read_only else 'rw'
    db = sqlite3.connect(path.as_uri() + f'?mode={mode}', uri=True, timeout=timeout, isolation_level=None)
    db.row_factory = sqlite3.Row
    db.execute('PRAGMA foreign_keys=ON')
    return db


def _selected(path, db_path, include_registered):
    """Check compatibility routing without creating a database on legacy installs."""
    target = database_path(db_path)
    if not target.is_file():
        return False
    from . import catalog, workspace_migration
    with closing(_connect(target, read_only=True, timeout=.2)) as db:
        version = db.execute('PRAGMA user_version').fetchone()[0]
        if version == 0:
            return False
        if version != SCHEMA_VERSION:
            raise WorkspaceError('UNSUPPORTED_SCHEMA', f'Unsupported workspace schema {version}')
        try:
            project = catalog.handle(db, 'project.resolve', {'path': str(path)})
        except WorkspaceError as exc:
            if exc.code in ('NOT_FOUND', 'PROJECT_NOT_FOUND', 'NO_PROJECT'):
                return False
            raise
        pid = project['project_id']
        cutover = db.execute('SELECT mode FROM workspace_cutovers WHERE project_id=?', (pid,)).fetchone()
        if cutover:
            return cutover[0] == 'workspace'
        return include_registered and not workspace_migration.has_legacy_project(db, pid)


def workspace_active(path, *, db_path=None):
    """Whether host hooks have been explicitly switched to the workspace."""
    return _selected(path, db_path, False)


def workspace_selected(path, *, db_path=None):
    """Prefer the project directory for new users; preserve existing legacy callers."""
    return _selected(path, db_path, True)


class Workspace:
    def __init__(self, path=None):
        self.path = database_path(path)
        with closing(_connect(self.path)) as db:
            version = db.execute('PRAGMA user_version').fetchone()[0]
            if version == SCHEMA_VERSION:
                return
            # Two first-time clients cannot both upgrade SQLite's journal mode.
            # The lock is needed only until one client has published the schema.
            lock_path = self.path.parent.resolve() / self.path.name
            with core.lock(lock_path, timeout=3):
                version = db.execute('PRAGMA user_version').fetchone()[0]
                if version == SCHEMA_VERSION:
                    return
                if version:
                    raise WorkspaceError('UNSUPPORTED_SCHEMA', f'Unsupported workspace schema {version}')
                db.execute('PRAGMA journal_mode=WAL')
                schema = '\n'.join(module.SCHEMA for module in _modules())
                db.executescript(f'BEGIN IMMEDIATE;\n{schema}\n{REQUESTS}\nPRAGMA user_version={SCHEMA_VERSION};\nCOMMIT;')

    def _project(self, db, command, p):
        from . import catalog
        if command.startswith(('project.', 'runtime.')) or command in ('role.names', 'role.avatars'):
            return
        project = p.get('project_id')
        if project:
            if not db.execute('SELECT 1 FROM projects WHERE project_id=?', (project,)).fetchone():
                raise WorkspaceError('PROJECT_NOT_FOUND', 'Unknown project ID')
        elif p.get('task_id') and not p.get('project'):
            row = db.execute('SELECT project_id FROM tasks WHERE task_id=?', (p['task_id'],)).fetchone()
            if not row:
                raise WorkspaceError('NOT_FOUND', 'Unknown task ID')
            project = row[0]
        else:
            project = catalog.handle(db, 'project.resolve', {'path': p.get('project') or os.getcwd()})['project_id']
        p['project_id'] = project
        if p.get('task_id'):
            if not db.execute('SELECT 1 FROM tasks WHERE task_id=? AND project_id=?', (p['task_id'], project)).fetchone():
                raise WorkspaceError('NOT_FOUND', 'Task does not belong to this project')

    def _apply(self, db, command, p, request_id, prepared=None):
        self._project(db, command, p)
        action = command.partition('.')[2]
        if (p.get('project_id') and not command.startswith(('project.', 'workspace.', 'runtime.'))
                and (action not in READ_ACTIONS or p.get('execute'))):
            row = db.execute('SELECT mode, rollback_path FROM workspace_cutovers WHERE project_id=?',
                             (p['project_id'],)).fetchone()
            if row and row['mode'] == 'legacy' and row['rollback_path']:
                raise WorkspaceError('WORKSPACE_INACTIVE', 'This project was rolled back. Activate it before writing workspace data.')
        if request_id is not None:
            scope = p.get('project_id') or ''
            encoded = json.dumps([command, p], sort_keys=True, ensure_ascii=False, allow_nan=False)
            fingerprint = hashlib.sha256(encoded.encode()).hexdigest()
            row = db.execute('SELECT fingerprint,result FROM workspace_requests WHERE scope=? AND request_id=?',
                             (scope, request_id)).fetchone()
            if row:
                if row['fingerprint'] != fingerprint:
                    raise WorkspaceError('REQUEST_CONFLICT', 'This request ID was already used with different input')
                result = json.loads(row['result'])
                if command == 'task.dispatch' and (p.get('launch') is True or p.get('execute') is True):
                    from . import runtime
                    runtime.reconcile_legacy_dispatch(db, result['attempt_id'])
                return result
        module = _handler(command)
        result = (module.apply_probes(db, command, p, prepared) if prepared is not None
                  else module.handle(db, command, p))
        if request_id is not None:
            db.execute('INSERT INTO workspace_requests VALUES(?,?,?,?)',
                       (scope, request_id, fingerprint, json.dumps(result, ensure_ascii=False)))
        return result

    def call(self, command, params=None):
        if not isinstance(command, str) or not command or params is not None and not isinstance(params, dict):
            raise WorkspaceError('INVALID_INPUT', 'Expected a command and an object of parameters')
        p = dict(params or {})
        for key in BOOLEAN_OPTIONS.intersection(p):
            if type(p[key]) is not bool:
                raise WorkspaceError('INVALID_INPUT', f'{key} must be a JSON boolean')
        for key in ('project_id', 'task_id', 'role_id', 'session_id', 'attempt_id', 'binding_id', 'installation_id'):
            if key in p and p[key] is not None and not isinstance(p[key], str):
                raise WorkspaceError('INVALID_INPUT', f'{key} must be a string')
        request_id = p.get('request_id')
        if request_id is not None and (not isinstance(request_id, str) or not request_id.strip() or len(request_id) > 256):
            raise WorkspaceError('INVALID_INPUT', 'request_id must be a nonempty string of at most 256 characters')
        module = _handler(command)
        operation = command.partition('.')[2]
        dispatch_launch = command == 'task.dispatch' and (p.get('launch') is True or p.get('execute') is True)
        try:
            with closing(_connect(self.path)) as db:
                probe = command.startswith('runtime.') and module.needs_probe(command, p)
                prepared = None
                if probe:
                    cached = request_id and db.execute(
                        'SELECT 1 FROM workspace_requests WHERE scope=? AND request_id=?',
                        (p.get('project_id') or '', request_id)).fetchone()
                    if not cached:
                        prepared = module.prepare_probes(db, command, p)
                if command in ('task.get', 'task.list', 'task.events') or dispatch_launch:
                    from . import runtime
                    self._project(db, command, p)
                    scope = (p['project_id'], p.get('task_id'))
                    if runtime.lost_dispatches(db, *scope):
                        db.execute('BEGIN IMMEDIATE')
                        for launch in runtime.lost_dispatches(db, *scope):
                            runtime.observe_lost_dispatch(db, launch)
                        db.commit()
                preview = command == 'workspace.migrate' and not p.get('apply')
                if preview:
                    request_id = None
                read = preview or (operation in READ_ACTIONS and request_id is None and not probe)
                db.execute('BEGIN' if read else 'BEGIN IMMEDIATE')
                result = self._apply(db, command, p, request_id, prepared)
                db.commit()
                if command == 'session.open' and p.get('execute') is True:
                    return module.open_session(db, p, terminal=p.get('terminal', 'current') == 'current')
                if command == 'session.start' and p.get('execute') is True:
                    return module.start_session(db, result['start_id'])
                if dispatch_launch:
                    return dict(result, launch=runtime.launch_attempt(db, result['attempt_id']))
                return result
        except sqlite3.IntegrityError as exc:
            raise WorkspaceError('CONFLICT', str(exc)) from exc
        except sqlite3.OperationalError as exc:
            code = 'DATABASE_BUSY' if 'locked' in str(exc).lower() else 'STORAGE_ERROR'
            raise WorkspaceError(code, str(exc)) from exc
        except WorkspaceError:
            raise
        except core.Error as exc:
            raise WorkspaceError('INVALID_INPUT', str(exc)) from exc

    def receive(self, project, adapter, event):
        from . import catalog, workspace_hooks
        with closing(_connect(self.path, timeout=.12)) as db:
            db.execute('BEGIN IMMEDIATE')
            project_id = catalog.handle(db, 'project.resolve', {'path': project})['project_id']
            result = workspace_hooks.receive(db, project_id, adapter, event)
            db.commit()
            return result


def compatibility_command(args, project, host):
    """Serve legacy inspection on the active database and stop legacy writers."""
    from . import workspace_migration
    ws = Workspace()
    project_id = ws.call('project.resolve', {'path': project})['project_id']
    scope = {'project_id': project_id}
    action = getattr(args, 'action', None)
    if args.cmd == 'context' and getattr(args, 'provider', None) not in (None, host):
        raise WorkspaceError('INVALID_INPUT', 'Session provider does not match selected host')
    if args.cmd == 'context' and action in ('read', 'list', 'decisions'):
        with closing(_connect(ws.path, read_only=True)) as db:
            db.execute('BEGIN')
            return workspace_migration.legacy_context(db, project_id, host, args)
    if args.cmd == 'workflow' and action in ('list', 'read', 'report'):
        if action == 'list':
            return ws.call('task.list', scope)
        old_id = getattr(args, 'task', None)
        if not old_id:
            raise WorkspaceError('INVALID_INPUT', 'Missing task ID')
        with closing(_connect(ws.path, read_only=True)) as db:
            mapped = workspace_migration.imported_task(db, project_id, host, old_id)
        result = ws.call('task.get', dict(scope, task_id=mapped or old_id))
        result.update(storage='workspace', legacy_task_id=old_id if mapped else None)
        return result
    if args.cmd == 'context' and action == 'stats':
        return ws.call('workspace.status', scope)
    if args.cmd == 'role' and action == 'list':
        return ws.call('role.list', scope)
    raise WorkspaceError('WORKSPACE_ACTIVE',
                         'This project uses the shared workspace. Use crew task, crew role --help or crew tui. '
                         'Use crew workspace history to inspect imported records.')

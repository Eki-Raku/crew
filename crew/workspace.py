"""Transactional entry point shared by the CLI, terminal, dashboard and host hooks."""
import hashlib
import json
import os
from pathlib import Path
import sqlite3
import stat
import tempfile
import time
from contextlib import closing, ExitStack

from . import core
from .workspace_base import WorkspaceError, database_path, remaining_budget as _remaining

SCHEMA_VERSION = 2
REQUESTS = """
CREATE TABLE IF NOT EXISTS workspace_requests (
    scope TEXT NOT NULL, request_id TEXT NOT NULL, fingerprint TEXT NOT NULL,
    result TEXT NOT NULL, PRIMARY KEY (scope, request_id)
);
"""

READ_ACTIONS = frozenset(('list', 'get', 'events', 'preview-file', 'names', 'avatars', 'prompt', 'explain', 'status',
                          'resolve', 'read', 'history', 'open', 'ticket-status', 'ticket-list', 'overview'))
BOOLEAN_OPTIONS = frozenset(('apply', 'probe', 'launch', 'execute', 'include_archived', 'archived',
                             'enabled', 'disabled', 'effective', 'read_only', 'acknowledge_rules'))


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


def _connect(path, *, read_only=False, timeout=3, create=True):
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
    if missing and not read_only and create:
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
    try:
        db.row_factory = sqlite3.Row
        db.execute('PRAGMA foreign_keys=ON')
    except BaseException:
        db.close()
        raise
    return db


def _version(db):
    version = db.execute('PRAGMA user_version').fetchone()[0]
    if version == 0 and db.execute(
        "SELECT 1 FROM sqlite_master WHERE type='table' AND name NOT GLOB 'sqlite_*' LIMIT 1"
    ).fetchone():
        raise WorkspaceError('UNSUPPORTED_SCHEMA', 'Unversioned nonempty workspace database')
    if version not in (0, 1, SCHEMA_VERSION):
        raise WorkspaceError('UNSUPPORTED_SCHEMA', f'Unsupported workspace schema {version}')
    return version


def _require_current(version):
    if version == 1:
        raise WorkspaceError('SCHEMA_UPGRADE_REQUIRED', 'Run crew workspace upgrade locally, then retry.')
    if version != SCHEMA_VERSION:
        raise WorkspaceError('UNSUPPORTED_SCHEMA', 'Workspace initialization is incomplete')


def _hook_budget(db, deadline):
    db.execute(f'PRAGMA busy_timeout={int(_remaining(deadline, .12) * 1000)}')
    if deadline is not None:
        db.set_progress_handler(lambda: int(time.monotonic() >= deadline), 500)


HOOK_INACTIVE = object()


def _selected(path, db_path, include_registered, *, deadline=None, adapter=None, managed=False, event=None):
    """Return resolved routing evidence without initializing a legacy installation."""
    target = database_path(db_path)
    try:
        target.lstat()
    except FileNotFoundError:
        if managed:
            raise WorkspaceError('STORAGE_ERROR', 'Assigned workspace is missing')
        return None
    with closing(_connect(target, read_only=True, timeout=_remaining(deadline, .2))) as db:
        _hook_budget(db, deadline)
        db.execute('BEGIN')
        version = _version(db)
        if not version:
            if event and Path(str(target) + '.lock').exists():
                raise WorkspaceError('DATABASE_BUSY', 'Workspace initialization is in progress')
            if managed:
                _require_current(version)
            return None
        try:
            return _project_route(db, version, path, include_registered, deadline, adapter, managed, event)
        except (sqlite3.Error, core.Error, OSError, ValueError) as exc:
            if version == 1 and getattr(exc, 'code', None) != 'SCHEMA_UPGRADE_REQUIRED':
                if getattr(exc, 'sqlite_errorname', '') not in ('SQLITE_BUSY', 'SQLITE_LOCKED'):
                    _require_current(version)
            raise


def _project_route(db, version, path, include_registered, deadline, adapter, managed, event):
    from . import catalog, workspace_migration
    directory = catalog._directory({'path': str(path)})
    _, scope, git = catalog._scope(directory, deadline=deadline)
    identity = (directory, scope, git)
    found = catalog._find_project(db, directory, scope, inherit=not git)
    if not found:
        if managed:
            _require_current(version)
            raise WorkspaceError('PROJECT_NOT_FOUND', 'Cannot resolve the assigned project')
        return None
    pid = found[0]
    cutover = db.execute('SELECT mode FROM workspace_cutovers WHERE project_id=?', (pid,)).fetchone()
    if cutover and cutover[0] not in ('workspace', 'legacy'):
        if version == 1:
            _require_current(version)
        raise WorkspaceError('STORAGE_ERROR', 'Unknown project cutover mode')
    selected = (cutover[0] == 'workspace' if cutover else
                include_registered and not workspace_migration.has_legacy_project(db, pid))
    if version == 1 and event is not None and (selected or not cutover):
        if not workspace_migration.host_enabled(db, pid, adapter):
            return HOOK_INACTIVE if selected else None
        native = event.get('agent_id') or event.get('session_id')
        if not managed and isinstance(native, str) and native and not db.execute(
            'SELECT 1 FROM session_links JOIN sessions USING(session_id) JOIN runtimes USING(installation_id) '
            'WHERE project_id=? AND adapter=? AND native_id=? LIMIT 1', (pid, adapter, native)
        ).fetchone():
            return HOOK_INACTIVE if selected else None
        _require_current(version)
    if selected:
        _require_current(version)
        return pid, identity
    if managed and not cutover:
        _require_current(version)
        raise WorkspaceError('ROUTE_CHANGED', 'Cannot verify the assigned workspace cutover')
    return None


def workspace_active(path, *, db_path=None):
    """Whether host hooks have been explicitly switched to the workspace."""
    return bool(_selected(path, db_path, False))


def workspace_selected(path, *, db_path=None):
    """Prefer the project directory for new users; preserve existing legacy callers."""
    return bool(_selected(path, db_path, True))


def _pending_view(rows):
    return [dict(kind=kind, ticket_id=ticket, state=state) for kind, ticket, state in rows]


class Workspace:
    def __init__(self, path=None):
        self.path = database_path(path)
        with closing(_connect(self.path)) as db:
            if db.execute('PRAGMA user_version').fetchone()[0] == SCHEMA_VERSION:
                return
            self._initialize(db, upgrade=False)

    @classmethod
    def upgrade(cls, path=None):
        ws = cls.existing(path)
        with closing(_connect(ws.path)) as db:
            return ws._initialize(db, upgrade=True)

    @classmethod
    def existing(cls, path=None):
        ws = cls.__new__(cls)
        ws.path = database_path(path)
        return ws

    def _initialize(self, db, *, upgrade):
        from . import workspace_upgrade
        lock_path = self.path.parent.resolve() / self.path.name
        while True:
            tickets = []
            live = []
            generation = None
            if upgrade and db.execute('PRAGMA user_version').fetchone()[0] == 1:
                generation = db.execute('PRAGMA data_version').fetchone()[0]
                tickets = workspace_upgrade.candidates(db)
                live = workspace_upgrade.live_workers(self.path, tickets)
            with core.lock(lock_path, timeout=3):
                version = _version(db)
                if version == SCHEMA_VERSION:
                    return dict(schema_version=version, upgraded=False,
                                pending=_pending_view(workspace_upgrade.candidates(db, current=True)) if upgrade else [])
                if version == 1 and not upgrade:
                    _require_current(version)
                if version == 0:
                    db.execute('PRAGMA journal_mode=WAL')
                    schema = '\n'.join(module.SCHEMA for module in _modules())
                    db.executescript('BEGIN IMMEDIATE;\n' + schema + REQUESTS)
                else:
                    db.execute('BEGIN IMMEDIATE')
                    if (_version(db) != version or db.execute('PRAGMA data_version').fetchone()[0] != generation
                            or tickets != workspace_upgrade.candidates(db)):
                        db.rollback()
                        continue
                    if live:
                        raise WorkspaceError('WORKSPACE_RUNTIME_BUSY', 'Stop old workers for tickets: ' + ', '.join(live))
                workspace_upgrade.install(db)
                db.commit()
                return dict(schema_version=SCHEMA_VERSION, upgraded=True, pending=_pending_view(tickets))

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

    def _apply(self, db, command, p, request_id, prepared=None, local=None):
        self._project(db, command, p)
        action = command.partition('.')[2]
        cached_result = None
        if request_id is not None:
            scope = p.get('project_id') or ''
            encoded = json.dumps([command, p], sort_keys=True, ensure_ascii=False, allow_nan=False)
            fingerprint = hashlib.sha256(encoded.encode()).hexdigest()
            row = db.execute('SELECT fingerprint,result FROM workspace_requests WHERE scope=? AND request_id=?',
                             (scope, request_id)).fetchone()
            if row:
                if row['fingerprint'] != fingerprint:
                    raise WorkspaceError('REQUEST_CONFLICT', 'This request ID was already used with different input')
                cached_result = json.loads(row['result'])
        cached_session_execution = cached_result is not None and p.get('execute') and command in ('session.open', 'session.start')
        if (not cached_session_execution and p.get('project_id') and not command.startswith(('project.', 'workspace.', 'runtime.'))
                and action not in ('ticket-status','ticket-list','ticket-cancel', 'ticket-reconcile') and (action not in READ_ACTIONS or p.get('execute'))):
            row = db.execute('SELECT mode, rollback_path FROM workspace_cutovers WHERE project_id=?',
                             (p['project_id'],)).fetchone()
            if row and row['mode'] == 'legacy' and row['rollback_path']:
                raise WorkspaceError('WORKSPACE_INACTIVE', 'This project was rolled back. Activate it before writing workspace data.')
        if cached_result is not None:
            result = cached_result
            if command == 'task.dispatch' and (p.get('launch') is True or p.get('execute') is True):
                from . import runtime
                runtime.reconcile_legacy_dispatch(db, result['attempt_id'])
            return result, True
        module = _handler(command)
        if local is not None:
            version, target = local
            if db.execute('PRAGMA data_version').fetchone()[0] != version:
                raise WorkspaceError('VERSION_CONFLICT','Workspace changed during ticket verification')
            if command == 'session.rebind':
                result = module._rebind(db,p,target=target)
            elif command == 'session.open':
                result = module.open_tickets.reserve(db, p, target)
            elif command == 'session.start':
                result = module.reserve_start(db,target)
            else:
                result = module.tickets.handle(db,command,p,verified_wake=True)
        elif prepared is not None:
            result = module.apply_probes(db, command, p, prepared)
        else:
            result = module.handle(db, command, p)
        if request_id is not None:
            db.execute('INSERT INTO workspace_requests VALUES(?,?,?,?)',
                       (scope, request_id, fingerprint, json.dumps(result, ensure_ascii=False)))
        return result, False

    def _prepare_call(self, db, module, command, p, request_id, stack):
        from . import task_engine, tickets, workdir_identity
        local = None
        if command.startswith('task.') or command.startswith('session.ticket-') or command in ('session.rebind','session.bind','binding.bind','session.start','session.open'):
            self._project(db, command, p)
            cached = request_id and db.execute(
                'SELECT 1 FROM workspace_requests WHERE scope=? AND request_id=?',
                (p['project_id'],request_id)).fetchone()
            if not cached and command in ('session.bind','binding.bind'):
                root = db.execute('SELECT root FROM projects WHERE project_id=?',(p['project_id'],)).fetchone()[0]
                cwd = p.get('workdir') or root
                if command == 'binding.bind':
                    session = db.execute('SELECT workdir FROM sessions WHERE session_id=?',
                                         (p.get('session_id') or p.get('session'),)).fetchone()
                    cwd = session[0] if session else None
                if cwd:
                    cwd = workdir_identity.selected_path(cwd)
                    objects = workdir_identity.collect(p['project_id'],root,cwd)
                    prepared_cwd = objects, workdir_identity.witness(objects)
                    stack.callback(workdir_identity.prepared_identity.reset,
                                   workdir_identity.prepared_identity.set(prepared_cwd))
            if not cached and p.get('execute') and command == 'session.start':
                version = db.execute('PRAGMA data_version').fetchone()[0]
                target = module._prepare_start(db,p,prepare_only=True)
                local = version, target
            if not cached and command == 'session.rebind':
                version = db.execute('PRAGMA data_version').fetchone()[0]
                local = version, module._rebind_target(db,p)
            if not cached and command == 'session.ticket-wake' and p.get('kind') in ('start','launch'):
                version = db.execute('PRAGMA data_version').fetchone()[0]
                rows = list(tickets.inventory(db,p['project_id'],[p['kind']],p.get('session_id'),p.get('ticket_id')))
                if (len(rows) == 1 and rows[0]['revision'] == p.get('expected_revision')
                        and 'wake' in tickets.project_view(rows[0], probe=False)['actions']):
                    module.verify_ticket(db,rows[0])
                    local = version, True
            rule_actions = ('task.dispatch','task.recover','task.policy','task.review','task.progress','task.deliver')
            if not cached and command.startswith('task.') and p.get('task_id') and command not in ('task.events','task.preview-file'):
                sid = p.get('session_id') if command in rule_actions else None
                if not sid and p.get('task_id'):
                    assignment = db.execute('SELECT session_id FROM attempts a JOIN tasks t ON '
                                            't.active_attempt_id=a.attempt_id WHERE t.task_id=?',
                                            (p['task_id'],)).fetchone()
                    sid = assignment[0] if assignment else None
                if command == 'task.dispatch':
                    from . import runtime_auth
                    runtime_auth.active(db,p['project_id'])
                    adapter = db.execute('SELECT adapter FROM sessions JOIN runtimes USING(installation_id) '
                                         'WHERE session_id=?',(sid,)).fetchone()
                    if adapter:
                        runtime_auth.enabled(db,p['project_id'],adapter[0])
                if sid and db.execute('SELECT 1 FROM session_links WHERE session_id=? AND project_id=?',
                                      (sid,p['project_id'])).fetchone():
                    task_engine.prepare_rule_read(db,p['project_id'],sid,stack,projection=command not in rule_actions)
            if not cached and command in ('task.deliver', 'task.review', 'task.finish'):
                task_engine.prepare_artifacts(db, command, p, stack)
            if not cached and (command in ('task.reconcile','task.observe') or command.startswith('session.ticket-')):
                kinds = [p['kind']] if isinstance(p.get('kind'),str) and p['kind'] in tickets.TABLES else tickets.TABLES
                if command.startswith('task.'):
                    kinds = ['launch']
                rows = list(tickets.inventory(db,p['project_id'],kinds,p.get('session_id'),
                                              p.get('ticket_id') or p.get('attempt_id')))
                evidence = {row['process_evidence'] for row in rows}
                states = {raw: tickets.processes.observations(raw) for raw in evidence}
                for row in rows:
                    if row.get('tty'):
                        terminal = (row['pid'], row['tty'], row['process_start'])
                        states[terminal] = tickets.terminal_status(terminal)
                stack.callback(tickets.prepared_processes.reset,tickets.prepared_processes.set(states))
        return local

    def _execute_open(self, db, p):
        from . import runtime
        request_id = p.get('request_id')
        self._project(db, 'session.open', p)

        def observe():
            if request_id and db.execute('SELECT 1 FROM workspace_requests WHERE scope=? AND request_id=?',
                                         (p['project_id'], request_id)).fetchone():
                return None
            version = db.execute('PRAGMA data_version').fetchone()[0]
            return version, runtime.open_tickets.prepare(db, p, p.get('terminal', 'current'))

        with runtime.runtime_auth.observed_write(db, observe) as local:
            result, replay = self._apply(db, 'session.open', p, request_id, local=local)
        if not replay:
            return runtime.open_tickets.execute(db, result['open_id'])
        if result.get('open_id'):
            return runtime.open_tickets.view(db, result['open_id'])
        return dict(result, action='locate', state='unknown', executed=False, argv=[],
                    reason='Check the existing terminal. The cached target has no execution receipt.')

    def call(self, command, params=None):
        if not isinstance(command, str) or not command or params is not None and not isinstance(params, dict):
            raise WorkspaceError('INVALID_INPUT', 'Expected a command and an object of parameters')
        if command == 'workspace.upgrade':
            return self.upgrade(self.path)
        p = dict(params or {})
        for key in BOOLEAN_OPTIONS.intersection(p):
            if type(p[key]) is not bool:
                raise WorkspaceError('INVALID_INPUT', f'{key} must be a JSON boolean')
        for key in ('project_id', 'task_id', 'role_id', 'session_id', 'attempt_id', 'binding_id', 'installation_id', 'ticket_id', 'open_id', 'start_id', 'ticket'):
            if key in p and p[key] is not None and not isinstance(p[key], str):
                raise WorkspaceError('INVALID_INPUT', f'{key} must be a string')
        if command.startswith('session.ticket-') or command == 'session.rebind':
            for field in ('ticket_id','project_id','session_id','installation_id','native_id'):
                if field in p and p[field] is not None and (not isinstance(p[field],str) or not p[field].strip()):
                    raise WorkspaceError('INVALID_INPUT',f'{field} must be a nonempty string')
        request_id = p.get('request_id')
        if request_id is not None and (not isinstance(request_id, str) or not request_id.strip() or len(request_id) > 256):
            raise WorkspaceError('INVALID_INPUT', 'request_id must be a nonempty string of at most 256 characters')
        module = _handler(command)
        operation = command.partition('.')[2]
        readonly_query = command in ('task.get', 'task.list', 'task.events', 'task.overview') and p.get('read_only') is True
        dispatch_launch = command == 'task.dispatch' and (p.get('launch') is True or p.get('execute') is True)
        try:
            with closing(_connect(self.path, read_only=readonly_query)) as db:
                if command == 'session.open' and p.get('execute') is True:
                    return self._execute_open(db, p)
                probe = command.startswith('runtime.') and module.needs_probe(command, p)
                prepared = None
                if probe:
                    cached = request_id and db.execute(
                        'SELECT 1 FROM workspace_requests WHERE scope=? AND request_id=?',
                        (p.get('project_id') or '', request_id)).fetchone()
                    if not cached:
                        prepared = module.prepare_probes(db, command, p)
                if not readonly_query and command in ('task.get', 'task.list', 'task.events', 'task.overview','task.dispatch'):
                    from . import runtime
                    self._project(db, command, p)
                    scope = (p['project_id'], p.get('task_id'))
                    observed = runtime.lost_dispatches(db, *scope)
                    if observed:
                        db.execute('BEGIN IMMEDIATE')
                        for launch in observed:
                            runtime.observe_lost_dispatch(db, launch)
                        db.commit()
                preview = command == 'workspace.migrate' and not p.get('apply')
                pure_read = readonly_query or operation in ('ticket-status', 'ticket-list', 'overview')
                if command in ('session.start', 'session.open') and not p.get('execute'):
                    pure_read = True
                if preview or pure_read:
                    request_id = None
                read = preview or pure_read or (operation in READ_ACTIONS and request_id is None and not probe and not p.get('execute'))
                with ExitStack() as stack:
                    try:
                        local = self._prepare_call(db,module,command,p,request_id,stack)
                    except WorkspaceError:
                        # A concurrent caller may have committed this key during external observation.
                        if not request_id or not db.execute('SELECT 1 FROM workspace_requests WHERE scope=? AND request_id=?',
                                                            (p.get('project_id') or '',request_id)).fetchone():
                            raise
                        local = None
                    db.execute('BEGIN' if read else 'BEGIN IMMEDIATE')
                    result, replay = self._apply(db, command, p, request_id, prepared, local)
                    db.commit()
                if command == 'session.start' and p.get('execute') is True:
                    return module.start_session(db, result['start_id'])
                if command == 'session.ticket-reconcile' and not result['finished_at'] and result['error_code'] == 'RECONCILE_REQUIRED':
                    raise WorkspaceError('RECONCILE_REQUIRED', result['reason'], result)
                if command == 'session.ticket-wake' and not replay:
                    module.wake_worker(db, result)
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

    def receive(self, project, adapter, event, *, route=None, deadline=None, worker=None):
        from . import catalog, workspace_hooks
        if worker is None:
            worker = (os.environ.get('CREW_ATTEMPT_ID'), os.environ.get('CREW_INSTALLATION_ID'))
        if deadline is None:
            deadline = time.monotonic() + 2
        with closing(_connect(self.path, create=False, timeout=_remaining(deadline, .12))) as db:
            while True:
                _hook_budget(db, deadline)
                db.execute('BEGIN')
                generation = db.execute('PRAGMA data_version').fetchone()[0]
                _require_current(_version(db))
                if route:
                    pid, (directory, scope, git) = route
                    found = catalog._find_project(db, directory, scope, inherit=not git)
                    cutover = db.execute('SELECT mode FROM workspace_cutovers WHERE project_id=?', (pid,)).fetchone()
                    if not found or found[0] != pid or not cutover or cutover[0] != 'workspace':
                        raise WorkspaceError('ROUTE_CHANGED', 'Workspace routing changed. Retry the event.')
                else:
                    pid = catalog.handle(db, 'project.resolve', {'path': project})['project_id']

                def begin_write():
                    db.rollback()
                    _hook_budget(db, deadline)
                    db.execute('BEGIN IMMEDIATE')
                    # Same connection: any intervening commit invalidates all
                    # observations, including binding, cutover and recovery state.
                    if db.execute('PRAGMA data_version').fetchone()[0] != generation:
                        raise _SnapshotChanged
                    _require_current(_version(db))

                try:
                    result = workspace_hooks.receive(db, pid, adapter, event, begin_write=begin_write,
                                                     worker=worker, deadline=deadline)
                    _remaining(deadline, .12)
                    db.commit()
                    if db.execute('PRAGMA data_version').fetchone()[0] == generation:
                        return result
                    # Our own commit never changes data_version. Once a write
                    # is committed its receipt must not be replayed.
                    if db.total_changes:
                        return result
                except _SnapshotChanged:
                    db.rollback()


class _SnapshotChanged(Exception):
    pass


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

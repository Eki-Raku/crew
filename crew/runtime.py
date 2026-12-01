"""Project-scoped runtime installations, session identities and local handoff."""
import json
import os
from pathlib import Path
import platform
import queue
import re
import shlex
import shutil
import socket
import sqlite3
import subprocess
import sys
import tempfile
import threading
import signal
import time

if __package__ in (None, ''):  # A user's terminal or a detached worker invokes this file directly.
    sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
    __package__ = 'crew'
from crew.workspace_base import WorkspaceError, uid, now


SCHEMA = """
CREATE TABLE IF NOT EXISTS runtimes (
  installation_id TEXT PRIMARY KEY, adapter TEXT NOT NULL, path TEXT NOT NULL,
  profile TEXT NOT NULL DEFAULT 'default', profile_dir TEXT, version TEXT,
  capabilities TEXT NOT NULL DEFAULT '{}', fingerprint TEXT, probed_at TEXT,
  UNIQUE(adapter,path,profile)
);
CREATE TABLE IF NOT EXISTS sessions (
  session_id TEXT PRIMARY KEY, installation_id TEXT NOT NULL REFERENCES runtimes(installation_id),
  native_id TEXT NOT NULL, workdir TEXT NOT NULL, state TEXT NOT NULL DEFAULT 'unknown',
  observed_at TEXT, UNIQUE(installation_id,native_id)
);
CREATE TABLE IF NOT EXISTS session_links (
  project_id TEXT NOT NULL REFERENCES projects(project_id), task_id TEXT NOT NULL REFERENCES tasks(task_id),
  role_id TEXT NOT NULL REFERENCES roles(role_id), session_id TEXT NOT NULL REFERENCES sessions(session_id),
  PRIMARY KEY(project_id,task_id,role_id,session_id)
);
CREATE TABLE IF NOT EXISTS bindings (
  binding_id TEXT PRIMARY KEY, project_id TEXT NOT NULL REFERENCES projects(project_id),
  role_id TEXT NOT NULL REFERENCES roles(role_id), source TEXT NOT NULL, session_id TEXT REFERENCES sessions(session_id),
  UNIQUE(project_id,source)
);
CREATE TABLE IF NOT EXISTS runtime_openings (
  session_id TEXT PRIMARY KEY REFERENCES sessions(session_id), ticket TEXT NOT NULL UNIQUE,
  state TEXT NOT NULL, created_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS runtime_terminals (
  session_id TEXT PRIMARY KEY REFERENCES runtime_openings(session_id) ON DELETE CASCADE,
  tty TEXT NOT NULL, pid INTEGER NOT NULL, process_start TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS runtime_starts (
  start_id TEXT PRIMARY KEY, project_id TEXT NOT NULL REFERENCES projects(project_id), task_id TEXT NOT NULL REFERENCES tasks(task_id),
  role_id TEXT NOT NULL REFERENCES roles(role_id), installation_id TEXT NOT NULL REFERENCES runtimes(installation_id),
  session_id TEXT REFERENCES sessions(session_id), request_id TEXT NOT NULL, workdir TEXT NOT NULL, state TEXT NOT NULL,
  model TEXT, effort TEXT, prompt TEXT, policy_revision INTEGER, detail TEXT, created_at TEXT NOT NULL,
  UNIQUE(project_id,request_id)
);
CREATE TABLE IF NOT EXISTS runtime_launches (
  attempt_id TEXT PRIMARY KEY REFERENCES attempts(attempt_id), session_id TEXT NOT NULL REFERENCES sessions(session_id),
  state TEXT NOT NULL, created_at TEXT NOT NULL, observed_at TEXT NOT NULL,
  model TEXT, effort TEXT, packet TEXT, detail TEXT
);
"""
KNOWN = ('codex', 'agy', 'claude')
PROFILE_ENV = {'codex': 'CODEX_HOME', 'claude': 'CLAUDE_CONFIG_DIR'}
SAFE_NATIVE = re.compile(r'[A-Za-z0-9][A-Za-z0-9._:-]{0,255}\Z')


def _text(p, key, *aliases):
    for name in (key, *aliases):
        value = p.get(name)
        if isinstance(value, str) and value.strip() and len(value) <= 4096 and not any(ord(c) < 32 for c in value):
            return value
    raise WorkspaceError('INVALID_INPUT', f'Missing or invalid {key}')


def _one(db, sql, args, entity):
    row = db.execute(sql, args).fetchone()
    if row is None:
        raise WorkspaceError('NOT_FOUND', f'{entity} was not found')
    return dict(row)


def _runtime(db, key):
    return _one(db, 'SELECT * FROM runtimes WHERE installation_id=?', (key,), 'Runtime')


def _fingerprint(path):
    try:
        st = Path(path).stat()
        if not Path(path).is_file() or not os.access(path, os.X_OK):
            return None
        return f'{st.st_dev}:{st.st_ino}:{st.st_mtime_ns}:{st.st_size}'
    except OSError:
        return None


def _view(row):
    row = dict(row)
    row['capabilities'] = json.loads(row['capabilities'])
    row['available'] = bool(_fingerprint(row['path']))
    row['fresh'] = bool(row['fingerprint'] and row['fingerprint'] == _fingerprint(row['path']))
    if not row['fresh']:
        row['capabilities'] = {cap: 'unknown' for cap in row['capabilities']}
    row['platform'] = platform.system()
    row['evidence'] = 'local CLI help and version' if row['fresh'] else 'not probed or installation changed'
    return row


def _registration(p):
    adapter = _text(p, 'adapter')
    path = Path(_text(p, 'path')).expanduser()
    if not path.is_absolute() or not _fingerprint(path):
        raise WorkspaceError('INVALID_INPUT', 'Runtime path must name an absolute executable file')
    path = str(path)
    profile = p.get('profile') or 'default'
    profile_dir = p.get('profile_dir')
    if profile_dir:
        directory = Path(_text(p, 'profile_dir')).expanduser()
        if not directory.is_absolute() or not directory.is_dir() or adapter not in PROFILE_ENV:
            raise WorkspaceError('INVALID_INPUT', 'This adapter needs a supported, existing profile directory')
        profile_dir = str(directory.resolve())
    elif adapter in PROFILE_ENV:
        selected = os.environ.get(PROFILE_ENV[adapter])
        profile_dir = str(Path(selected or Path.home() / ('.' + adapter)).expanduser().resolve())
    elif profile != 'default' and adapter in KNOWN:
        raise WorkspaceError('CAPABILITY_UNAVAILABLE', 'This adapter cannot select a named CLI profile')
    if not isinstance(profile, str) or not profile.strip() or len(profile) > 255:
        raise WorkspaceError('INVALID_INPUT', 'Invalid profile name')
    return dict(adapter=adapter, path=path, profile=profile, profile_dir=profile_dir)


def _existing_registration(db, definition):
    for row in db.execute('SELECT * FROM runtimes WHERE adapter=? AND profile=?',
                          (definition['adapter'], definition['profile'])):
        if os.path.realpath(row['path']) == os.path.realpath(definition['path']):
            if row['profile_dir'] != definition['profile_dir']:
                raise WorkspaceError('VERSION_CONFLICT', 'The registered profile points to a different configuration directory')
            return dict(row)
    return None


def _save_registration(db, definition):
    existing = _existing_registration(db, definition)
    if existing:
        return _view(existing)
    key = uid()
    db.execute('INSERT INTO runtimes(installation_id,adapter,path,profile,profile_dir) VALUES(?,?,?,?,?)',
               (key, definition['adapter'], definition['path'], definition['profile'], definition['profile_dir']))
    return _view(_runtime(db, key))


def _environment(runtime):
    env = os.environ.copy()
    if runtime.get('installation_id'):
        env['CREW_INSTALLATION_ID'] = runtime['installation_id']
    else:
        env.pop('CREW_INSTALLATION_ID', None)
    env.pop('CREW_ATTEMPT_ID', None)
    key = PROFILE_ENV.get(runtime['adapter'])
    if key and runtime.get('profile_dir'):
        env[key] = runtime['profile_dir']
    return env


def _help(runtime, args):
    # Read only a bounded amount, including tools (such as agy) that write help to stderr.
    with tempfile.TemporaryFile() as output:
        try:
            result = subprocess.run([runtime['path'], *args], stdin=subprocess.DEVNULL, stdout=output,
                                    stderr=subprocess.STDOUT, env=_environment(runtime), timeout=2, check=False)
        except (OSError, subprocess.TimeoutExpired):
            return ''
        output.seek(0)
        return output.read(128 * 1024).decode('utf-8', 'replace') if result.returncode == 0 else ''


def _measure(runtime):
    adapter = runtime['adapter']
    before = _fingerprint(runtime['path'])
    version = _help(runtime, ['--version'])
    match = re.search(r'\b\d+\.\d+(?:\.\d+)?(?:[-+][\w.-]+)?', version)
    version = match.group() if match else None
    caps = dict(focus='declared' if sys.platform == 'darwin' and Path('/usr/bin/osascript').is_file() else 'unsupported', resume='unknown', start='unknown', dispatch='unknown', compact='unknown',
                model='unknown', effort='unknown', cancel='unknown', locate='verified')
    if version and adapter in KNOWN:
        help_text = _help(runtime, ['resume', '--help'] if adapter == 'codex' else ['--help'])
        token = {'codex': 'SESSION_ID', 'agy': '--conversation', 'claude': '--resume'}[adapter]
        if token in help_text:
            caps['resume'] = 'declared'
            dispatch_help = _help(runtime, ['exec', 'resume', '--help']) if adapter == 'codex' else help_text
            switches = {'codex': ('SESSION_ID', '--json'), 'agy': ('--print', '--output-format'),
                        'claude': ('--print', '--output-format')}[adapter]
            if all(s in dispatch_help for s in switches):
                caps['dispatch'] = 'declared'
            new_help = _help(runtime, ['exec', '--help']) if adapter == 'codex' else dispatch_help
            start_flags = ('--json',) if adapter == 'codex' else ('--print', '--output-format')
            if all(s in new_help for s in start_flags):
                caps['start'] = 'declared'
            for key in ('model', 'effort'):
                flag = '--' + key
                if key == 'effort' and adapter == 'codex':
                    flag = '--config'
                caps[key] = 'declared' if flag in dispatch_help and flag in new_help else 'unsupported'
    if before != _fingerprint(runtime['path']):
        raise WorkspaceError('VERSION_CONFLICT', 'Runtime changed during its capability probe')
    return dict(snapshot=runtime, file_identity=before, version=version, caps=caps, at=now())


def _runtime_list(db, p):
    return {'items': [_view(row) for row in db.execute('SELECT * FROM runtimes ORDER BY adapter,path,profile')]}


def needs_probe(command, p):
    return command == 'runtime.probe' or (command in ('runtime.register','runtime.list') and p.get('probe') is True)


def _candidate(db, p):
    definition = _registration(p)
    existing = _existing_registration(db, definition)
    # A discovered binary has no durable installation ID until the final transaction.
    return existing or dict(definition, installation_id=None, probed_at=None)


def prepare_probes(db, command, p):
    """Snapshot identities and run help/version without keeping any SQLite transaction open."""
    if db.in_transaction:
        raise WorkspaceError('INVALID_STATE', 'CLI capability probing requires a connection outside a transaction')
    if command == 'runtime.probe':
        rows = [_runtime(db, _text(p, 'installation_id', 'runtime', 'id'))]
    elif command == 'runtime.register':
        rows = [_candidate(db, p)]
    else:
        rows = list(map(dict, db.execute('SELECT * FROM runtimes ORDER BY adapter,path,profile').fetchall()))
        rows = [row for row in rows if row['adapter'] in KNOWN]
        seen = {(row['adapter'], os.path.realpath(row['path']), row['profile']) for row in rows}
        for directory in os.get_exec_path():
            if not os.path.isabs(directory):
                continue
            for adapter in KNOWN:
                path = os.path.join(directory, adapter)
                key = adapter, os.path.realpath(path), 'default'
                if key not in seen and _fingerprint(path):
                    rows.append(_candidate(db, dict(adapter=adapter,path=path)))
                    seen.add(key)
    return [_measure(row) for row in rows]


def apply_probes(db, command, p, prepared):
    """Publish checked evidence while holding only the short final write transaction."""
    result = None
    for measurement in prepared:
        snap = measurement['snapshot']
        if snap['installation_id']:
            row = _runtime(db, snap['installation_id'])
        else:
            row = _save_registration(db, snap)
        keys = ('adapter', 'profile', 'profile_dir')
        if (any(snap[k] != row[k] for k in keys)
                or os.path.realpath(row['path']) != os.path.realpath(snap['path'])
                or _fingerprint(row['path']) != measurement['file_identity']):
            raise WorkspaceError('VERSION_CONFLICT', 'Installation changed before its capability evidence could be saved')
        # Concurrent probes of the same binary may finish out of order. A result
        # committed after our snapshot wins; its evidence applies to the same file.
        if row['probed_at'] == snap['probed_at'] or row['fingerprint'] != measurement['file_identity']:
            db.execute('UPDATE runtimes SET version=?,capabilities=?,fingerprint=?,probed_at=? WHERE installation_id=?',
                       (measurement['version'], json.dumps(measurement['caps']),
                        measurement['file_identity'] if measurement['version'] else None,
                        measurement['at'], row['installation_id']))
        result = _view(_runtime(db, row['installation_id']))
    return _runtime_list(db, p) if command == 'runtime.list' else result


def _member(db, project, role):
    _one(db, 'SELECT role_id FROM memberships WHERE project_id=? AND role_id=?', (project, role), 'Project member')


def _session_bind(db, p):
    project, role = _text(p, 'project_id'), _text(p, 'role_id', 'role')
    _member(db, project, role)
    task = p.get('task_id') or p.get('task')
    if task:
        _one(db, 'SELECT task_id FROM tasks WHERE project_id=? AND task_id=?', (project, task), 'Project task')
    runtime = _runtime(db, _text(p, 'installation_id', 'runtime'))
    native = _text(p, 'native_id')
    if not SAFE_NATIVE.fullmatch(native):
        raise WorkspaceError('INVALID_INPUT', 'Supply an exact native session identifier')
    root = _one(db, 'SELECT root FROM projects WHERE project_id=?', (project,), 'Project')['root']
    workdir = Path(p.get('workdir') or root).expanduser().resolve()
    if not workdir.is_dir():
        raise WorkspaceError('INVALID_INPUT', 'Session working directory does not exist')
    from . import catalog
    if catalog.handle(db, 'project.resolve', {'path': str(workdir)})['project_id'] != project:
        raise WorkspaceError('INVALID_INPUT', 'Session working directory belongs to another project')
    state = p.get('state') or 'unknown'
    if state not in ('idle', 'running', 'unknown', 'stopped'):
        raise WorkspaceError('INVALID_INPUT', 'Unknown native session state')
    found = db.execute('SELECT * FROM sessions WHERE installation_id=? AND native_id=?',
                       (runtime['installation_id'], native)).fetchone()
    if found:
        if found['workdir'] != str(workdir):
            raise WorkspaceError('VERSION_CONFLICT', 'This native session is bound to another working directory')
        key = found['session_id']
        if 'state' in p:
            db.execute('UPDATE sessions SET state=?, observed_at=? WHERE session_id=?', (state, now(), key))
    else:
        key = uid()
        db.execute('INSERT INTO sessions(session_id,installation_id,native_id,workdir,state,observed_at) VALUES(?,?,?,?,?,?)',
                   (key, runtime['installation_id'], native, str(workdir), state, now()))
    if task:
        db.execute('INSERT OR IGNORE INTO session_links(project_id,task_id,role_id,session_id) VALUES(?,?,?,?)',
                   (project, task, role, key))
    binding = _binding(db, {'project_id': project, 'role_id': role, 'session_id': key,
                            'source': p.get('source') or f'session:{key}'})
    return dict(_one(db, 'SELECT * FROM sessions WHERE session_id=?', (key,), 'Session'),
                project_id=project, task_id=task, role_id=role, binding_id=binding['binding_id'])


def _binding(db, p):
    project, role = _text(p, 'project_id'), _text(p, 'role_id', 'role')
    _member(db, project, role)
    source = _text(p, 'source', 'endpoint')
    session = p.get('session_id') or p.get('session')
    if session:
        native = _one(db, 'SELECT * FROM sessions WHERE session_id=?', (session,), 'Session')
        from . import catalog
        if catalog.handle(db, 'project.resolve', {'path': native['workdir']})['project_id'] != project:
            raise WorkspaceError('INVALID_INPUT', 'Session belongs to another project')
        conflict = db.execute('SELECT 1 FROM bindings WHERE project_id=? AND session_id=? AND role_id<>?',
                              (project, session, role)).fetchone()
        if conflict:
            raise WorkspaceError('VERSION_CONFLICT', 'This native session is bound to a different project member')
    row = db.execute('SELECT * FROM bindings WHERE project_id=? AND source=?', (project, source)).fetchone()
    if row:
        if row['role_id'] != role or row['session_id'] != session:
            raise WorkspaceError('VERSION_CONFLICT', 'This project source is already bound to a different role or session')
        return dict(row)
    key = uid()
    db.execute('INSERT INTO bindings(binding_id,project_id,role_id,source,session_id) VALUES(?,?,?,?,?)',
               (key, project, role, source, session))
    return _one(db, 'SELECT * FROM bindings WHERE binding_id=?', (key,), 'Binding')


def _bindings(db, p):
    rows = db.execute('SELECT * FROM bindings WHERE project_id=? AND (? IS NULL OR role_id=?) ORDER BY source',
                      (_text(p, 'project_id'), p.get('role_id'), p.get('role_id')))
    return {'items': list(map(dict, rows))}


def _sessions(db, p):
    project = _text(p, 'project_id')
    task, role = p.get('task_id') or p.get('task'), p.get('role_id') or p.get('role')
    link_table = 'session_links' if task else 'bindings'
    sql = (f'SELECT DISTINCT s.*, x.role_id, r.adapter FROM {link_table} x '
           'JOIN sessions s USING(session_id) JOIN runtimes r USING(installation_id) '
           'WHERE x.project_id=? AND (? IS NULL OR x.role_id=?)')
    params = (project, role, role)
    if task:
        sql += ' AND x.task_id=?'
        params += (task,)
    result = {'items': list(map(dict, db.execute(sql + ' ORDER BY s.session_id', params)))}
    starts = db.execute('''SELECT start_id,task_id,role_id,installation_id,session_id,state,detail,created_at
                          FROM runtime_starts WHERE project_id=? AND (? IS NULL OR task_id=?)
                          AND (? IS NULL OR role_id=?) ORDER BY created_at DESC LIMIT 100''',
                       (project, task, task, role, role))
    result['starts'] = list(map(dict, starts))
    return result


def _resume_argv(runtime, native):
    if not SAFE_NATIVE.fullmatch(native) or runtime['adapter'] not in KNOWN:
        return []
    flag = {'codex': 'resume', 'claude': '--resume', 'agy': '--conversation'}[runtime['adapter']]
    return [runtime['path'], flag, native]


def _opening(db, p):
    task, role = _text(p, 'task_id', 'task'), _text(p, 'role_id', 'role')
    project = _one(db, 'SELECT project_id FROM tasks WHERE task_id=?', (task,), 'Task')['project_id']
    if p.get('project_id') and project != p['project_id']:
        raise WorkspaceError('NOT_FOUND', 'Task belongs to another project')
    matches = _sessions(db, {'project_id': project, 'task_id': task, 'role_id': role})['items']
    attempt = p.get('attempt_id') or p.get('attempt')
    target = p.get('session_id') or p.get('session')
    if attempt:
        found = _one(db, 'SELECT session_id FROM attempts WHERE attempt_id=? AND task_id=? AND role_id=?',
                     (attempt, task, role), 'Task assignment')
        if target and target != found['session_id']:
            raise WorkspaceError('INVALID_INPUT', 'Assignment and requested session differ')
        target = found['session_id']
    if target or attempt:
        matches = [s for s in matches if s['session_id'] == target]
    if not matches:
        raise WorkspaceError('NOT_FOUND', 'No linked session for this task and role')
    if len(matches) > 1:
        raise WorkspaceError('AMBIGUOUS_TARGET', 'Choose a session or assignment: ' + ', '.join(s['session_id'] for s in matches))
    session = matches[0]
    runtime = _view(_runtime(db, session['installation_id']))
    argv = _resume_argv(runtime, session['native_id'])
    occupied = db.execute("SELECT 1 FROM attempts WHERE session_id=? AND run_state IN ('dispatch_pending','running','cancelling','unknown')",
                          (session['session_id'],)).fetchone()
    opening = db.execute('SELECT state FROM runtime_openings WHERE session_id=?', (session['session_id'],)).fetchone()
    reason = None
    focus = _focus_target(db, session['session_id']) if opening else None
    if focus:
        return {**session, 'action':'focus', 'reason':None, 'role_id':role, 'task_id':task, 'project_id':project,
                'argv':[], 'adapter':runtime['adapter'], 'profile':runtime['profile'], 'executed':False}
    if opening:
        argv = []
        reason = ('Terminal is waiting to enter the session; check the terminal and any automation prompt'
                  if opening['state'] == 'reserved' else
                  'A session opening is recorded, but its terminal cannot be verified; check the existing terminal')
    elif occupied or session['state'] not in ('idle','stopped'):
        reason = 'Session is busy or its idle state is unconfirmed'
    elif not argv or runtime['capabilities'].get('resume') not in ('declared', 'verified'):
        reason = 'Installed CLI has no confirmed ID-based resume syntax; probe its capabilities'
    return {**session, 'action': 'locate' if reason else 'resume', 'reason': reason, 'role_id': role,
            'task_id': task, 'project_id': project, 'argv': argv, 'adapter': runtime['adapter'],
            'profile': runtime['profile'], 'executed': False}


def handle(db, command, p):
    if command == 'session.start':
        return _prepare_start(db, p)
    if needs_probe(command, p):
        prepared = prepare_probes(db, command, p)
        db.execute('BEGIN IMMEDIATE')
        try:
            result = apply_probes(db, command, p, prepared)
            db.commit()
            return result
        except BaseException:
            db.rollback()
            raise
    if command == 'runtime.register':
        return _save_registration(db, _registration(p))
    actions = {'runtime.list': _runtime_list, 'session.bind': _session_bind, 'session.list': _sessions,
               'session.open': _opening, 'binding.bind': _binding, 'binding.list': _bindings}
    if command in actions:
        return actions[command](db, p)
    raise WorkspaceError('INVALID_INPUT', f'Unknown runtime command {command}')


def _database_file(db):
    path = db.execute('PRAGMA database_list').fetchone()['file']
    if not path:
        raise WorkspaceError('CAPABILITY_UNAVAILABLE', 'A durable workspace is required for native session actions')
    return path


def _background(argv):
    # The desktop/API process may outlive a worker; reap completed children.
    proc = subprocess.Popen(argv, stdin=subprocess.DEVNULL, stdout=subprocess.DEVNULL,
                            stderr=subprocess.DEVNULL, start_new_session=True)
    threading.Thread(target=proc.wait, daemon=True).start()


def _desktop_launcher(command):
    if sys.platform == 'darwin' and Path('/usr/bin/osascript').is_file():
        script = ('on run argv\n'
                  'tell application "Terminal"\nactivate\ndo script (item 1 of argv)\nend tell\nend run')
        return ['/usr/bin/osascript', '-e', script, '--', shlex.join(command)]
    if os.environ.get('DISPLAY') or os.environ.get('WAYLAND_DISPLAY'):
        for name, flag in [('x-terminal-emulator', '-e'), ('gnome-terminal', '--'), ('konsole', '-e'),
                           ('xterm', '-e')]:
            executable = shutil.which(name)
            if executable:
                return [executable, flag, *command]
    return None


def _terminal_command(path, ticket):
    return [sys.executable, str(Path(__file__).resolve()), 'open', path, ticket]


def _release_terminal_reservation(db, ticket):
    db.execute("DELETE FROM runtime_openings WHERE ticket=? AND state='reserved'", (ticket,))
    db.commit()


def _launch_desktop(db, ticket):
    """Observe the launcher in a detached worker that survives the request process."""
    if not db.execute("SELECT 1 FROM runtime_openings WHERE ticket=? AND state='reserved'", (ticket,)).fetchone():
        return 0
    launcher = _desktop_launcher(_terminal_command(_database_file(db), ticket))
    try:
        # A clean exit is only a launch acknowledgement. A signal leaves delivery uncertain.
        if launcher and subprocess.call(launcher) <= 0:
            return 0
    except OSError:
        pass
    # If the terminal already claimed this ticket, it now owns the opening.
    # If it arrives after release, it cannot use this ticket to start a native CLI.
    _release_terminal_reservation(db, ticket)
    return 1


def _process_start(pid, tty):
    """Match both process birth time and controlling TTY before reusing a terminal."""
    if not isinstance(pid, int) or pid <= 0 or not isinstance(tty, str) or not tty.startswith('/dev/'):
        return None
    try:
        result = subprocess.run(['/bin/ps', '-p', str(pid), '-o', 'tty=', '-o', 'lstart='],
                                capture_output=True, text=True, timeout=.5,
                                env=dict(os.environ, LC_ALL='C'))
    except (OSError, subprocess.TimeoutExpired):
        return None
    if result.returncode != 0:
        return None
    fields = result.stdout.strip().split(None, 1)
    if len(fields) == 2 and fields[0] == tty.removeprefix('/dev/'):
        return fields[1]
    return None


def _focus_target(db, session):
    if sys.platform != 'darwin':
        return None
    row = db.execute("""SELECT tty,pid,process_start FROM runtime_terminals JOIN runtime_openings USING(session_id)
                        WHERE session_id=? AND state='opened'""", (session,)).fetchone()
    if row and _process_start(row['pid'], row['tty']) == row['process_start']:
        return row['tty']
    return None


def _focus_terminal(db, target):
    tty = _focus_target(db, target['session_id'])
    if tty:
        script = ('on run argv\nset targetTty to item 1 of argv\ntell application "Terminal"\n'
                  'repeat with w in windows\nrepeat with t in tabs of w\n'
                  'if tty of t is targetTty then\nset selected tab of w to t\nset index of w to 1\n'
                  'activate\nreturn "focused"\nend if\nend repeat\nend repeat\n'
                  'end tell\nreturn "absent"\nend run')
        try:
            result = subprocess.run(['/usr/bin/osascript', '-e', script, '--', tty],
                                    capture_output=True, text=True, timeout=5)
            if result.returncode == 0 and result.stdout.strip() == 'focused':
                return dict(target, executed=True)
        except (OSError, subprocess.TimeoutExpired):
            pass
    return dict(target, action='locate', reason='The verified terminal tab could not be focused')


def _remember_terminal(db, session, pid):
    if sys.platform != 'darwin' or os.environ.get('TERM_PROGRAM') != 'Apple_Terminal':
        return
    try:
        tty = os.ttyname(0)
    except OSError:
        return
    start = _process_start(pid, tty)
    if start:
        db.execute('INSERT OR REPLACE INTO runtime_terminals VALUES(?,?,?,?)', (session, tty, pid, start))
        db.commit()


def _interactive(db, ticket):
    # The internal 'open' entry point accepts either a terminal ticket or its launcher worker.
    if ticket.startswith('desktop:'):
        return _launch_desktop(db, ticket.removeprefix('desktop:'))
    db.execute('BEGIN IMMEDIATE')
    try:
        row = _one(db, '''SELECT s.*,o.state AS opening_state FROM runtime_openings o JOIN sessions s
                          USING(session_id) WHERE o.ticket=?''', (ticket,), 'Session opening')
        if row['opening_state'] != 'reserved':
            raise WorkspaceError('RECONCILE_REQUIRED', 'This opening was already claimed')
        runtime = _view(_runtime(db, row['installation_id']))
        occupied = db.execute("SELECT 1 FROM attempts WHERE session_id=? AND run_state IN ('dispatch_pending','running','cancelling','unknown')",
                              (row['session_id'],)).fetchone()
        if occupied or row['state'] not in ('idle', 'stopped') or not runtime['fresh']:
            _release_terminal_reservation(db, ticket)
            raise WorkspaceError('RECONCILE_REQUIRED', 'Session or installation changed before opening')
        db.execute("UPDATE runtime_openings SET state='opened' WHERE ticket=?", (ticket,))
        db.commit()
    except BaseException:
        db.rollback()
        raise
    try:
        with subprocess.Popen(_resume_argv(runtime, row['native_id']), cwd=row['workdir'], env=_environment(runtime)) as proc:
            _remember_terminal(db, row['session_id'], proc.pid)
            return proc.wait()
    except OSError as exc:
        raise WorkspaceError('CAPABILITY_UNAVAILABLE', f'Cannot open the session: {exc}') from exc
    finally:
        db.execute('DELETE FROM runtime_openings WHERE ticket=?', (ticket,))
        db.commit()


def open_session(db, params, *, terminal=None):
    """Open one explicitly selected session after the request transaction commits."""
    db.execute('BEGIN IMMEDIATE')
    ticket = uid()
    try:
        target = _opening(db, params)
        if target['action'] == 'focus':
            db.commit()
            return _focus_terminal(db, target)
        if target['action'] == 'locate':
            db.commit()
            return target
        current = terminal in (True, 'current') or terminal is None and sys.stdin.isatty()
        if current and not (sys.stdin.isatty() and sys.stdout.isatty()):
            db.commit()
            return dict(target, action='locate', reason='An attached interactive terminal is required')
        if not current:
            path = _database_file(db)
            if not _desktop_launcher(_terminal_command(path, ticket)):
                db.commit()
                return dict(target, action='locate', reason='No graphical terminal available; run the exact command in a terminal')
        db.execute("INSERT INTO runtime_openings(session_id,ticket,state,created_at) VALUES(?,?,'reserved',?)", (target['session_id'], ticket, now()))
        db.commit()
    except BaseException:
        db.rollback()
        raise
    if current:
        code = _interactive(db, ticket)
        return dict(target, executed=True, exit_code=code)
    try:
        _background(_terminal_command(path, 'desktop:' + ticket))
    except OSError as exc:
        _release_terminal_reservation(db, ticket)
        raise WorkspaceError('CAPABILITY_UNAVAILABLE', f'Cannot start a graphical terminal; retry or use an attached terminal ({exc})') from exc
    return dict(target, action='open_requested', executed=False, argv=[],
                reason='Terminal launch requested; native session entry is pending')


def _validate_options(runtime, model, effort):
    for name, value in (('model', model), ('effort', effort)):
        if value is None:
            continue
        if not isinstance(value, str) or not re.fullmatch(r'[A-Za-z0-9][A-Za-z0-9._:/@+-]{0,255}', value):
            raise WorkspaceError('INVALID_INPUT', f'Invalid {name} identifier')
        if runtime['capabilities'].get(name) not in ('declared', 'verified'):
            raise WorkspaceError('CAPABILITY_UNAVAILABLE', f"This installation does not advertise a separate {name} option. Check the route and the selected CLI version.")


def _dispatch_argv(runtime, native, model, effort, packet):
    path, adapter = runtime['path'], runtime['adapter']
    if native is not None and not SAFE_NATIVE.fullmatch(native):
        raise WorkspaceError('INVALID_INPUT', 'Invalid native session identifier')
    _validate_options(runtime, model, effort)
    if adapter == 'codex':
        argv = [path, 'exec', *(['resume'] if native else []), '--json']
        if model:
            argv += ['--model', model]
        if effort:
            argv += ['-c', 'model_reasoning_effort=' + json.dumps(effort)]
        return [*argv, *([native] if native else []), '-'], packet
    if adapter == 'claude':
        argv = [path, *(['--resume', native] if native else []), '--print', '--output-format', 'stream-json', '--verbose']
    elif adapter == 'agy':
        argv = [path, *(['--conversation', native] if native else []), '--output-format', 'stream-json']
    else:
        raise WorkspaceError('CAPABILITY_UNAVAILABLE', 'This adapter provides manual handoff only')
    if model:
        argv += ['--model', model]
    if effort:
        argv += ['--effort', effort]
    if adapter == 'agy':
        # The documented agy print mode accepts its prompt as an argument.
        return [*argv, '--print', packet], None
    return argv, packet


def _record_launch(db, attempt_id, state, detail=None):
    stamp = now()
    finished = stamp if state in ('not_started', 'stopped', 'failed') else None
    db.execute('UPDATE runtime_launches SET state=?,detail=?,observed_at=?,finished_at=coalesce(finished_at,?) '
               'WHERE attempt_id=?', (state, detail, stamp, finished, attempt_id))


def _launch_view(db, attempt_id):
    return _one(db, '''SELECT attempt_id, session_id, state, detail, created_at, observed_at FROM runtime_launches
                       WHERE attempt_id=?''', (attempt_id,), 'Launch')


def launch_status(db, attempt_id):
    if db.execute('SELECT 1 FROM runtime_launches WHERE attempt_id=?', (attempt_id,)).fetchone():
        return _launch_view(db, attempt_id)
    return None


def _dispatch_processes(launch):
    # Once claimed, the packet has been consumed. The same private column now
    # holds the process IDs needed to check ownership after a worker crash.
    evidence = json.loads(launch['packet'] or '{}') if launch['state'] != 'reserved' else {}
    if isinstance(evidence, dict):
        return evidence
    return {}


def _process_alive(pid, *, group=False):
    if type(pid) is not int or pid <= 0:
        return False
    try:
        (os.killpg if group else os.kill)(pid, 0)
    except ProcessLookupError:
        return False
    except PermissionError:
        pass
    return True


def dispatch_process_alive(launch):
    evidence = _dispatch_processes(launch)
    return (_process_alive(evidence.get('worker_pid')) or
            _process_alive(evidence.get('process_group'), group=True))


def lost_dispatches(db, project_id, task_id=None):
    from .task_engine import LIVE

    return [dict(row) for row in db.execute(
        """SELECT l.*,a.task_id FROM runtime_launches l JOIN attempts a USING(attempt_id)
           JOIN tasks t USING(task_id) WHERE t.project_id=? AND (? IS NULL OR t.task_id=?)
           AND l.state IN ('awaiting_receipt','running') AND a.run_state IN (?,?,?,?)
           AND NOT EXISTS (SELECT 1 FROM workspace_cutovers c WHERE c.project_id=t.project_id
             AND c.mode='legacy' AND c.rollback_path IS NOT NULL)
           AND NOT EXISTS (SELECT 1 FROM events e WHERE e.task_id=a.task_id AND e.attempt_id=a.attempt_id
             AND e.source='native_cli' AND e.source_event_key='launch/' || a.attempt_id || '/worker_lost')""",
        (project_id, task_id, task_id, *LIVE),
    ) if not _process_alive(_dispatch_processes(row).get('worker_pid'))]


def observe_lost_dispatch(db, launch, *, detail='Dispatch worker disappeared; verify the native session before retrying'):
    # The worker may be gone while the native host keeps running. Until verified
    # exit, keep the session and role occupied and never consume the packet again.
    _task_observation(db, launch, 'unknown', key='worker_lost', detail=detail)


def reconcile_legacy_dispatch(db, attempt_id):
    """An older caller could commit an assignment before writing launch intent."""
    from .task_engine import LIVE

    attempt = db.execute("""SELECT a.* FROM attempts a LEFT JOIN runtime_launches l USING(attempt_id)
                            WHERE a.attempt_id=? AND l.attempt_id IS NULL AND a.run_state IN (?,?,?,?)""",
                         (attempt_id, *LIVE)).fetchone()
    if attempt:
        stamp = now()
        db.execute("""INSERT INTO runtime_launches(attempt_id,session_id,state,created_at,observed_at)
                      VALUES(?,?,'unknown',?,?)""", (attempt_id, attempt['session_id'], stamp, stamp))
        observe_lost_dispatch(db, attempt, detail='Legacy dispatch has no launch reservation; verify before retrying')


def _task_observation(db, attempt, event_type, *, key=None, detail=None, process_exited=False, never_started=False):
    from . import task_engine
    project = _one(db, 'SELECT project_id FROM tasks WHERE task_id=?', (attempt['task_id'],), 'Task')['project_id']
    p = {'project_id': project, 'task_id': attempt['task_id'], 'attempt_id': attempt['attempt_id'], 'session_id': attempt['session_id'],
         'type': 'attempt.' + event_type, 'source': 'native_cli',
         'source_event_key': f"launch/{attempt['attempt_id']}/{key or event_type}",
         'payload': {'message': detail} if detail else {}}
    task_engine.observe(db, task_engine.get_task(db, p), p, process_exited=process_exited, never_started=never_started)


def _record_dispatch_outcome(db, attempt, state, event_type, detail):
    launch = _launch_view(db, attempt['attempt_id'])
    if launch['state'] in ('not_started', 'stopped', 'failed'):
        return
    _task_observation(db, attempt, event_type, detail=detail, process_exited=state != 'running',
                      never_started=state == 'not_started')
    _record_launch(db, attempt['attempt_id'], state, detail)
    if state in ('not_started', 'stopped', 'failed'):
        db.execute('UPDATE runtime_launches SET packet=NULL WHERE attempt_id=?', (attempt['attempt_id'],))


def _set_launch_state(db, attempt, state, *, event_type, detail=None):
    with db:
        db.execute('BEGIN IMMEDIATE')
        _record_dispatch_outcome(db, attempt, state, event_type, detail)


def _native_id(adapter, event):
    """Accept native identity envelopes only; arbitrary model/tool content is never evidence."""
    if not isinstance(event, dict):
        return None
    if adapter == 'agy' and 'event' in event:
        name = event['event']
        if name == 'init':
            receipt = event
        elif name == 'result':
            receipt = event.get('result')
        else:
            return None
        native = receipt.get('conversation_id') if isinstance(receipt, dict) else None
        return native if isinstance(native, str) and native else None
    kind = event.get('type')
    if adapter == 'codex' and kind == 'thread.started':
        return event.get('thread_id')
    if adapter == 'claude' and ((kind == 'system' and event.get('subtype') == 'init') or kind == 'result'):
        return event.get('session_id')
    if adapter == 'agy' and kind in ('init', 'result', 'system') and (kind != 'system' or event.get('subtype') == 'init'):
        return event.get('conversation_id') or event.get('session_id')
    return None


def _native_ids(stream, adapter):
    limit = 1024 * 1024
    while line := stream.readline(limit):
        if len(line) == limit and not line.endswith(b'\n'):
            while line and not line.endswith(b'\n'):
                line = stream.readline(limit)
            continue
        try:
            event = json.loads(line)
        except (ValueError, UnicodeError, RecursionError):
            continue
        native = _native_id(adapter, event)
        if isinstance(native, str):
            yield native


def _monitor(db, attempt, process, runtime, session):
    # Keep stdout draining independently of cancellation checks, including a silent host.
    events = queue.Queue()
    def read_ids():
        try:
            for native in _native_ids(process.stdout, runtime['adapter']):
                events.put(native)
        finally:
            events.put(None)
    threading.Thread(target=read_ids, daemon=True).start()
    verified = mismatched = False
    deadline = None
    eof = False
    while not eof or process.poll() is None:
        try:
            native = events.get(timeout=0.25)
        except queue.Empty:
            native = ''
        if native is None:
            eof = True
        elif native:
            if native != session['native_id']:
                mismatched = True
            elif not verified and not mismatched:
                _set_launch_state(db, attempt, 'running', event_type='started')
                verified = True
        current = db.execute('SELECT status FROM attempts WHERE attempt_id=?', (attempt['attempt_id'],)).fetchone()
        if (mismatched or current and current[0] in ('cancelled','cancelling')) and process.poll() is None:
            if deadline is None:
                try:
                    os.killpg(process.pid, signal.SIGTERM)
                except ProcessLookupError:
                    pass
                deadline = time.monotonic() + 3
            elif time.monotonic() >= deadline:
                try:
                    os.killpg(process.pid, signal.SIGKILL)
                except ProcessLookupError:
                    pass
    return verified and not mismatched


def _dispatch_ready(attempt, task):
    return (attempt['status'] == 'dispatch_pending' and task['phase'] == 'dispatch_pending'
            and attempt.get('policy_revision', task['policy_revision']) == task['policy_revision']
            and (task.get('active_attempt_id', attempt['attempt_id']) == attempt['attempt_id']))


def _dispatch_target(db, attempt):
    session = _one(db, 'SELECT * FROM sessions WHERE session_id=?', (attempt['session_id'],), 'Session')
    runtime = _view(_runtime(db, session['installation_id']))
    if runtime['capabilities'].get('dispatch') not in ('declared', 'verified'):
        raise WorkspaceError('CAPABILITY_UNAVAILABLE', 'Probe the installation or choose a supported dispatch adapter')
    opened = db.execute('SELECT 1 FROM runtime_openings WHERE session_id=?', (session['session_id'],)).fetchone()
    if opened or session['state'] not in ('idle', 'stopped'):
        raise WorkspaceError('RECONCILE_REQUIRED', 'Another writer or unconfirmed session state prevents launch')
    if not Path(session['workdir']).is_dir():
        raise WorkspaceError('INVALID_INPUT', 'Session working directory does not exist')
    return session, runtime


# The child cannot exec the host until its process group has been committed. If
# the worker dies before authorizing it, EOF closes this path without a launch.
_DISPATCH_GATE = (
    'import os,sys\n'
    'fd = int(sys.argv[1])\n'
    "if os.read(fd, 1) == b'1':\n"
    '    os.set_inheritable(fd, False)\n'
    '    try:\n'
    '        os.execv(sys.argv[2], sys.argv[2:])\n'
    '    except OSError:\n'
    "        os.write(fd, b'0')\n"
    '        os._exit(125)\n'
)


def _authorize_dispatch_process(db, attempt_id, process_group):
    with db:
        db.execute('BEGIN IMMEDIATE')
        launch = _one(db, 'SELECT * FROM runtime_launches WHERE attempt_id=?', (attempt_id,), 'Launch')
        if launch['state'] != 'awaiting_receipt':
            return False
        attempt = _one(db, 'SELECT * FROM attempts WHERE attempt_id=?', (attempt_id,), 'Attempt')
        task = _one(db, 'SELECT * FROM tasks WHERE task_id=?', (attempt['task_id'],), 'Task')
        if not _dispatch_ready(attempt, task):
            return False
        try:
            _dispatch_target(db, attempt)
        except WorkspaceError:
            return False
        evidence = dict(_dispatch_processes(launch), process_group=process_group)
        db.execute('UPDATE runtime_launches SET packet=?,observed_at=? WHERE attempt_id=?',
                   (json.dumps(evidence), now(), attempt_id))
    return True


def _run_attempt(db, attempt_id):
    db.execute('BEGIN IMMEDIATE')
    try:
        launch = _one(db, 'SELECT * FROM runtime_launches WHERE attempt_id=?', (attempt_id,), 'Launch')
        attempt = _one(db, 'SELECT * FROM attempts WHERE attempt_id=?', (attempt_id,), 'Attempt')
        if launch['state'] != 'reserved':
            db.commit()
            return
        state = _one(db, 'SELECT * FROM tasks WHERE task_id=?', (attempt['task_id'],), 'Task')
        try:
            if not _dispatch_ready(attempt, state):
                raise WorkspaceError('STALE_ASSIGNMENT', 'The assignment or policy changed before dispatch')
            session, runtime = _dispatch_target(db, attempt)
            argv, stdin = _dispatch_argv(runtime, session['native_id'], launch['model'], launch['effort'], launch['packet'])
        except WorkspaceError as exc:
            _record_dispatch_outcome(db, attempt, 'not_started', 'failed', exc.message)
            db.commit()
            return
        # Claim once, before starting any native process.
        db.execute("UPDATE runtime_launches SET state='awaiting_receipt',packet=?,observed_at=? WHERE attempt_id=?",
                   (json.dumps({'worker_pid': os.getpid()}), now(), attempt_id))
        db.commit()
    except BaseException:
        db.rollback()
        raise
    try:
        with tempfile.TemporaryFile() as prompt:
            if stdin:
                prompt.write(stdin.encode('utf-8'))
                prompt.seek(0)
            child_gate, worker_gate = socket.socketpair()
            try:
                process = subprocess.Popen(
                    [sys.executable, '-c', _DISPATCH_GATE, str(child_gate.fileno()), *argv],
                    stdin=prompt, stdout=subprocess.PIPE, stderr=subprocess.DEVNULL, pass_fds=(child_gate.fileno(),),
                    cwd=session['workdir'], env=dict(_environment(runtime), CREW_ATTEMPT_ID=attempt_id),
                    start_new_session=True,
                )
            except BaseException:
                worker_gate.close()
                raise
            finally:
                child_gate.close()
    except OSError:
        _set_launch_state(db, attempt, 'not_started', event_type='failed', detail='Native process could not be created')
        return
    exec_failed = False
    with process, process.stdout:
        with worker_gate:
            authorized = _authorize_dispatch_process(db, attempt_id, process.pid)
            if authorized:
                try:
                    worker_gate.sendall(b'1')
                    exec_failed = worker_gate.recv(1) == b'0'
                except BrokenPipeError:
                    authorized = False
        if authorized and not exec_failed:
            verified = _monitor(db, attempt, process, runtime, session)
    if not authorized:
        _set_launch_state(db, attempt, 'not_started', event_type='failed', detail='Assignment changed before native launch')
        return
    if exec_failed:
        _set_launch_state(db, attempt, 'not_started', event_type='failed', detail='Native executable could not be started')
        return
    cancelled = db.execute('SELECT status FROM attempts WHERE attempt_id=?', (attempt_id,)).fetchone()[0] == 'cancelling'
    if _process_alive(process.pid, group=True):
        _set_launch_state(db, attempt, 'unknown', event_type='unknown', detail='Native process group may still be active')
    elif not verified:
        _set_launch_state(db, attempt, 'unknown', event_type='unknown', detail='No matching native session receipt; reconcile before retry')
    elif process.returncode == 0 or cancelled:
        _set_launch_state(db, attempt, 'stopped', event_type='stopped', detail='Native process exited; delivery requires separate evidence')
    else:
        _set_launch_state(db, attempt, 'failed', event_type='failed', detail=f'Native process exited with status {process.returncode}')


def reserve_attempt(db, attempt_id, *, packet, model=None, effort=None):
    """Record executable intent in the same transaction as the assignment."""
    assignment = _one(db, 'SELECT * FROM attempts WHERE attempt_id=?', (attempt_id,), 'Attempt')
    session, runtime = _dispatch_target(db, assignment)
    route = json.loads(assignment.get('route_json') or '{}')
    if route.get('adapter') and route['adapter'] != runtime['adapter']:
        raise WorkspaceError('ROUTE_CONFLICT', 'Selected session does not use the dispatch route adapter')
    if ((model and route.get('model') and model != route['model'])
            or (effort and route.get('effort') and effort != route['effort'])):
        raise WorkspaceError('ROUTE_CONFLICT', 'Model and effort must match the frozen dispatch route')
    model, effort = route.get('model') or model, route.get('effort') or effort
    if isinstance(packet, dict):
        packet = dict(packet, role_prompt=json.loads(assignment.get('prompt_json') or '{}'), route=route)
    payload = json.dumps(packet, ensure_ascii=False, allow_nan=False)
    if len(payload.encode()) >= 128 * 1024:
        raise WorkspaceError('INVALID_INPUT', 'Dispatch packet must be smaller than 128 KiB')
    _dispatch_argv(runtime, session['native_id'], model, effort, payload)
    _database_file(db)
    stamp = now()
    db.execute("""INSERT INTO runtime_launches(attempt_id,session_id,state,created_at,observed_at,model,effort,packet)
                  VALUES(?,?,'reserved',?,?,?,?,?)""",
               (attempt_id, session['session_id'], stamp, stamp, model, effort, payload))


def launch_attempt(db, attempt_id):
    """Wake a committed reservation. Competing workers can claim it only once."""
    if db.in_transaction:
        raise WorkspaceError('INVALID_INPUT', 'Commit the dispatch before launching its process')
    launch = launch_status(db, attempt_id)
    if launch and launch['state'] == 'reserved':
        try:
            _background([sys.executable, str(Path(__file__).resolve()), 'dispatch', _database_file(db), attempt_id])
        except OSError:
            db.execute("""UPDATE runtime_launches SET detail=?,observed_at=?
                          WHERE attempt_id=? AND state='reserved'""",
                       ('Local worker could not be started; retry the same dispatch', now(), attempt_id))
        launch = _launch_view(db, attempt_id)
    return launch


def _prepare_start(db, p):
    project, task, role = _text(p, 'project_id'), _text(p, 'task_id', 'task'), _text(p, 'role_id', 'role')
    _member(db, project, role)
    from . import catalog
    task_row = _one(db, 'SELECT * FROM tasks WHERE task_id=? AND project_id=?', (task, project), 'Project task')
    rt = _view(_runtime(db, _text(p, 'installation_id', 'runtime')))
    assigned = _one(db, 'SELECT runtime_id FROM roles WHERE role_id=?', (role,), 'Role')
    if assigned['runtime_id'] and assigned['runtime_id'] != rt['installation_id']:
        raise WorkspaceError('ROUTE_CONFLICT', 'Role uses a different runtime installation')
    task_type = 'review' if task_row['phase'] == 'waiting_review' else task_row['type']
    route = catalog.handle(db, 'route.explain', {'project_id':project, 'type':task_type, 'role_id':role})
    if route['adapter'] != rt['adapter']:
        raise WorkspaceError('ROUTE_CONFLICT', 'Selected CLI does not match the current task stage route')
    if rt['capabilities'].get('start') not in ('declared', 'verified'):
        raise WorkspaceError('CAPABILITY_UNAVAILABLE', 'Probe the selected CLI for explicit new-session support')
    model, effort = route.get('model') or None, route.get('effort') or None
    if (p.get('model') and model != p['model']) or (p.get('effort') and effort != p['effort']):
        raise WorkspaceError('ROUTE_CONFLICT', 'Choose the configured project route for the first turn')
    _validate_options(rt, model, effort)
    root = _one(db, 'SELECT root FROM projects WHERE project_id=?', (project,), 'Project')['root']
    workdir = Path(p.get('workdir') or root).expanduser().resolve()
    if not workdir.is_dir() or catalog.handle(db, 'project.resolve', {'path': str(workdir)})['project_id'] != project:
        raise WorkspaceError('INVALID_INPUT', 'Choose a registered project working directory')
    role_prompt = catalog.handle(db, 'role.prompt', {'project_id':project,'role_id':role})
    scope = json.loads(task_row['scope_json'])
    initial = {'purpose':'Initialize this Crew role and session. Wait for an assigned dispatch before executing project work.',
               'project_id':project,'task_id':task,'role_id':role,'workdir':str(workdir),
               'scope':scope, 'goal':task_row['goal'], 'acceptance':json.loads(task_row['acceptance_json']),
               'policy_revision':task_row['policy_revision'], 'route_digest':route['digest'],
               'role_prompt':role_prompt, 'initial_message':p.get('prompt')}
    if p.get('execute') is not True:
        return dict(action='create_new', executed=False, installation_id=rt['installation_id'],
                    adapter=rt['adapter'], workdir=str(workdir), project_id=project, role_id=role, task_id=task,
                    model=model, effort=effort, initial=initial)
    prompt = p.get('prompt')
    if not isinstance(prompt, str) or not prompt.strip() or len(prompt.encode('utf-8')) > 96 * 1024 or '\0' in prompt:
        raise WorkspaceError('INVALID_INPUT', 'New session requires an explicit initial prompt under 96 KiB')
    request_id = _text(p, 'request_id')
    start_id = uid()
    db.execute("""INSERT INTO runtime_starts(start_id,project_id,task_id,role_id,installation_id,workdir,
                  request_id,state,model,effort,prompt,policy_revision,created_at) VALUES(?,?,?,?,?,?,?,'reserved',?,?,?,?,?)""",
               (start_id, project, task, role, rt['installation_id'], str(workdir), request_id, model, effort, json.dumps(initial, ensure_ascii=False), task_row['policy_revision'], now()))
    return _start_view(db, start_id)


def _start_view(db, key):
    return _one(db, """SELECT start_id,session_id,project_id,task_id,role_id,installation_id,workdir,state,detail
                        FROM runtime_starts WHERE start_id=?""", (key,), 'Session creation')


def start_session(db, start_id):
    """A repeated request only reads the original creation ticket."""
    if db.in_transaction:
        raise WorkspaceError('INVALID_INPUT', 'Commit the new-session request first')
    path = _database_file(db)
    db.execute('BEGIN IMMEDIATE')
    try:
        changed = db.execute("UPDATE runtime_starts SET state='worker_requested' WHERE start_id=? AND state='reserved'",
                             (start_id,)).rowcount
        result = _start_view(db, start_id)
        db.commit()
    except BaseException:
        db.rollback()
        raise
    if changed:
        try:
            _background([sys.executable, str(Path(__file__).resolve()), 'start', path, start_id])
        except OSError:
            db.execute("UPDATE runtime_starts SET state='not_started', detail='Local worker failed',finished_at=? WHERE start_id=?", (now(), start_id))
            result = _start_view(db, start_id)
    return result


def _run_start(db, start_id):
    db.execute('BEGIN IMMEDIATE')
    try:
        row = _one(db, 'SELECT * FROM runtime_starts WHERE start_id=?', (start_id,), 'Creation ticket')
        if row['state'] != 'worker_requested':
            db.commit()
            return
        rt = _view(_runtime(db, row['installation_id']))
        revision = _one(db, 'SELECT policy_revision FROM tasks WHERE task_id=?', (row['task_id'],), 'Task')['policy_revision']
        if not rt['fresh'] or revision != row['policy_revision']:
            db.execute("UPDATE runtime_starts SET state='not_started',prompt=NULL,detail='Installation or task policy changed',finished_at=? WHERE start_id=?", (now(), start_id))
            db.commit()
            return
        argv, stdin = _dispatch_argv(rt, None, row['model'], row['effort'], row['prompt'])
        db.execute("UPDATE runtime_starts SET state='awaiting_receipt',prompt=NULL WHERE start_id=?", (start_id,))
        db.commit()
    except BaseException:
        db.rollback()
        raise
    seen = None
    invalid = False
    with tempfile.TemporaryFile() as source:
        if stdin:
            source.write(stdin.encode('utf-8'))
            source.seek(0)
        try:
            process = subprocess.Popen(argv, cwd=row['workdir'], env=_environment(rt), stdin=source,
                                       stdout=subprocess.PIPE, stderr=subprocess.DEVNULL)
        except OSError:
            db.execute("UPDATE runtime_starts SET state='not_started',detail='Native process failed to start',finished_at=? WHERE start_id=?", (now(), start_id))
            return
        with process, process.stdout:
            for native in _native_ids(process.stdout, rt['adapter']):
                if seen == native:
                    continue
                if seen or not SAFE_NATIVE.fullmatch(native):
                    invalid = True
                    process.terminate()
                    break
                seen = native
                db.execute('BEGIN IMMEDIATE')
                try:
                    if db.execute('SELECT 1 FROM sessions WHERE installation_id=? AND native_id=?',
                                  (row['installation_id'], native)).fetchone():
                        invalid = True
                    else:
                        session = _session_bind(db, dict(row, native_id=native, state='running'))
                        db.execute("UPDATE runtime_starts SET state='bound',session_id=? WHERE start_id=?",
                                   (session['session_id'], start_id))
                    db.commit()
                except BaseException:
                    db.rollback()
                    raise
                if invalid:
                    process.terminate()
                    break
    db.execute('BEGIN IMMEDIATE')
    try:
        current = _start_view(db, start_id)
        if current['session_id']:
            db.execute('UPDATE sessions SET state=?,observed_at=? WHERE session_id=?',
                       ('unknown' if invalid or process.returncode else 'idle', now(), current['session_id']))
        if not current['session_id'] or invalid or process.returncode:
            db.execute("UPDATE runtime_starts SET state='unknown',detail='New session identity or final status needs reconciliation' WHERE start_id=?",
                       (start_id,))
        else:
            db.execute("UPDATE runtime_starts SET finished_at=? WHERE start_id=?", (now(), start_id))
        db.commit()
    except BaseException:
        db.rollback()
        raise


if __name__ == '__main__':
    from contextlib import closing
    from crew.workspace import _connect
    if len(sys.argv) != 4 or sys.argv[1] not in ('open', 'dispatch', 'start'):
        sys.exit('Expected an internal opening or dispatch ticket')
    with closing(_connect(Path(sys.argv[2]))) as connection:
        if sys.argv[1] == 'open':
            sys.exit(_interactive(connection, sys.argv[3]))
        if sys.argv[1] == 'start':
            _run_start(connection, sys.argv[3])
        else:
            _run_attempt(connection, sys.argv[3])

"""Project-scoped runtime installations, session identities and local handoff."""
from datetime import datetime, timezone
import json
import os
from pathlib import Path
import platform
import queue
import re
import shlex
import shutil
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
from crew import open_tickets
from crew import process_evidence as processes, runtime_auth, workdir_identity, tickets
from crew.runtime_auth import verify_ticket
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
    return dict(adapter=adapter, path=path, profile=profile, profile_dir=profile_dir, explicit_profile_dir=bool(p.get('profile_dir')))


def _existing_registration(db, definition):
    for row in db.execute('SELECT * FROM runtimes WHERE adapter=? AND profile=?',
                          (definition['adapter'], definition['profile'])):
        if os.path.realpath(row['path']) == os.path.realpath(definition['path']):
            if row['adapter'] == 'codex' and row['profile_dir'] is None:
                if not definition.get('explicit_profile_dir'):
                    raise WorkspaceError('ROUTE_CONFLICT', 'Register Codex with an explicit profile directory')
                return dict(row)
            if row['profile_dir'] != definition['profile_dir']:
                raise WorkspaceError('VERSION_CONFLICT', 'The registered profile points to a different configuration directory')
            return dict(row)
    return None


def _save_registration(db, definition):
    existing = _existing_registration(db, definition)
    if existing:
        if existing['profile_dir'] is None and definition.get('explicit_profile_dir'):
            db.execute('UPDATE runtimes SET profile_dir=? WHERE installation_id=? AND profile_dir IS NULL',
                       (definition['profile_dir'],existing['installation_id']))
            existing = _runtime(db,existing['installation_id'])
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


def _host_command(path):
    if sys.platform == 'win32' and Path(path).suffix.lower() == '.py':
        return [sys.executable, path]
    return [path]


def _help(runtime, args):
    # Read only a bounded amount, including tools (such as agy) that write help to stderr.
    with tempfile.TemporaryFile() as output:
        try:
            result = subprocess.run([*_host_command(runtime['path']), *args], stdin=subprocess.DEVNULL, stdout=output,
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
    if existing and existing['profile_dir'] is None and definition.get('explicit_profile_dir'):
        existing = dict(existing, profile_dir=definition['profile_dir'], explicit_profile_dir=True)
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
                path = os.path.join(directory, adapter + '.exe' if os.name == 'nt' else adapter)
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
        if snap['installation_id'] and snap.get('explicit_profile_dir') and command == 'runtime.register':
            row = _save_registration(db,snap)
        elif snap['installation_id']:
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
        if (row['probed_at'] == snap['probed_at']
                or row['fingerprint'] and row['fingerprint'] != measurement['file_identity']):
            db.execute('UPDATE runtimes SET version=?,capabilities=?,fingerprint=?,probed_at=? WHERE installation_id=?',
                       (measurement['version'], json.dumps(measurement['caps']),
                        measurement['file_identity'] if measurement['version'] else None,
                        measurement['at'], row['installation_id']))
        result = _view(_runtime(db, row['installation_id']))
    return _runtime_list(db, p) if command == 'runtime.list' else result


def _member(db, project, role):
    return _one(db, 'SELECT r.* FROM memberships m JOIN roles r USING(role_id) WHERE m.project_id=? AND r.role_id=? AND r.archived=0',
                (project, role), 'Project member')


def _session_bind(db, p, *, authorized=False):
    project, role = _text(p, 'project_id'), _text(p, 'role_id', 'role')
    member = _member(db, project, role)
    task = p.get('task_id') or p.get('task')
    if task:
        _one(db, 'SELECT task_id FROM tasks WHERE project_id=? AND task_id=?', (project, task), 'Project task')
    runtime = _runtime(db, _text(p, 'installation_id', 'runtime'))
    if not authorized and member['runtime_id'] and member['runtime_id'] != runtime['installation_id']:
        raise WorkspaceError('ROUTE_CONFLICT','Role uses another runtime installation')
    if not authorized:
        runtime_auth.active(db, project)
        runtime_auth.enabled(db, project, runtime['adapter'])
    native = _text(p, 'native_id')
    if not SAFE_NATIVE.fullmatch(native):
        raise WorkspaceError('INVALID_INPUT', 'Supply an exact native session identifier')
    root = _one(db, 'SELECT root FROM projects WHERE project_id=?', (project,), 'Project')['root']
    workdir = workdir_identity.selected_path(p.get('workdir') or root)
    if not workdir.is_dir():
        raise WorkspaceError('INVALID_INPUT', 'Session working directory does not exist')
    identity = workdir_identity.collect(project,root,workdir)
    workdir_identity.verify_owner(db,project,workdir,identity)
    state = p.get('state') or 'unknown'
    if state not in ('idle', 'running', 'unknown', 'stopped'):
        raise WorkspaceError('INVALID_INPUT', 'Unknown native session state')
    found = db.execute('SELECT * FROM sessions WHERE installation_id=? AND native_id=?',
                       (runtime['installation_id'], native)).fetchone()
    if found:
        if found['workdir'] != str(workdir):
            raise WorkspaceError('VERSION_CONFLICT', 'This native session is bound to another working directory')
        workdir_identity.verify(db, project, workdir, found['workdir_identity'])
        key = found['session_id']
        if 'state' in p:
            db.execute('UPDATE sessions SET state=?, observed_at=? WHERE session_id=?', (state, now(), key))
    else:
        key = uid()
        db.execute('INSERT INTO sessions(session_id,installation_id,native_id,workdir,state,observed_at,workdir_identity,identity_rev) VALUES(?,?,?,?,?,?,?,1)',
                   (key, runtime['installation_id'], native, str(workdir), state, now(), json.dumps(identity)))
    if task:
        db.execute('INSERT OR IGNORE INTO session_links(project_id,task_id,role_id,session_id) VALUES(?,?,?,?)',
                   (project, task, role, key))
    binding = _binding(db, {'project_id': project, 'role_id': role, 'session_id': key,
                            'source': p.get('source') or f'session:{key}'}, authorized=authorized)
    return dict(_one(db, 'SELECT * FROM sessions WHERE session_id=?', (key,), 'Session'),
                project_id=project, task_id=task, role_id=role, binding_id=binding['binding_id'])


def _rebind_target(db,p):
    project = _text(p,'project_id')
    cwd = workdir_identity.selected_path(_text(p,'workdir'))
    root = _one(db,'SELECT root FROM projects WHERE project_id=?',(project,),'Project')['root']
    identity = workdir_identity.collect(project,root,cwd)
    workdir_identity.verify_owner(db,project,cwd,identity)
    return str(cwd),identity,workdir_identity.witness(identity)


def _rebind(db, p, *, target=None):
    from .task_engine import require_human_acceptance
    require_human_acceptance(p)
    project, key = _text(p, 'project_id'), _text(p, 'session_id')
    session = _one(db, 'SELECT * FROM sessions WHERE session_id=?', (key,), 'Session')
    owners = {r[0] for r in db.execute('SELECT project_id FROM bindings WHERE session_id=? UNION '
                                       'SELECT project_id FROM session_links WHERE session_id=?', (key,key))}
    if owners != {project} or session['installation_id'] != _text(p, 'installation_id') or session['native_id'] != _text(p,'native_id'):
        raise WorkspaceError('NOT_FOUND', 'Exact project, installation and native session required')
    _text(p, 'request_id')
    reason = _text(p, 'reason').strip()
    rev = p.get('expected_identity_rev')
    if type(rev) is not int or rev < 0:
        raise WorkspaceError('INVALID_INPUT', 'Provide a nonnegative identity revision')
    if rev != session['identity_rev']:
        raise WorkspaceError('VERSION_CONFLICT', 'Session identity has changed')
    tickets.guard_idle(db, project, key)
    if db.execute("SELECT 1 FROM attempts WHERE session_id=? AND run_state IN ('dispatch_pending','running','cancelling','unknown')",
                  (key,)).fetchone():
        raise WorkspaceError('WORKSPACE_RUNTIME_BUSY', 'Session has an active assignment', dict(session_id=key))
    cwd, objects, markers = target or _rebind_target(db,p)
    if workdir_identity.witness(objects) != markers:
        raise workdir_identity.changed('git_boundary_changed')
    workdir_identity.verify_owner(db,project,cwd,objects)
    identity = json.dumps(objects)
    db.execute("INSERT INTO session_rebindings VALUES(?,?,?,?,?,?,?,?,'user',?)",
               (key,rev+1,project,session['workdir'],session['workdir_identity'],cwd,identity,reason,now()))
    db.execute('UPDATE sessions SET workdir=?,workdir_identity=?,identity_rev=? WHERE session_id=?',
               (cwd,identity,rev+1,key))
    return dict(session_id=key,identity_rev=rev+1,old_workdir=session['workdir'],new_workdir=cwd,
                old_identity=json.loads(session['workdir_identity'] or 'null'),new_identity=json.loads(identity))


def _binding(db, p, *, authorized=False):
    project, role = _text(p, 'project_id'), _text(p, 'role_id', 'role')
    member = _member(db, project, role)
    source = _text(p, 'source', 'endpoint')
    session = p.get('session_id') or p.get('session')
    if session:
        native = _one(db, 'SELECT * FROM sessions WHERE session_id=?', (session,), 'Session')
        if member['runtime_id'] and member['runtime_id'] != native['installation_id'] and not authorized:
            raise WorkspaceError('ROUTE_CONFLICT','Role uses another runtime installation')
        if not authorized:
            runtime_auth.active(db, project)
            runtime_auth.enabled(db, project, _runtime(db, native['installation_id'])['adapter'])
        workdir_identity.verify(db, project, native['workdir'], native['workdir_identity'])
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
    result['starts'] = [_start_view(db, row['start_id']) for row in starts]
    return result


def _resume_argv(runtime, native):
    if not SAFE_NATIVE.fullmatch(native) or runtime['adapter'] not in KNOWN:
        return []
    flag = {'codex': 'resume', 'claude': '--resume', 'agy': '--conversation'}[runtime['adapter']]
    return [*_host_command(runtime['path']), flag, native]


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
    try:
        runtime_auth.active(db, project)
        runtime_auth.enabled(db, project, runtime['adapter'])
        workdir_identity.verify(db, project, session['workdir'], session['workdir_identity'])
    except WorkspaceError as exc:
        return dict(session, action='locate', executed=False, reason=exc.message, error_code=exc.code,
                    task_id=task, role_id=role, project_id=project, argv=[])
    argv = _resume_argv(runtime, session['native_id'])
    occupied = db.execute("SELECT 1 FROM attempts WHERE session_id=? AND run_state IN ('dispatch_pending','running','cancelling','unknown')",
                          (session['session_id'],)).fetchone()
    opening = db.execute('SELECT ticket,state FROM runtime_openings WHERE session_id=?', (session['session_id'],)).fetchone()
    if opening:
        session['opening_ticket'] = dict(kind='open', ticket_id=opening['ticket'], state=opening['state'],
                                         session_id=session['session_id'], project_id=project)
    reason = None
    focus = _focus_target(db, session['session_id']) if opening else None
    if focus:
        return {**session, 'action':'focus', 'reason':None, 'role_id':role, 'task_id':task, 'project_id':project,
                'focus_tty':focus, 'argv':[], 'adapter':runtime['adapter'], 'profile':runtime['profile'], 'executed':False}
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
    if command == 'session.open' and p.get('execute') is True:
        return open_tickets.reserve(db, p, open_tickets.prepare(db, p, p.get('terminal', 'current')))
    if command == 'session.rebind':
        return _rebind(db, p)
    if command.startswith('session.ticket-'):
        from . import tickets
        return tickets.handle(db, command, p)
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


def _terminal_command(path, ticket, generation):
    return [sys.executable, str(Path(__file__).resolve()), 'open', path, ticket, str(generation)]


def _process_start(pid, tty):
    """Match both process birth time and controlling TTY before reusing a terminal."""
    if not isinstance(pid, int) or pid <= 0 or not isinstance(tty, str) or not tty.startswith('/dev/'):
        return None
    try:
        result = subprocess.run(['/bin/ps', '-p', str(pid), '-o', 'tty=', '-o', 'lstart='],
                                capture_output=True, encoding='utf-8', timeout=.5,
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
    opening = db.execute('SELECT ticket FROM runtime_openings WHERE session_id=?', (target['session_id'],)).fetchone()
    if tty and tty == target.get('focus_tty') and opening and opening[0] == target['opening_ticket']['ticket_id']:
        script = ('on run argv\nset targetTty to item 1 of argv\ntell application "Terminal"\n'
                  'repeat with w in windows\nrepeat with t in tabs of w\n'
                  'if tty of t is targetTty then\nset selected tab of w to t\nset index of w to 1\n'
                  'activate\nreturn "focused"\nend if\nend repeat\nend repeat\n'
                  'end tell\nreturn "absent"\nend run')
        try:
            result = subprocess.run(['/usr/bin/osascript', '-e', script, '--', tty],
                                    capture_output=True, encoding='utf-8', timeout=5)
            if result.returncode == 0 and result.stdout.strip() == 'focused':
                return dict(target, executed=True)
            if result.returncode != 0 or result.stdout.strip() != 'absent':
                return dict(target, action='locate', reason='Terminal focus outcome could not be verified',
                            error_code='RECONCILE_REQUIRED')
        except (OSError, subprocess.TimeoutExpired):
            return dict(target, reason='Terminal focus outcome could not be verified', error_code='RECONCILE_REQUIRED')
    return dict(target, action='locate', reason='The verified terminal tab could not be focused')


def _remember_terminal(db, session, pid, ticket=None):
    if sys.platform != 'darwin' or os.environ.get('TERM_PROGRAM') != 'Apple_Terminal':
        return
    try:
        tty = os.ttyname(0)
    except OSError:
        return
    start = _process_start(pid, tty)
    if start:
        db.execute('''INSERT OR REPLACE INTO runtime_terminals(session_id,tty,pid,process_start)
                      SELECT session_id,?,?,? FROM runtime_openings WHERE session_id=? AND state='opened'
                      AND (? IS NULL OR ticket=?)''', (tty, pid, start, session, ticket, ticket))
        db.commit()


def _interactive(db, ticket, generation):
    return open_tickets.interactive(db, ticket, generation)


def open_session(db, params, *, terminal=None):
    from .workspace import Workspace
    if db.in_transaction:
        raise WorkspaceError('INVALID_INPUT', 'Commit before opening a native session')
    if terminal is None:
        terminal = params.get('terminal', 'current' if sys.stdin.isatty() else 'desktop')
    channel = 'current' if terminal in (True, 'current') else 'desktop'
    return Workspace.existing(_database_file(db))._execute_open(db, dict(params, execute=True, terminal=channel))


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
        argv = [*_host_command(path), 'exec', *(['resume'] if native else []), '--json']
        if model:
            argv += ['--model', model]
        if effort:
            argv += ['-c', 'model_reasoning_effort=' + json.dumps(effort)]
        return [*argv, *([native] if native else []), '-'], packet
    if adapter == 'claude':
        argv = [*_host_command(path), *(['--resume', native] if native else []), '--print', '--output-format', 'stream-json', '--verbose']
    elif adapter == 'agy':
        argv = [*_host_command(path), *(['--conversation', native] if native else []), '--output-format', 'stream-json']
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
    db.execute('UPDATE runtime_launches SET revision=revision+1,state=?,detail=?,observed_at=?,finished_at=coalesce(finished_at,?) '
               'WHERE attempt_id=?', (state, detail, stamp, finished, attempt_id))


def _launch_view(db, attempt_id):
    row = _one(db, 'SELECT l.*,t.project_id FROM runtime_launches l JOIN attempts a USING(attempt_id) '
               'JOIN tasks t USING(task_id) WHERE l.attempt_id=?', (attempt_id,), 'Launch')
    return dict(tickets.project_view(dict(row,kind='launch',ticket_id=attempt_id),probe=False),
                attempt_id=attempt_id, created_at=row['created_at'], observed_at=row['observed_at'])


def launch_status(db, attempt_id):
    if db.execute('SELECT 1 FROM runtime_launches WHERE attempt_id=?', (attempt_id,)).fetchone():
        return _launch_view(db, attempt_id)
    return None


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
    ) if processes.observations(row['process_evidence']).get('worker') == processes.GONE]


def observe_lost_dispatch(db, launch, *, detail='Dispatch worker disappeared; verify the native session before retrying'):
    # The worker may be gone while the native host keeps running. Until verified
    # exit, keep the session and role occupied and never consume the packet again.
    if 'revision' in launch.keys() and not db.execute("""
        SELECT 1 FROM runtime_launches l JOIN attempts a USING(attempt_id) JOIN tasks t USING(task_id)
        WHERE l.attempt_id=? AND l.revision=? AND l.state=? AND l.finished_at IS NULL
        AND a.attempt_id=t.active_attempt_id AND NOT EXISTS (SELECT 1 FROM workspace_cutovers c
        WHERE c.project_id=t.project_id AND c.mode='legacy' AND c.rollback_path IS NOT NULL)
        """, (launch['attempt_id'], launch['revision'], launch['state'])).fetchone():
        return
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
    if launch['finished_at'] or launch['state'] in tickets.TERMINAL:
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
    identities = json.loads(_one(db, 'SELECT process_evidence FROM runtime_launches WHERE attempt_id=?',
                                 (attempt['attempt_id'],), 'Launch')['process_evidence'])
    leader = identities['launcher']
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
            if os.name == 'nt':
                processes.stop_windows_host(identities.get('host'))
                continue
            if processes.group_state(leader) != processes.MATCH:
                continue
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


def _inspect_claim(db, kind, ticket, generation, state):
    table, key = tickets.TABLES[kind]
    row = _one(db,f'SELECT * FROM {table} WHERE {key}=?',(ticket,), 'Runtime ticket')
    if (type(generation) is not int or generation <= 0 or row['wake_gen'] != generation
            or row['finished_at'] or row['state'] != state or not row['auth_snapshot']):
        return None
    if kind == 'start' and not tickets.start_wakeable(dict(row, kind=kind)):
        return None
    failure = None
    try:
        verify_ticket(db,dict(row,kind=kind,ticket_id=ticket))
    except WorkspaceError as exc:
        failure = exc
    return row, failure


def _run_attempt(db, attempt_id, generation):
    worker = processes.capture(os.getpid())

    def observe():
        return _inspect_claim(db, 'launch', attempt_id, generation, 'reserved')

    with runtime_auth.observed_write(db, observe) as inspected:
        if inspected is None:
            return
        launch, failure = inspected
        attempt = _one(db, 'SELECT * FROM attempts WHERE attempt_id=?', (attempt_id,), 'Attempt')
        state = _one(db, 'SELECT * FROM tasks WHERE task_id=?', (attempt['task_id'],), 'Task')
        try:
            if not _dispatch_ready(attempt, state):
                raise WorkspaceError('STALE_ASSIGNMENT', 'The assignment or policy changed before dispatch')
            if failure:
                raise failure
            session, runtime = _dispatch_target(db, attempt)
            argv, stdin = _dispatch_argv(runtime, session['native_id'], launch['model'], launch['effort'], launch['packet'])
        except WorkspaceError as exc:
            if exc.code in runtime_auth.TRANSIENT_ERRORS:
                raise
            db.execute('UPDATE runtime_launches SET error_code=? WHERE attempt_id=?', (exc.code,attempt_id))
            _record_dispatch_outcome(db, attempt, 'not_started', 'failed', exc.message)
            return
        # Claim once, before starting any native process.
        db.execute("UPDATE runtime_launches SET state='awaiting_receipt',packet=?,process_evidence=?,consumed_at=?,revision=revision+1,observed_at=? WHERE attempt_id=?",
                   (json.dumps({'worker_pid': os.getpid()}), json.dumps(dict(v=1, worker=worker)), now(), now(), attempt_id))
    try:
        with tempfile.TemporaryFile() as prompt:
            if stdin:
                prompt.write(stdin.encode('utf-8'))
                prompt.seek(0)
            with runtime_auth.gated_process(db, 'launch', attempt_id, generation, worker, session['workdir'], argv,
                    stdin=prompt, stdout=subprocess.PIPE, stderr=subprocess.DEVNULL,
                    env=dict(_environment(runtime), CREW_ATTEMPT_ID=attempt_id), start_new_session=True) as process:
                verified = _monitor(db, attempt, process, runtime, session)
    except (OSError, WorkspaceError) as exc:
        if getattr(exc, 'code', None) in runtime_auth.TRANSIENT_ERRORS:
            raise
        with db:
            db.execute('BEGIN IMMEDIATE')
            current = _one(db, 'SELECT * FROM runtime_launches WHERE attempt_id=?', (attempt_id,), 'Launch')
            if current['wake_gen'] == generation and not current['finished_at']:
                state = 'unknown' if current['authorized_at'] else 'not_started'
                db.execute('UPDATE runtime_launches SET error_code=? WHERE attempt_id=?',
                           (getattr(exc, 'code', 'CAPABILITY_UNAVAILABLE'), attempt_id))
                _record_dispatch_outcome(db, attempt, state, 'unknown' if state == 'unknown' else 'failed', str(exc))
        return
    if process.cwd_changed:
        with db:
            db.execute('BEGIN IMMEDIATE')
            db.execute("UPDATE runtime_launches SET error_code='WORKDIR_CHANGED' WHERE attempt_id=? AND wake_gen=? AND finished_at IS NULL",
                       (attempt_id,generation))
            _record_dispatch_outcome(db,attempt,'not_started','failed','Launcher directory changed before exec')
        return
    if process.exec_failed:
        _set_launch_state(db, attempt, 'not_started', event_type='failed', detail='Native executable could not be started')
        return
    cancelled = db.execute('SELECT status FROM attempts WHERE attempt_id=?', (attempt_id,)).fetchone()[0] == 'cancelling'
    leader = json.loads(_one(db, 'SELECT process_evidence FROM runtime_launches WHERE attempt_id=?',
                             (attempt_id,), 'Launch')['process_evidence'])['launcher']
    if os.name != 'nt' and processes.group_state(leader) != processes.GONE:
        _set_launch_state(db, attempt, 'unknown', event_type='unknown', detail='Native process group may still be active')
    elif not verified or not process.exit_confirmed:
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
    project = _one(db, 'SELECT project_id FROM tasks WHERE task_id=?', (assignment['task_id'],), 'Task')['project_id']
    runtime_auth.active(db, project)
    runtime_auth.enabled(db, project, runtime['adapter'])
    workdir_identity.verify(db, project, session['workdir'], session['workdir_identity'])
    auth = runtime_auth.snapshot(db, project, assignment['task_id'], assignment['role_id'], runtime, 'dispatch',
                                 session, dict(route,model=model,effort=effort))
    _database_file(db)
    stamp = now()
    db.execute("""INSERT INTO runtime_launches(attempt_id,session_id,state,created_at,observed_at,model,effort,packet,workdir_identity,auth_snapshot,wake_gen)
                  VALUES(?,?,'reserved',?,?,?,?,?,?,?,1)""",
               (attempt_id, session['session_id'], stamp, stamp, model, effort, payload, session['workdir_identity'], json.dumps(auth)))


def _ready_to_wake_launch(db, key):
    table, column = tickets.TABLES['launch']
    row = _one(db,f'SELECT * FROM {table} WHERE {column}=?',(key,), 'Ticket')
    if row['state'] != 'reserved' or row['finished_at'] or not row['auth_snapshot']:
        return False
    try:
        verify_ticket(db,dict(row,kind='launch',ticket_id=key))
    except WorkspaceError as exc:
        with db:
            db.execute('BEGIN IMMEDIATE')
            current = db.execute(f"SELECT 1 FROM {table} WHERE {column}=? AND revision=? AND wake_gen=? "
                                 "AND state='reserved' AND consumed_at IS NULL AND finished_at IS NULL",
                                 (key,row['revision'],row['wake_gen'])).fetchone()
            if current:
                attempt = _one(db,'SELECT * FROM attempts WHERE attempt_id=?',(key,),'Assignment')
                db.execute('UPDATE runtime_launches SET error_code=? WHERE attempt_id=?',(exc.code,key))
                _record_dispatch_outcome(db,attempt,'not_started','failed',exc.message)
        return False
    return True


def launch_attempt(db, attempt_id):
    """Wake a committed reservation. Competing workers can claim it only once."""
    if db.in_transaction:
        raise WorkspaceError('INVALID_INPUT', 'Commit the dispatch before launching its process')
    launch = launch_status(db, attempt_id)
    if launch and launch['state'] == 'reserved' and launch['wake_gen'] > 0 and _ready_to_wake_launch(db,attempt_id):
        wake_worker(db,launch)
    return _launch_view(db,attempt_id) if launch else None


def _prepare_start(db, p, *, prepare_only=False):
    project, task, role = _text(p, 'project_id'), _text(p, 'task_id', 'task'), _text(p, 'role_id', 'role')
    _member(db, project, role)
    from . import catalog
    task_row = _one(db, 'SELECT * FROM tasks WHERE task_id=? AND project_id=?', (task, project), 'Project task')
    rt = _view(_runtime(db, _text(p, 'installation_id', 'runtime')))
    assigned = _one(db, 'SELECT runtime_id FROM roles WHERE role_id=?', (role,), 'Role')
    if assigned['runtime_id'] and assigned['runtime_id'] != rt['installation_id']:
        raise WorkspaceError('ROUTE_CONFLICT', 'Role uses a different runtime installation')
    runtime_auth.active(db, project)
    try:
        runtime_auth.enabled(db, project, rt['adapter'])
    except WorkspaceError as exc:
        if p.get('execute') is True:
            raise
        return dict(action='create_new', executed=False, can_execute=False, error_code=exc.code,
                    reason=exc.message, project_id=project, role_id=role, task_id=task,
                    installation_id=rt['installation_id'], adapter=rt['adapter'])
    runtime_auth.capacity(db,role)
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
    try:
        workdir = workdir_identity.selected_path(p.get('workdir') or root)
        identity = workdir_identity.collect(project, root, workdir)
        workdir_identity.verify_owner(db,project,workdir,identity)
    except WorkspaceError as exc:
        if p.get('execute') is True:
            raise
        return dict(action='create_new',executed=False,can_execute=False,error_code=exc.code,
                    reason=exc.message,project_id=project,task_id=task,role_id=role,installation_id=rt['installation_id'])

    auth = runtime_auth.snapshot(db, project, task, role, rt, 'start', route=route)
    role_prompt = catalog.handle(db, 'role.prompt', {'project_id':project,'role_id':role})
    scope = json.loads(task_row['scope_json'])
    initial = {'purpose':'Initialize this Crew role and session. Wait for an assigned dispatch before executing project work.',
               'project_id':project,'task_id':task,'role_id':role,'workdir':str(workdir),
               'scope':scope, 'goal':task_row['goal'], 'acceptance':json.loads(task_row['acceptance_json']),
               'policy_revision':task_row['policy_revision'], 'route_digest':route['digest'],
               'role_prompt':role_prompt, 'initial_message':p.get('prompt')}
    if p.get('execute') is not True:
        return dict(action='create_new', executed=False, can_execute=True, error_code=None, installation_id=rt['installation_id'],
                    adapter=rt['adapter'], workdir=str(workdir), project_id=project, role_id=role, task_id=task,
                    model=model, effort=effort, initial=initial)
    prompt = p.get('prompt')
    if not isinstance(prompt, str) or not prompt.strip() or len(prompt.encode('utf-8')) > 96 * 1024 or '\0' in prompt:
        raise WorkspaceError('INVALID_INPUT', 'New session requires an explicit initial prompt under 96 KiB')
    request_id = _text(p, 'request_id')
    values = (project, task, role, rt['installation_id'], str(workdir), request_id, model, effort,
              json.dumps(initial, ensure_ascii=False), task_row['policy_revision'], now(), json.dumps(auth), json.dumps(identity))
    if prepare_only:
        return values
    return reserve_start(db,values)


def reserve_start(db, values):
    start_id = uid()
    db.execute("""INSERT INTO runtime_starts(start_id,project_id,task_id,role_id,installation_id,workdir,
               request_id,state,model,effort,prompt,policy_revision,created_at,auth_snapshot,workdir_identity)
               VALUES(?,?,?,?,?,?,?,'reserved',?,?,?,?,?,?,?)""", (start_id,*values))
    return _start_view(db, start_id)


def _start_view(db, key):
    row = _one(db, 'SELECT * FROM runtime_starts WHERE start_id=?', (key,), 'Creation ticket')
    view = tickets.project_view(dict(row, kind='start', ticket_id=key), probe=False)
    return dict(view, **{k: row[k] for k in ('start_id','task_id','role_id','installation_id','workdir','created_at')})


def wake_worker(db, view):
    mode = 'dispatch' if view['kind'] == 'launch' else 'start'
    try:
        _background([sys.executable, str(Path(__file__).resolve()), mode, _database_file(db),
                     view['ticket_id'], str(view['wake_gen'])])
    except OSError:
        table, key = tickets.TABLES[view['kind']]
        with db:
            db.execute('BEGIN IMMEDIATE')
            db.execute(f"UPDATE {table} SET state='reserved',detail=?,revision=revision+1 WHERE {key}=? "
                       "AND state=? AND revision=? AND wake_gen=? AND consumed_at IS NULL "
                       "AND authorized_at IS NULL AND finished_at IS NULL",
                       ('Local worker could not be started', view['ticket_id'],
                        'worker_requested' if view['kind'] == 'start' else 'reserved', view['revision'], view['wake_gen']))


# Allow the detached interpreter time to claim before another replay supersedes it.
START_WAKE_TIMEOUT = 30


def start_session(db, start_id):
    if db.in_transaction:
        raise WorkspaceError('INVALID_INPUT', 'Commit the new-session request first')
    _database_file(db)

    def inspect():
        row = dict(_one(db, 'SELECT * FROM runtime_starts WHERE start_id=?', (start_id,), 'Creation ticket'),
                   kind='start', ticket_id=start_id)
        if not tickets.pending(row) or not tickets.start_wakeable(row):
            return None
        if row['state'] == 'worker_requested' and row['woken_at']:
            try:
                age = (datetime.now(timezone.utc) - datetime.fromisoformat(row['woken_at'])).total_seconds()
                if 0 <= age < START_WAKE_TIMEOUT:
                    return None
            except (TypeError, ValueError):
                pass
        try:
            verify_ticket(db, row)
        except WorkspaceError as exc:
            if exc.code == 'HOST_DISABLED':
                return exc
            if exc.code in runtime_auth.TRANSIENT_ERRORS:
                raise
            return None
        return row

    with runtime_auth.observed_write(db, inspect) as candidate:
        if isinstance(candidate, WorkspaceError):
            db.execute("""UPDATE runtime_starts SET state='not_started',prompt=NULL,error_code=?,detail=?,
                       revision=revision+1,finished_at=? WHERE start_id=?""",
                       (candidate.code, candidate.message, now(), start_id))
        elif candidate:
            db.execute("""UPDATE runtime_starts SET state='worker_requested',wake_gen=wake_gen+1,
                       revision=revision+1,woken_at=?,detail=NULL WHERE start_id=?""", (now(), start_id))
            wake = _start_view(db, start_id)
    if isinstance(candidate, dict):
        wake_worker(db, wake)
    return _start_view(db, start_id)


def _run_start(db, start_id, generation):
    worker = processes.capture(os.getpid())

    def observe():
        return _inspect_claim(db, 'start', start_id, generation, 'worker_requested')

    with runtime_auth.observed_write(db, observe) as inspected:
        if inspected is None:
            return
        row, failure = inspected
        rt = _view(_runtime(db, row['installation_id']))
        if failure:
            if failure.code in runtime_auth.TRANSIENT_ERRORS:
                raise failure
            db.execute("UPDATE runtime_starts SET state='not_started',prompt=NULL,error_code=?,detail=?,finished_at=?,revision=revision+1 WHERE start_id=?",
                       (failure.code, failure.message, now(), start_id))
            return
        argv, stdin = _dispatch_argv(rt, None, row['model'], row['effort'], row['prompt'])
        db.execute("UPDATE runtime_starts SET state='awaiting_receipt',prompt=NULL,consumed_at=?,revision=revision+1,process_evidence=? WHERE start_id=?", (now(), json.dumps(dict(v=1,worker=worker)),start_id))
    def owned():
        current = _one(db, 'SELECT * FROM runtime_starts WHERE start_id=?', (start_id,), 'Creation ticket')
        if (current['wake_gen'] == generation and not current['finished_at']
                and current['state'] in ('awaiting_receipt', 'bound')
                and json.loads(current['process_evidence'] or '{}').get('worker') == worker):
            return current
        return None

    seen = None
    invalid = False
    with tempfile.TemporaryFile() as source:
        if stdin:
            source.write(stdin.encode('utf-8'))
            source.seek(0)
        try:
            with runtime_auth.gated_process(db, 'start', start_id, generation, worker, row['workdir'], argv,
                    env=_environment(rt), stdin=source, stdout=subprocess.PIPE, stderr=subprocess.DEVNULL) as process:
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
                        current = owned()
                        if not current or not current['authorized_at']:
                            db.rollback()
                            return
                        if db.execute('SELECT 1 FROM sessions WHERE installation_id=? AND native_id=?',
                                      (row['installation_id'], native)).fetchone():
                            invalid = True
                        else:
                            try:
                                workdir_identity.verify(db,row['project_id'],row['workdir'],row['workdir_identity'])
                            except WorkspaceError:
                                invalid = True
                                db.rollback()
                                process.terminate()
                                break
                            session = _session_bind(db, dict(row, native_id=native, state='running'), authorized=True)
                            db.execute("UPDATE runtime_starts SET state='bound',revision=revision+1,session_id=? WHERE start_id=?",
                                       (session['session_id'], start_id))
                        db.commit()
                    except BaseException:
                        db.rollback()
                        raise
                    if invalid:
                        process.terminate()
                        break
        except (OSError, WorkspaceError) as exc:
            if getattr(exc, 'code', None) in runtime_auth.TRANSIENT_ERRORS:
                raise
            with db:
                db.execute('BEGIN IMMEDIATE')
                if owned():
                    db.execute("""UPDATE runtime_starts SET state=CASE WHEN authorized_at IS NULL THEN 'not_started' ELSE 'unknown' END,
                               finished_at=CASE WHEN authorized_at IS NULL THEN ? END,error_code=?,detail=?,revision=revision+1
                               WHERE start_id=?""", (now(), getattr(exc, 'code', 'CAPABILITY_UNAVAILABLE'), str(exc), start_id))
            return
    db.execute('BEGIN IMMEDIATE')
    try:
        current = owned()
        if not current:
            db.rollback()
            return
        if current['session_id']:
            db.execute('UPDATE sessions SET state=?,observed_at=? WHERE session_id=?',
                       ('unknown' if invalid or process.returncode or not process.exit_confirmed else 'idle', now(), current['session_id']))
        if process.cwd_changed:
            db.execute("UPDATE runtime_starts SET state='not_started',error_code='WORKDIR_CHANGED',finished_at=?,revision=revision+1 WHERE start_id=?", (now(),start_id))
        elif process.exec_failed:
            db.execute("UPDATE runtime_starts SET state='not_started',detail='Native executable could not start',error_code='CAPABILITY_UNAVAILABLE',revision=revision+1,finished_at=? WHERE start_id=?", (now(), start_id))
        elif not current['session_id'] or invalid or process.returncode or not process.exit_confirmed:
            db.execute("UPDATE runtime_starts SET state='unknown',revision=revision+1,detail='New session identity or final status needs reconciliation' WHERE start_id=?",
                       (start_id,))
        else:
            db.execute("UPDATE runtime_starts SET revision=revision+1,finished_at=? WHERE start_id=?", (now(), start_id))
        db.commit()
    except BaseException:
        db.rollback()
        raise


if __name__ == '__main__':
    from contextlib import closing
    from crew.workspace import _connect, _require_current, _version
    if (len(sys.argv) != 5 or sys.argv[1] not in ('open', 'dispatch', 'start') or not sys.argv[3].strip()
            or not sys.argv[4].isdecimal() or int(sys.argv[4]) <= 0):
        sys.exit('Expected an internal opening or dispatch ticket')
    with closing(_connect(Path(sys.argv[2]),create=False)) as connection:
        _require_current(_version(connection))
        if sys.argv[1] == 'open':
            sys.exit(_interactive(connection, sys.argv[3], int(sys.argv[4])))
        if sys.argv[1] == 'start':
            _run_start(connection, sys.argv[3], int(sys.argv[4]))
        else:
            _run_attempt(connection, sys.argv[3], int(sys.argv[4]))

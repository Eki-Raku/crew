"""Frozen launch inputs and the worker's commit-before-release protocol."""
from contextlib import contextmanager, ExitStack
import json
import os
from pathlib import Path
import sqlite3
import subprocess
import sys
import tempfile
import time

from . import catalog, process_evidence, tickets, workdir_identity
from .workspace_base import WorkspaceError, now
from .workspace_migration import host_enabled


def active(db, project):
    if db.execute("SELECT 1 FROM workspace_cutovers WHERE project_id=? AND mode='legacy' AND rollback_path IS NOT NULL",
                  (project,)).fetchone():
        raise WorkspaceError('WORKSPACE_INACTIVE', 'Project has been rolled back')


def enabled(db, project, adapter):
    if not host_enabled(db, project, adapter):
        raise WorkspaceError('HOST_DISABLED', '此项目已禁用所选宿主', dict(project_id=project, tickets=[]))


def snapshot(db, project, task, role, runtime, capability, session=None, route=None):
    policy = db.execute('SELECT policy_revision,phase FROM tasks WHERE task_id=? AND project_id=?',
                        (task, project)).fetchone()
    role_revision = db.execute('SELECT revision FROM roles WHERE role_id=?',(role,)).fetchone()[0]
    return dict(v=1, role_revision=role_revision, project_id=project, task_id=task, role_id=role, policy_revision=policy[0],
                installation_id=runtime['installation_id'], adapter=runtime['adapter'], profile=runtime['profile'],
                profile_dir=runtime['profile_dir'], fingerprint=runtime['fingerprint'], capability=capability,
                session_id=session['session_id'] if session else None,
                native_id=session['native_id'] if session else None,
                phase=policy[1], identity_rev=session['identity_rev'] if session else None,
                route_digest=(route or {}).get('digest'), model=(route or {}).get('model') or None, effort=(route or {}).get('effort') or None)


def capacity(db, role, session=None, *, attempt=None, start=None, opening=None):
    member = db.execute('SELECT max_instances,archived FROM roles WHERE role_id=?',(role,)).fetchone()
    if not member or member['archived']:
        raise WorkspaceError('STALE_ASSIGNMENT', 'The selected role is unavailable')
    attempts = db.execute("""SELECT session_id,role_id FROM attempts WHERE run_state IN
        ('dispatch_pending','running','cancelling','unknown') AND attempt_id IS NOT ? AND (role_id=? OR session_id=?)""",
        (attempt, role, session)).fetchall()
    starts = db.execute("""SELECT session_id,role_id FROM runtime_starts WHERE finished_at IS NULL AND
        state NOT IN ('not_started','stopped','failed','finished') AND start_id IS NOT ? AND (role_id=? OR session_id=?)""",
        (start, role, session)).fetchall()
    if session and (any(r['session_id'] == session for r in (*attempts,*starts)) or
                    db.execute('SELECT 1 FROM runtime_openings WHERE session_id=? AND ticket IS NOT ?',
                               (session,opening)).fetchone()):
        raise WorkspaceError('RECONCILE_REQUIRED','The session has outstanding work')
    openings = db.execute("""SELECT count(*) FROM runtime_open_ops WHERE role_id=? AND action='resume'
        AND open_id IS NOT ? AND finished_at IS NULL AND state NOT IN ('finished','failed','not_started','stopped')""",
        (role,opening)).fetchone()[0]
    if openings + sum(r['role_id'] == role for r in (*attempts,*starts)) >= member['max_instances']:
        raise WorkspaceError('CAPACITY_EXCEEDED','The role has reached its instance limit')


def verify_ticket(db, row):
    from . import runtime
    frozen = json.loads(row.get('auth_snapshot') or 'null')
    if not frozen:
        raise WorkspaceError('RECONCILE_REQUIRED', 'Ticket has no frozen authorization baseline')
    project, task, role = (frozen[key] for key in ('project_id', 'task_id', 'role_id'))
    if row['kind'] == 'launch':
        assignment = runtime._one(db, 'SELECT a.*,t.project_id FROM attempts a JOIN tasks t USING(task_id) '
                                  'WHERE attempt_id=?',(row['ticket_id'],),'Attempt')
        target = assignment
    else:
        target = row
    if any(target[k] != frozen[k] for k in ('project_id','task_id','role_id')):
        raise WorkspaceError('STALE_ASSIGNMENT','Ticket no longer identifies its frozen assignment')
    if row['kind'] != 'open' and any(row[k] != frozen[k] for k in ('model','effort')):
        raise WorkspaceError('ROUTE_CONFLICT','Ticket model or effort changed')
    if row['kind'] == 'start' and row['installation_id'] != frozen['installation_id']:
        raise WorkspaceError('ROUTE_CONFLICT','Start installation changed')
    active(db, project)
    runtime._member(db, project, role)
    inst = runtime._view(runtime._runtime(db, frozen['installation_id']))
    enabled(db, project, inst['adapter'])
    session = None
    if row['session_id']:
        session = runtime._one(db, 'SELECT * FROM sessions WHERE session_id=?', (row['session_id'],), 'Session')
        if session['installation_id'] != inst['installation_id']:
            raise WorkspaceError('ROUTE_CONFLICT', 'Session installation changed')
    task_row = runtime._one(db, 'SELECT * FROM tasks WHERE task_id=? AND project_id=?', (task, project), 'Task')
    if row['kind'] == 'launch' and not runtime._dispatch_ready(assignment,task_row):
        raise WorkspaceError('STALE_ASSIGNMENT','Assignment changed before launch')
    route = dict(model=row.get('model'),effort=row.get('effort'))
    if frozen.get('route_digest'):
        stage = task_row['type']
        if row['kind'] == 'launch':
            if assignment['stage'] == 'review':
                stage = 'review'
        elif task_row['phase'] == 'waiting_review':
            stage = 'review'
        route = catalog.handle(db, 'route.explain', dict(project_id=project, role_id=role, type=stage))
    bound_runtime = db.execute('SELECT runtime_id FROM roles WHERE role_id=?', (role,)).fetchone()[0]
    if bound_runtime and bound_runtime != inst['installation_id']:
        raise WorkspaceError('ROUTE_CONFLICT', 'Role installation changed')
    if session and not db.execute('SELECT 1 FROM session_links WHERE project_id=? AND task_id=? AND role_id=? AND session_id=?',
                                  (project,task,role,session['session_id'])).fetchone():
        raise WorkspaceError('STALE_ASSIGNMENT','The session is no longer linked to the assignment')
    if row.get('action') != 'focus':
        if session and session['state'] not in ('idle','stopped'):
            raise WorkspaceError('RECONCILE_REQUIRED','Native session idle state is unverified')
        capacity(db,role,row['session_id'],attempt=row['ticket_id'] if row['kind']=='launch' else None,
                 start=row['ticket_id'] if row['kind']=='start' else None,
                 opening=row['ticket_id'] if row['kind']=='open' else None)
    cwd = session['workdir'] if session else row['workdir']
    workdir_identity.verify(db, project, cwd, row['workdir_identity'])
    if not inst['fresh'] or inst['capabilities'].get(frozen['capability']) not in ('declared', 'verified'):
        raise WorkspaceError('CAPABILITY_UNAVAILABLE', 'Probe the selected installation')
    current = snapshot(db, project, task, role, inst, frozen['capability'], session, route)
    if current != frozen:
        raise WorkspaceError('ROUTE_CONFLICT', 'Frozen authorization inputs have changed')
    return inst


TRANSIENT_ERRORS = {'VERSION_CONFLICT', 'DATABASE_BUSY'}


@contextmanager
def observed_write(db, observe):
    """Only commit decisions observed against a stable database generation."""
    for _ in range(4):
        failure = None
        try:
            version = db.execute('PRAGMA data_version').fetchone()[0]
            try:
                result = observe()
            except WorkspaceError as exc:
                failure = exc
            db.execute('BEGIN IMMEDIATE')
            if db.execute('PRAGMA data_version').fetchone()[0] != version:
                db.rollback()
                continue
        except sqlite3.OperationalError as exc:
            db.rollback()
            if (getattr(exc, 'sqlite_errorcode', 0) & 255) in (sqlite3.SQLITE_BUSY, sqlite3.SQLITE_LOCKED):
                continue
            raise
        with db:
            if failure:
                raise failure
            yield result
        return
    raise WorkspaceError('DATABASE_BUSY', 'Could not obtain a stable launch observation')


def _gate_command(channel, argv):
    # The gate is a stdlib-only helper. Keep the original host argv (including
    # its venv), but own a handle directly to the interpreter that holds the job.
    python = process_evidence.windows_interpreter_image() if os.name == 'nt' else sys.executable
    return [python, str(Path(__file__).with_name('launch_gate.py')), str(channel), *argv]


def _windows_gate_identity(process, ready):
    leader = process_evidence.windows_child_identity(process)
    if not leader.get('birth') or ready.get('pid') != leader['pid']:
        raise WorkspaceError('CAPABILITY_UNAVAILABLE', 'Cannot verify launch gate process identity')
    return leader


@contextmanager
def gated_process(db, kind, ticket, generation, worker, cwd, argv, **options):
    table, key = tickets.TABLES[kind]
    def load():
        row = dict(db.execute(f'SELECT * FROM {table} WHERE {key}=?', (ticket,)).fetchone())
        if (row['wake_gen'] != generation or generation <= 0 or row['finished_at'] or row['authorized_at']
                or not row['consumed_at'] or json.loads(row['process_evidence'] or '{}').get('worker') != worker):
            raise WorkspaceError('VERSION_CONFLICT', 'Worker no longer owns the ticket')
        return dict(row, kind=kind, ticket_id=ticket)
    row = load()
    with tempfile.TemporaryDirectory() as temp:
        channel = Path(temp)
        (channel / 'identity').write_text(row['workdir_identity'], encoding='utf-8')
        command = _gate_command(channel, argv)
        with subprocess.Popen(command, cwd=cwd, **options) as process, ExitStack() as cleanup:
            cleanup.callback((channel / 'abort').touch)
            end = time.monotonic() + 8
            while not (channel / 'ready').exists():
                if process.poll() is not None or time.monotonic() >= end:
                    raise workdir_identity.changed('launcher_cwd_unverified')
                time.sleep(.01)
            ready = json.loads((channel / 'ready').read_text(encoding='utf-8'))
            if os.name == 'nt':
                leader = _windows_gate_identity(process, ready)
                ready = ready['workdir']
            else:
                leader = process_evidence.capture(process.pid)
            if ready != json.loads(row['workdir_identity']):
                raise workdir_identity.changed('launcher_report_mismatch')
            evidence = json.loads(row['process_evidence'])
            evidence['launcher'] = leader
            if os.name != 'nt':
                evidence['host'] = leader
                if options.get('start_new_session'):
                    evidence['group'] = dict(leader=leader)
            else:
                evidence['group'] = dict(reason='No verified Job Object membership')
            # Bind slow route, rule and OS observations to the database generation used at commit.
            def observe():
                current = load()
                if current['revision'] != row['revision']:
                    raise WorkspaceError('VERSION_CONFLICT', 'Ticket changed before final authorization')
                verify_ticket(db, current)
                if kind == 'launch':
                    from . import task_engine
                    assignment = db.execute('SELECT * FROM attempts WHERE attempt_id=?', (ticket,)).fetchone()
                    if task_engine.rules_changed(db, assignment):
                        raise WorkspaceError('STALE_POLICY', 'Rules changed before native launch')

            with observed_write(db, observe):
                if time.monotonic() >= end or process.poll() is not None:
                    raise WorkspaceError('DATABASE_BUSY', 'Launcher grant window expired during authorization')
                extra = ''
                args = []
                if kind == 'launch':
                    from .runtime import _dispatch_target
                    attempt = dict(db.execute('SELECT * FROM attempts WHERE attempt_id=?', (ticket,)).fetchone())
                    _dispatch_target(db, attempt)
                    extra = ',packet=?'
                    args.append(json.dumps(dict(worker_pid=os.getpid(), process_group=process.pid)))
                db.execute(f'UPDATE {table} SET authorized_at=?,process_evidence=?,revision=revision+1{extra} WHERE {key}=?',
                           (now(), json.dumps(evidence), *args, ticket))
            (channel / 'grant').touch()
            if os.name == 'nt':
                while not (channel / 'host').exists() and process.poll() is None:
                    time.sleep(.01)
                if (channel / 'host').exists():
                    evidence['host'] = json.loads((channel / 'host').read_text(encoding='utf-8'))
                    db.execute(f'UPDATE {table} SET process_evidence=?,revision=revision+1 WHERE {key}=? AND wake_gen=? AND finished_at IS NULL',
                               (json.dumps(evidence), ticket, generation))
            yield process
            process.wait()
            process.exit_confirmed = os.name != 'nt' or (channel / 'exit').exists()
            process.exec_failed = (channel / 'failed').exists()
            process.cwd_changed = (channel / 'changed').exists()

"""One durable opening operation owns at most one terminal reservation."""
from contextlib import contextmanager
import json
import os
import subprocess
import sys

from . import process_evidence, runtime_auth, tickets
from .workspace_base import WorkspaceError, now, uid


def view(db, key):
    row = db.execute('SELECT * FROM runtime_open_ops WHERE open_id=?', (key,)).fetchone()
    if not row:
        raise WorkspaceError('NOT_FOUND', 'Opening not found')
    if row['result_json'] is None:
        # Older manually settled openings can have no recorded native receipt.
        result = dict(action='open_requested' if row['woken_at'] else row['action'],
                      executed=False, exit_code=None, reason=row['detail'])
    else:
        result = json.loads(row['result_json'])
    return {**result, **tickets.project_view(dict(row, kind='open', ticket_id=key), probe=False),
            'open_id':key, 'reason':row['detail'] or result.get('reason')}


def prepare(db, p, terminal):
    from . import runtime
    target = runtime._opening(db, p)
    if target.get('error_code'):
        raise WorkspaceError(target['error_code'], target['reason'])
    key = uid()
    current = terminal in (True, 'current') or terminal is None and sys.stdin.isatty()
    channel = 'current' if current else 'desktop'
    if target['action'] == 'resume':
        if current and not (sys.stdin.isatty() and sys.stdout.isatty()):
            target.update(action='locate', reason='An attached interactive terminal is required')
        elif not current and not runtime._desktop_launcher(runtime._terminal_command(runtime._database_file(db), key, 1)):
            target.update(action='locate', reason='No graphical terminal available; run the exact command in a terminal')
    target.setdefault('exit_code', None)
    return key, channel, target


def reserve(db, p, prepared):
    from . import runtime
    key, channel, target = prepared
    session = runtime._one(db, 'SELECT * FROM sessions WHERE session_id=?', (target['session_id'],), 'Session')
    inst = runtime._runtime(db, session['installation_id'])
    auth = runtime_auth.snapshot(db, target['project_id'], target['task_id'], target['role_id'], inst, 'focus' if target['action'] == 'focus' else 'resume', session)
    if target['action'] == 'resume':
        runtime_auth.capacity(db,target['role_id'],target['session_id'])
    ticket = key if target['action'] == 'resume' else None
    finished = now() if target['action'] == 'locate' else None
    db.execute("""INSERT INTO runtime_open_ops(open_id,project_id,session_id,task_id,role_id,attempt_id,request_id,
        ticket,channel,action,state,workdir_identity,auth_snapshot,result_json,created_at,finished_at,wake_gen)
        VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,1)""",
        (key,target['project_id'],target['session_id'],target['task_id'],target['role_id'],p.get('attempt_id'),
         p.get('request_id'),ticket,channel,target['action'],'finished' if finished else 'reserved',
         session['workdir_identity'],json.dumps(auth),json.dumps(target),now(),finished))
    if ticket:
        db.execute("INSERT INTO runtime_openings(session_id,ticket,state,created_at) VALUES(?,?,'reserved',?)",
                   (target['session_id'], ticket, now()))
    return view(db, key)


def check(db, key, generation, states):
    from . import runtime
    row = runtime._one(db, 'SELECT * FROM runtime_open_ops WHERE open_id=?', (key,), 'Opening')
    if row['finished_at'] or row['wake_gen'] != generation or row['state'] not in states:
        raise WorkspaceError('VERSION_CONFLICT', 'Opening is no longer claimable')
    inst = runtime_auth.verify_ticket(db, dict(row, kind='open', ticket_id=key))
    if row['action'] == 'resume':
        if not db.execute('SELECT 1 FROM runtime_openings WHERE ticket=? AND session_id=?',
                          (key,row['session_id'])).fetchone():
            raise WorkspaceError('VERSION_CONFLICT', 'Opening reservation changed')
        occupied = db.execute("SELECT 1 FROM attempts WHERE session_id=? AND run_state IN ('dispatch_pending','running','unknown','cancelling')",
                              (row['session_id'],)).fetchone()
        if occupied:
            raise WorkspaceError('RECONCILE_REQUIRED', 'Session has an active assignment')
    return row, inst


def finish(db, key, generation, result, state, code=None, *, expected=None, worker=None):
    with db:
        db.execute('BEGIN IMMEDIATE')
        row = db.execute('SELECT * FROM runtime_open_ops WHERE open_id=?', (key,)).fetchone()
        owns_claim = worker is None or json.loads(row['process_evidence'] or '{}').get('worker') == worker
        if (owns_claim and row['wake_gen'] == generation and not row['finished_at']
                and (not expected or row['state'] == expected)):
            evidence = row['process_evidence']
            if row['action'] == 'focus' and worker is not None:
                # The synchronous call ended. Its owner may serve other requests indefinitely.
                records = json.loads(evidence)
                del records['worker']
                evidence = json.dumps(records)
            db.execute("""UPDATE runtime_open_ops SET state=?,finished_at=?,result_json=?,error_code=?,detail=?,process_evidence=?,
                       revision=revision+1 WHERE open_id=?""",
                       (state,now() if state in tickets.TERMINAL else None,json.dumps(result),code,result.get('reason'),evidence,key))
            if row['ticket'] and state in tickets.TERMINAL:
                db.execute('DELETE FROM runtime_openings WHERE ticket=? AND session_id=?',
                           (row['ticket'], row['session_id']))
    return view(db, key)


@contextmanager
def claim(db, key, generation, states):
    # A competing claimant keeps ownership. A denied, still-unclaimed operation can settle.
    try:
        with runtime_auth.observed_write(db, lambda: check(db, key, generation, states)) as checked:
            yield checked
    except WorkspaceError as exc:
        if exc.code != 'NOT_FOUND' and exc.code not in runtime_auth.TRANSIENT_ERRORS:
            row = db.execute('SELECT * FROM runtime_open_ops WHERE open_id=?',(key,)).fetchone()
            if row and row['state'] in states and row['consumed_at'] is None:
                result = dict(json.loads(row['result_json']),reason=exc.message,executed=False)
                finish(db,key,generation,result,'not_started',exc.code,expected=row['state'])
        raise


def execute(db, key):
    from . import runtime
    result = view(db, key)
    gen = result['wake_gen']
    if result['finished_at']:
        return result
    worker = process_evidence.capture(os.getpid()) if result['action'] == 'focus' else None
    with claim(db,key,gen,['reserved']) as (row, _):
        if row['action'] == 'focus':
            db.execute("""UPDATE runtime_open_ops SET state='claimed',consumed_at=?,authorized_at=?,
                       revision=revision+1,process_evidence=? WHERE open_id=?""",
                       (now(),now(),json.dumps(dict(v=1,worker=worker)),key))
        elif row['channel'] == 'desktop':
            result.update(action='open_requested', argv=[], reason='Terminal launch requested; native session entry is pending')
            db.execute("UPDATE runtime_open_ops SET state='open_requested',result_json=?,revision=revision+1 WHERE open_id=?",
                       (json.dumps(result),key))
    if row['action'] == 'focus':
        try:
            focused = runtime._focus_terminal(db, result)
        except BaseException:
            finish(db, key, gen, dict(result, reason='Terminal focus was interrupted'), 'claimed',
                   'RECONCILE_REQUIRED', expected='claimed', worker=worker)
            raise
        uncertain = focused.get('error_code') == 'RECONCILE_REQUIRED'
        return finish(db, key, gen, focused, 'unknown' if uncertain else 'finished',
                      focused.get('error_code'), expected='claimed', worker=worker)
    if row['channel'] == 'current':
        interactive(db, key, gen)
    else:
        try:
            runtime._background(runtime._terminal_command(runtime._database_file(db), key, gen))
        except OSError as exc:
            settled = finish(db, key, gen, dict(result, reason=str(exc)), 'not_started',
                             'CAPABILITY_UNAVAILABLE', expected='open_requested')
            if settled['state'] != 'not_started':
                return settled
            raise WorkspaceError('CAPABILITY_UNAVAILABLE', 'Cannot start terminal; retry or use an attached terminal') from exc
    return view(db, key)


def interactive(db, ticket, gen):
    from . import runtime
    desktop = not (sys.stdin.isatty() and sys.stdout.isatty())
    key = ticket
    worker = process_evidence.capture(os.getpid())
    states = ['open_requested'] if desktop else ['reserved','open_requested']
    with claim(db,key,gen,states) as (row, inst):
        result = json.loads(row['result_json'])
        if row['action'] != 'resume':
            raise WorkspaceError('VERSION_CONFLICT', 'Only the original resume operation may enter a terminal')
        if desktop and row['channel'] != 'desktop':
            raise WorkspaceError('RECONCILE_REQUIRED','An attached terminal is required')
        if not desktop and row['channel'] == 'desktop' and not row['woken_at']:
            raise WorkspaceError('VERSION_CONFLICT','The original terminal has not been requested')
        if desktop:
            if row['woken_at']:
                return 0
            db.execute('UPDATE runtime_open_ops SET woken_at=?,revision=revision+1 WHERE open_id=?', (now(),key))
        else:
            db.execute("""UPDATE runtime_open_ops SET consumed_at=?,state='claimed',process_evidence=?,revision=revision+1
                       WHERE open_id=?""", (now(),json.dumps(dict(v=1,worker=worker)),key))
            db.execute("UPDATE runtime_openings SET state='opened' WHERE session_id=? AND ticket=?", (row['session_id'],key))
    if desktop:
        launcher = runtime._desktop_launcher(runtime._terminal_command(runtime._database_file(db), key, gen))
        try:
            if launcher and subprocess.call(launcher) <= 0:
                return 0
        except OSError:
            pass
        finish(db, key, gen, dict(result, reason='Terminal launcher failed'), 'not_started',
               'CAPABILITY_UNAVAILABLE', expected='open_requested')
        return 1
    try:
        with runtime_auth.gated_process(db,'open',key,gen,worker,result['workdir'],runtime._resume_argv(inst,result['native_id']),
                                       env=runtime._environment(inst)) as proc:
            runtime._remember_terminal(db, row['session_id'], proc.pid, key)
            code = proc.wait()
        if proc.exec_failed or proc.cwd_changed:
            return_code = 'WORKDIR_CHANGED' if proc.cwd_changed else 'CAPABILITY_UNAVAILABLE'
            finish(db,key,gen,dict(result,executed=False,reason='Native session did not start'), 'not_started',return_code, expected='claimed', worker=worker)
            return code
        if proc.exit_confirmed:
            finish(db,key,gen,dict(result, action='resume', executed=True, exit_code=code), 'finished', expected='claimed', worker=worker)
        else:
            finish(db,key,gen,dict(result,reason='Native host exit could not be verified'),'unknown', expected='claimed', worker=worker)
        return code
    except (OSError,WorkspaceError) as exc:
        if getattr(exc, 'code', None) in runtime_auth.TRANSIENT_ERRORS:
            raise
        state = 'unknown' if view(db,key)['authorized_at'] else 'not_started'
        finish(db,key,gen,dict(result,reason=str(exc)),state,getattr(exc,'code','CAPABILITY_UNAVAILABLE'),
               expected='claimed', worker=worker)
        raise

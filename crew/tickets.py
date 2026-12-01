"""Project-scoped runtime ticket inspection and settlement."""
import json
from contextvars import ContextVar

from . import process_evidence as processes
from .workspace_base import WorkspaceError, now

TABLES = {'start': ('runtime_starts', 'start_id'), 'launch': ('runtime_launches', 'attempt_id'),
          'open': ('runtime_open_ops', 'open_id')}
TERMINAL = {'finished', 'not_started', 'stopped', 'failed'}
prepared_processes = ContextVar('prepared_processes', default=None)


def inventory(db, project, kinds=TABLES, session=None, ticket=None):
    for kind in kinds:
        table, key = TABLES[kind]
        source = f'{table} l'
        owner = 'l.project_id'
        if kind == 'launch':
            source += ' JOIN attempts a USING(attempt_id) JOIN tasks t USING(task_id)'
            owner = 't.project_id'
        for row in db.execute(f'SELECT l.* FROM {source} WHERE {owner}=? AND (? IS NULL OR l.session_id=?) '
                              f'AND (? IS NULL OR l.{key}=?)', (project, session, session, ticket, ticket)):
            yield dict(row, project_id=project, kind=kind, ticket_id=row[key])
        if kind != 'open':
            continue
        for row in db.execute("""WITH owners AS (SELECT session_id,project_id FROM bindings UNION
                SELECT session_id,project_id FROM session_links)
                SELECT o.*, t.tty,t.pid,t.process_start, (SELECT count(*) FROM owners WHERE session_id=o.session_id) AS owners
                FROM runtime_openings o JOIN owners s USING(session_id) LEFT JOIN runtime_terminals t USING(session_id) WHERE s.project_id=?
                AND NOT EXISTS (SELECT 1 FROM runtime_open_ops x WHERE x.ticket=o.ticket AND x.session_id=o.session_id AND x.finished_at IS NULL)
                AND (? IS NULL OR o.session_id=?) AND (? IS NULL OR o.ticket=?)""",
                              (project, session, session, ticket, ticket)):
            yield dict(row, legacy=True, project_id=project, kind=kind, ticket_id=row['ticket'], revision=0,
                       wake_gen=0, finished_at=None, process_evidence=None)


def observed(row):
    raw = row['process_evidence']
    cache = prepared_processes.get()
    if cache is not None:
        if raw not in cache:
            raise WorkspaceError('VERSION_CONFLICT', 'Process evidence changed during observation')
        states = cache[raw]
    else:
        states = processes.observations(raw)
    # Earlier focus receipts kept the caller's PID after the synchronous call returned.
    if 'action' in row.keys() and row['action'] == 'focus' and row['state'] == 'unknown':
        states = {key: value for key, value in states.items() if key != 'worker'}
    if 'tty' in row.keys() and row['tty']:
        terminal = (row['pid'], row['tty'], row['process_start'])
        if cache is not None:
            if terminal not in cache:
                raise WorkspaceError('VERSION_CONFLICT', 'Terminal changed during observation')
            status = cache[terminal]
        else:
            status = terminal_status(terminal)
        return dict(states, terminal=status)
    return states


def terminal_status(terminal):
    from .runtime import _process_start
    pid, tty, birth = terminal
    return processes.MATCH if birth and _process_start(pid, tty) == birth else processes.UNKNOWN


def pending(row):
    return not row['finished_at'] and row['state'] not in TERMINAL


def unconsumed(row):
    if row.get('consumed_at') or row.get('authorized_at'):
        return False
    if row.get('process_evidence'):
        evidence = json.loads(row['process_evidence'])
        if any(evidence.get(key) for key in ('worker','launcher','host')):
            return False
    kind, state = row['kind'], row['state']
    if kind == 'start':
        return state in ('worker_requested', 'reserved') and bool((row['prompt'] or '').strip())
    if kind == 'launch':
        if state != 'reserved' or not (row['packet'] or '').strip():
            return False
        try:
            packet = json.loads(row['packet'])
        except ValueError:
            return False
        return bool(packet) and not (isinstance(packet,dict) and ('worker_pid' in packet or 'process_group' in packet))
    return state in ('reserved', 'open_requested')


def start_wakeable(row):
    if row.get('session_id') or not unconsumed(row) or not row.get('auth_snapshot') or not row.get('workdir_identity'):
        return False
    try:
        prompt = json.loads(row['prompt'])
        auth = json.loads(row['auth_snapshot'])
    except (TypeError, ValueError):
        return False
    return (isinstance(auth, dict) and auth.get('v') == 1 and auth.get('capability') == 'start'
            and all(auth.get(k) == row[k] for k in ('project_id', 'task_id', 'role_id', 'installation_id', 'policy_revision'))
            and {'model', 'effort'} <= auth.keys() and isinstance(prompt, dict)
            and prompt.get('route_digest') == auth.get('route_digest')
            and {'purpose', 'scope', 'goal', 'acceptance', 'role_prompt', 'route_digest'} <= prompt.keys()
            and all(prompt.get(k) == row[k] for k in ('project_id', 'task_id', 'role_id', 'workdir', 'policy_revision'))
            and isinstance(prompt.get('initial_message'), str) and bool(prompt['initial_message'].strip()))


def project_view(row, *, probe=True):
    view = {key: row.get(key) for key in ('kind', 'ticket_id', 'project_id', 'session_id', 'state', 'revision',
            'wake_gen', 'consumed_at', 'authorized_at', 'finished_at', 'error_code', 'detail')}
    actions = []
    if pending(row):
        actions.append('reconcile')
        if unconsumed(row):
            actions.append('cancel')
            if (row['kind'] == 'start' and start_wakeable(row) or
                    row['kind'] == 'launch' and row.get('auth_snapshot') and row.get('workdir_identity')):
                actions.append('wake')
    reason = row.get('detail') or row['state']
    if row.get('owners',1) != 1:
        actions.clear()
        reason = 'Ticket ownership is ambiguous'
    if row['kind'] == 'open':
        view.update(channel=row.get('channel'),window_requested_at=row.get('woken_at'))
    if row.get('legacy') and row.get('tty'):
        view['terminal'] = row['tty']
    return dict(view, actions=actions, legacy=bool(row.get('legacy')), reason=reason,
                observations=observed(row) if probe else {})


def guard_idle(db, project, session=None):
    rows = [project_view(row, probe=False) for row in inventory(db, project, session=session) if pending(row)]
    if rows:
        raise WorkspaceError('WORKSPACE_RUNTIME_BUSY', 'Resolve the outstanding runtime tickets',
                             dict(project_id=project, tickets=rows,next_action=dict(command='session.ticket-status',
                                  params={k: rows[0][k] for k in ('project_id','kind','ticket_id')})))


def handle(db, command, p, *, verified_wake=False):
    op = command.removeprefix('session.ticket-')
    kind, key, sid = p.get('kind'), p.get('ticket_id'), p.get('session_id')
    if kind is None and op == 'list':
        kinds = TABLES
    elif isinstance(kind, str) and kind in TABLES:
        kinds = [kind]
    else:
        raise WorkspaceError('INVALID_INPUT', 'Select a ticket kind')
    if op != 'list' and not key:
        raise WorkspaceError('INVALID_INPUT', 'Select an exact ticket ID')
    rows = list(inventory(db, p['project_id'], kinds, sid, key))
    if op == 'list':
        return {'tickets': [project_view(r) for r in rows if pending(r)]}
    if not rows:
        raise WorkspaceError('NOT_FOUND', 'Ticket not found in this project')
    row = rows[0]
    if len(rows) != 1 or op != 'status' and row.get('owners', 1) != 1:
        raise WorkspaceError('RECONCILE_REQUIRED', 'Ticket ownership is ambiguous')
    view = project_view(row)
    if op == 'status':
        if kind == 'open':
            session = db.execute('SELECT installation_id,native_id FROM sessions WHERE session_id=?',
                                 (row['session_id'],)).fetchone()
            view.update(dict(session))
            result = json.loads(row.get('result_json') or '{}')
            for field in ('action', 'executed', 'exit_code', 'reason'):
                if field in result and (field != 'reason' or result[field] and not row.get('detail')):
                    view[field] = result[field]
        view['process_evidence'] = json.loads(row['process_evidence'] or 'null')
        return view
    from .task_engine import require_human_acceptance
    require_human_acceptance(p)
    if sid != row['session_id'] or not p.get('request_id') or type(p.get('expected_revision')) is not int or p['expected_revision'] < 0:
        raise WorkspaceError('INVALID_INPUT', 'Supply the exact session, request ID and nonnegative revision')
    if p['expected_revision'] != row['revision'] or not pending(row):
        raise WorkspaceError('VERSION_CONFLICT', 'Ticket has changed', view)
    if op == 'wake' and row['kind'] == 'open':
        raise WorkspaceError('RECONCILE_REQUIRED','Open tickets have no generic wake action',view)
    if op not in view['actions']:
        raise WorkspaceError('RECONCILE_REQUIRED', 'The ticket cannot be processed in this state', view)
    table, field = TABLES[kind]
    if op == 'wake':
        from .runtime import verify_ticket
        if not verified_wake:
            verify_ticket(db, row)
        state = 'worker_requested' if kind == 'start' else 'reserved'
        db.execute(f'UPDATE {table} SET state=?,wake_gen=wake_gen+1,woken_at=?,revision=revision+1 WHERE {field}=?',
                   (state, now(), key))
    else:
        reason = p.get('reason')
        if not isinstance(reason, str) or not reason.strip():
            raise WorkspaceError('INVALID_INPUT', 'Supply a reason for the decision')
        disp = 'not_started' if op == 'cancel' else p.get('disposition')
        evidence = {'basis': 'unconsumed'} if op == 'cancel' else p.get('evidence')
        if disp not in ('not_started', 'stopped') or not isinstance(evidence, dict):
            raise WorkspaceError('INVALID_INPUT', 'Supply a disposition and structured evidence')
        if op == 'reconcile':
            required = ('native_target', 'method', 'worker_disposition', 'observation')
            if not all(isinstance(evidence.get(k), str) and evidence[k].strip() for k in required):
                raise WorkspaceError('INVALID_INPUT', 'Required evidence fields: ' + ', '.join(required))
            if row.get('legacy') and row['state'] == 'opened':
                session = db.execute('SELECT installation_id,native_id FROM sessions WHERE session_id=?', (sid,)).fetchone()
                terminal = evidence.get('terminal')
                if (disp != 'stopped' or evidence.get('installation_id') != session['installation_id']
                        or evidence['native_target'].strip() != session['native_id']
                        or not isinstance(terminal, str) or not terminal.strip()
                        or row.get('tty') and terminal.strip() != row['tty']
                        or evidence.get('terminal_closed') is not True
                        or not isinstance(evidence.get('worker_verification'), str)
                        or not evidence['worker_verification'].strip()):
                    raise WorkspaceError('RECONCILE_REQUIRED', 'Verify the exact installation, native session, '
                                         'closed terminal and former worker environment', view)
                required += ('installation_id', 'terminal', 'worker_verification')
            evidence = {k: evidence[k].strip() for k in required}
            if row.get('legacy') and row['state'] == 'opened':
                evidence['terminal_closed'] = True
            if evidence['worker_disposition'] not in ('exited','isolated','never_started'):
                raise WorkspaceError('RECONCILE_REQUIRED', 'Confirm that the worker has exited or been isolated', view)
            if evidence['observation'] != disp or evidence['worker_disposition'] == 'never_started' and not unconsumed(row):
                raise WorkspaceError('RECONCILE_REQUIRED','Record the verified host outcome and resolution of the worker',view)
            if sid:
                native = db.execute('SELECT native_id FROM sessions WHERE session_id=?',(sid,)).fetchone()
                if evidence['native_target'] not in (sid,native[0]):
                    raise WorkspaceError('RECONCILE_REQUIRED','Evidence refers to another session',view)
            never_authorized = (row.get('auth_snapshot') and row.get('consumed_at') and not row.get('authorized_at')
                                and row['state'] in ('claimed','awaiting_receipt'))
            if (kind == 'open' and never_authorized and processes.MATCH in view['observations'].values()):
                # Revoke the outstanding grant generation while retaining the mutex.
                # The service reports the refusal after this change and its request key commit.
                if row.get('error_code') != 'RECONCILE_REQUIRED':
                    db.execute("""UPDATE runtime_open_ops SET wake_gen=wake_gen+1,revision=revision+1,
                               error_code='RECONCILE_REQUIRED',detail=? WHERE open_id=?""",
                               ('Start permission withheld. Verify worker isolation and host exit.', key))
                return project_view(next(inventory(db, p['project_id'], kinds, sid, key)))
            if (processes.MATCH in view['observations'].values()
                    or disp == 'not_started' and not (unconsumed(row) or never_authorized)):
                raise WorkspaceError('RECONCILE_REQUIRED', 'Verify worker isolation and host exit', view)
        if row.get('legacy'):
            if db.execute('SELECT 1 FROM runtime_open_ops WHERE open_id=?', (key,)).fetchone():
                raise WorkspaceError('VERSION_CONFLICT', 'Legacy opening ID is already in use')
            db.execute("""INSERT INTO runtime_open_ops(open_id,project_id,session_id,ticket,action,state,created_at)
                          VALUES(?,?,?,?,'resume',?,?)""", (key, p['project_id'], sid, key, row['state'], row['created_at']))
        if kind == 'launch':
            from . import task_engine
            attempt = db.execute('SELECT task_id FROM attempts WHERE attempt_id=?', (key,)).fetchone()
            task = task_engine.get_task(db, dict(p, task_id=attempt[0]))
            task_engine.reconcile(db, task, dict(p, attempt_id=key, disposition=disp, source='user'), reason,
                                  ticket_decision=True)
        if kind == 'start' and sid and disp == 'stopped':
            db.execute("""UPDATE sessions SET state='stopped',observed_at=? WHERE session_id=?
                          AND NOT EXISTS (SELECT 1 FROM attempts WHERE session_id=sessions.session_id
                                          AND run_state IN ('dispatch_pending','running','unknown','cancelling'))""",
                       (now(), sid))
        if kind == 'open':
            result = json.loads(row.get('result_json') or '{}')
            action = result.get('action') or row.get('action') or 'resume'
            if row['state'] == 'open_requested' or row.get('woken_at'):
                action = 'open_requested'
            result.update(action=action, executed=False, exit_code=None, reason=reason)
            db.execute('UPDATE runtime_open_ops SET result_json=?,error_code=NULL WHERE open_id=?', (json.dumps(result), key))
        clear = {'launch': ',packet=NULL', 'start': ',prompt=NULL', 'open': ''}[kind]
        db.execute(f'UPDATE {table} SET state=?,finished_at=?,detail=?,wake_gen=wake_gen+1,revision=revision+1{clear} WHERE {field}=?',
                   (disp, now(), reason, key))
        if kind == 'open' and row.get('ticket'):
            db.execute('DELETE FROM runtime_openings WHERE ticket=? AND session_id=?', (row['ticket'], sid))
        db.execute("""INSERT INTO runtime_ticket_decisions VALUES(?,?,?,?,?,?,?,?,?,?,'user',?)""",
                   (kind, key, p['project_id'], sid, op, disp, row['state'], row['revision'], reason,
                    json.dumps(evidence), now()))
    return project_view(next(inventory(db, p['project_id'], kinds, sid, key)))


def task_reconcile(db, task, attempt, p, reason):
    row = next(inventory(db,task['project_id'],['launch'],ticket=attempt['attempt_id']))
    if processes.MATCH in observed(row).values():
        raise WorkspaceError('RECONCILE_REQUIRED', 'Worker or host is still active', project_view(row))
    return handle(db, 'session.ticket-reconcile', dict(p, kind='launch', ticket_id=attempt['attempt_id'], reason=reason))

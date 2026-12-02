"""Public batch-four contracts on a production workspace, without a model host."""
from contextlib import closing, contextmanager
import io
import json
import os
from pathlib import Path
import subprocess
import sys
import tempfile
import time
from types import SimpleNamespace
import unittest
from unittest.mock import patch

from crew import process_evidence as proc, runtime, task_engine
from crew.workspace import Workspace, _connect
from crew.workspace_base import WorkspaceError
from crew.workspace_cli import parse_command


class TicketContract(unittest.TestCase):
    def setUp(self):
        temp = tempfile.TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        self.folder = Path(temp.name).resolve()
        self.root = self.folder / '项目 #4'
        self.root.mkdir()
        self.profile = self.folder / 'profile'
        self.profile.mkdir()
        self.ws = Workspace(self.folder / 'workspace.db')
        self.db = _connect(self.ws.path)
        self.addCleanup(self.db.close)
        self.project = self.ws.call('project.register', dict(path=str(self.root)))['project_id']
        self.ws.call('route.init', dict(project_id=self.project))
        self.install = self.ws.call('runtime.register', dict(adapter='codex', path=sys.executable,
                                                             profile_dir=str(self.profile)))['installation_id']
        self.db.execute('UPDATE runtimes SET fingerprint=?,capabilities=?', (runtime._fingerprint(sys.executable),
            json.dumps(dict(start='declared',resume='declared',dispatch='declared',model='declared',effort='declared'))))
        self.role = self.ws.call('role.create', dict(project_id=self.project,role_type='tester',group='execution',
                                                     runtime_id=self.install))['role_id']
        self.task = self.ws.call('task.create', dict(project_id=self.project,title='check',accountable_role_id=self.role))
        self.base = dict(project_id=self.project,role_id=self.role,task_id=self.task['task_id'],installation_id=self.install)

    def bind(self):
        return self.ws.call('session.bind', dict(self.base,native_id='native-1',state='idle'))

    def start(self):
        with patch.object(runtime,'_background'):
            return self.ws.call('session.start',dict(self.base,execute=True,prompt='private message',request_id='first'))

    def disable(self):
        self.db.execute("""INSERT OR REPLACE INTO workspace_imports(project_id,source_key,host,source,kind,legacy_key,payload)
                           VALUES(?,'setting','codex','fixture','config','setting',?)""",
                        (self.project,json.dumps(dict(scope='project',enabled=False))))

    def error(self, code, command, params):
        with self.assertRaises(WorkspaceError) as raised:
            self.ws.call(command,params)
        self.assertEqual(raised.exception.code,code)
        return raised.exception

    def concurrent_writes(self):
        other = _connect(self.ws.path)
        self.addCleanup(other.close)
        other.execute('CREATE TABLE unrelated_writes (id INTEGER PRIMARY KEY)')
        return lambda: other.execute('INSERT INTO unrelated_writes DEFAULT VALUES')

    def test_start_rechecks_claim_and_gate_without_replaying_launch(self):
        ticket = self.start()
        write = self.concurrent_writes()
        verified = []
        verify = runtime.runtime_auth.verify_ticket

        def race(db, row):
            inst = verify(db, row)
            claimed = bool(row['consumed_at'])
            if claimed not in verified:
                write()
            verified.append(claimed)
            return inst

        argv = [sys.executable, '-c', """print('{"type":"thread.started","thread_id":"created"}')"""]
        with patch.object(runtime, 'verify_ticket', race), patch.object(runtime.runtime_auth, 'verify_ticket', race), \
                patch.object(runtime, '_dispatch_argv', return_value=(argv, None)) as dispatch:
            runtime._run_start(self.db, ticket['start_id'], ticket['wake_gen'])
            runtime._run_start(self.db, ticket['start_id'], ticket['wake_gen'])
        dispatch.assert_called_once()
        self.assertEqual(verified, [False, False, True, True])
        status = runtime._start_view(self.db, ticket['start_id'])
        self.assertEqual(status['state'], 'bound')
        self.assertTrue(status['authorized_at'] and status['finished_at'])

    def test_start_claim_contention_preserves_unconsumed_input(self):
        ticket = self.start()
        write = self.concurrent_writes()
        before = self.db.execute('SELECT * FROM runtime_starts').fetchone()
        with patch.object(runtime, 'verify_ticket', side_effect=lambda *_: write()), self.assertRaises(WorkspaceError) as error:
            runtime._run_start(self.db, ticket['start_id'], ticket['wake_gen'])
        self.assertEqual(error.exception.code, 'DATABASE_BUSY')
        self.assertEqual(before, self.db.execute('SELECT * FROM runtime_starts').fetchone())
        self.assertFalse(self.db.in_transaction)

    def test_dispatch_gate_contention_leaves_claim_pending_without_native_launch(self):
        sid = self.bind()['session_id']
        with patch.object(runtime, '_background'):
            dispatch = self.ws.call('task.dispatch', dict(self.base, session_id=sid, launch=True,
                                    expected_version=self.task['revision'], request_id='dispatch'))
        key = dispatch['attempt_id']
        write = self.concurrent_writes()
        verify = runtime.runtime_auth.verify_ticket

        def race(db, row):
            inst = verify(db, row)
            write()
            return inst

        marker = self.folder / 'launched'
        argv = [sys.executable, '-c', 'from pathlib import Path; import sys; Path(sys.argv[1]).touch()', str(marker)]
        with patch.object(runtime.runtime_auth, 'verify_ticket', race), \
                patch.object(runtime, '_dispatch_argv', return_value=(argv, None)), self.assertRaises(WorkspaceError) as error:
            runtime._run_attempt(self.db, key, dispatch['launch']['wake_gen'])
        self.assertEqual(error.exception.code, 'DATABASE_BUSY')
        self.assertFalse(marker.exists())
        row = self.db.execute('SELECT * FROM runtime_launches WHERE attempt_id=?', (key,)).fetchone()
        self.assertTrue(row['consumed_at'])
        self.assertEqual((row['state'], row['authorized_at'], row['finished_at']), ('awaiting_receipt', None, None))

    def test_desktop_open_rechecks_claim_after_concurrent_commit(self):
        sid = self.bind()['session_id']
        write = self.concurrent_writes()
        check = runtime.open_tickets.check
        observed = []

        def race(*args):
            result = check(*args)
            if not observed:
                write()
            observed.append(result[0]['state'])
            return result

        params = dict(self.base, session_id=sid, terminal='desktop', execute=True)
        with patch.object(runtime.open_tickets, 'check', race), patch.object(runtime, '_desktop_launcher', return_value=['fixture']), \
                patch.object(runtime, '_background') as wake:
            result = self.ws.call('session.open', params)
        self.assertEqual(result['state'], 'open_requested')
        self.assertEqual(observed, ['reserved', 'reserved'])
        wake.assert_called_once()

    def test_contract_wake_cancel_old_generation_and_cache(self):
        initial = self.start()
        selector = dict(project_id=self.project,kind='start',ticket_id=initial['start_id'])
        def wake(args):
            with closing(_connect(self.ws.path,timeout=.05)) as other:
                other.execute('BEGIN IMMEDIATE')
                self.assertEqual(args[-2:], [initial['start_id'], str(initial['wake_gen']+1)])
        with patch.object(runtime,'_background',side_effect=wake):
            woken = self.ws.call('session.ticket-wake',dict(selector,request_id='wake',expected_revision=initial['revision']))
        with patch.object(runtime,'_dispatch_argv') as make_native:
            runtime._run_start(self.db,initial['start_id'],initial['wake_gen'])
            self.error('VERSION_CONFLICT','session.ticket-cancel',dict(selector,expected_revision=initial['revision'],
                                                                       reason='cancel',request_id='stale'))
            cancel = dict(selector,expected_revision=woken['revision'],reason='cancel',request_id='cancel')
            result = self.ws.call('session.ticket-cancel',cancel)
            self.assertEqual(self.ws.call('session.ticket-cancel',cancel),result)
            self.error('REQUEST_CONFLICT','session.ticket-cancel',dict(cancel,reason='different'))
            runtime._run_start(self.db,initial['start_id'],woken['wake_gen'])
            make_native.assert_not_called()
        status = self.ws.call('session.ticket-status',dict(selector,request_id='query'))
        self.assertEqual(status['state'],'not_started')
        self.assertNotIn('private message',json.dumps(status))
        self.assertEqual(self.db.execute('SELECT count(*) FROM workspace_requests WHERE request_id=?',('query',)).fetchone()[0],0)
        self.assertEqual(self.db.execute('SELECT count(*) FROM runtime_ticket_decisions').fetchone()[0],1)
        self.assertIsNone(self.db.execute('SELECT prompt FROM runtime_starts').fetchone()[0])

    def test_contract_start_replay_recovers_committed_reservation_and_expired_wake(self):
        params = dict(self.base, execute=True, prompt='first message', request_id='recover')
        with patch.object(runtime, 'start_session', side_effect=InterruptedError), self.assertRaises(InterruptedError):
            self.ws.call('session.start', params)
        key = self.db.execute('SELECT start_id FROM runtime_starts').fetchone()[0]
        cached = json.loads(self.db.execute("SELECT result FROM workspace_requests WHERE request_id='recover'").fetchone()[0])
        self.assertEqual(cached['start_id'], key)
        with patch.object(runtime, '_background', side_effect=OSError):
            failed = self.ws.call('session.start', params)
        self.assertEqual(failed['state'], 'reserved')
        self.assertEqual(json.loads(self.db.execute('SELECT prompt FROM runtime_starts').fetchone()[0])['initial_message'],
                         params['prompt'])
        with patch.object(runtime, '_background') as spawn:
            first = self.ws.call('session.start', params)
            self.assertEqual(self.ws.call('session.start', params), first)
            spawn.assert_called_once()
            self.db.execute("UPDATE runtime_starts SET woken_at='2000-01-01T00:00:00+00:00'")
            second = self.ws.call('session.start', params)
            self.assertEqual((second['start_id'], second['wake_gen']), (key, first['wake_gen'] + 1))
            self.assertEqual(spawn.call_args.args[0][-4:], ['start', str(self.ws.path), key, str(second['wake_gen'])])
        # The previous caller's failed spawn must not roll back the newer request.
        with patch.object(runtime, '_background', side_effect=OSError):
            runtime.wake_worker(self.db, first)
        self.assertEqual(runtime._start_view(self.db, key), second)

        marker = self.folder / 'received'
        script = """import json, sys
with open(sys.argv[1], 'a') as marker:
    print(sys.stdin.read(), file=marker)
print(json.dumps(dict(type='thread.started', thread_id='new-native')))
"""
        real_gate = runtime.runtime_auth.gated_process
        seen = []

        @contextmanager
        def inspect_gate(*args, **options):
            seen.append(self.ws.call('session.start', params))
            with real_gate(*args, **options) as child:
                seen.append(self.ws.call('session.start', params))
                yield child
                seen.append(self.ws.call('session.start', params))

        with patch.object(runtime.runtime_auth, 'gated_process', inspect_gate), patch.object(runtime, '_background') as wake, \
                patch.object(runtime, '_dispatch_argv', return_value=([sys.executable, '-c', script, str(marker)], 'one')):
            runtime._run_start(self.db, key, second['wake_gen'])
            runtime._run_start(self.db, key, first['wake_gen'])
            finished = self.ws.call('session.start', params)
            wake.assert_not_called()
        self.assertEqual([(r['state'], bool(r['authorized_at'])) for r in seen],
                         [('awaiting_receipt', False), ('awaiting_receipt', True), ('bound', True)])
        self.assertEqual(finished['session_id'], seen[-1]['session_id'])
        self.assertTrue(finished['finished_at'])
        self.assertEqual(marker.read_text(encoding='utf-8').splitlines(), ['one'])
        version = self.db.execute('PRAGMA data_version').fetchone()[0]
        for op in ('status', 'list'):
            self.ws.call('session.ticket-' + op, dict(project_id=self.project, kind='start', ticket_id=key,
                                                      request_id='readonly'))
        self.assertEqual(self.db.execute('PRAGMA data_version').fetchone()[0], version)

    def test_contract_partial_prompt_cannot_wake_or_claim(self):
        first = self.start()
        self.db.execute("UPDATE runtime_starts SET prompt='{}',woken_at=NULL")
        with patch.object(runtime, '_background') as spawn, patch.object(runtime, '_dispatch_argv') as host:
            current = self.ws.call('session.start', dict(self.base, execute=True, prompt='private message', request_id='first'))
            self.assertNotIn('wake', current['actions'])
            runtime._run_start(self.db, first['start_id'], first['wake_gen'])
            host.assert_not_called()
            spawn.assert_not_called()
        self.assertIsNone(current['consumed_at'])

    def test_contract_racing_opens_reserve_one_window(self):
        from concurrent.futures import ThreadPoolExecutor
        from threading import Barrier
        sid = self.bind()['session_id']
        base = dict(self.base, session_id=sid, execute=True, terminal='desktop')
        for keyed in (False, True):
            params = dict(base, request_id='race') if keyed else base
            barrier = Barrier(2)
            def submit(_):
                barrier.wait(timeout=5)
                return self.ws.call('session.open', params)
            with self.subTest(keyed=keyed), patch.object(runtime, '_desktop_launcher', return_value=['fixture']), \
                    patch.object(runtime, '_background') as wake, ThreadPoolExecutor(max_workers=2) as callers:
                results = list(callers.map(submit, range(2)))
                wake.assert_called_once()
                self.assertEqual(len({r['open_id'] for r in results}), 1 if keyed else 2)
                if not keyed:
                    self.assertEqual({r['action'] for r in results}, {'open_requested', 'locate'})
            ticket = self.db.execute('SELECT ticket FROM runtime_openings').fetchone()[0]
            selector = dict(project_id=self.project, session_id=sid, kind='open', ticket_id=ticket)
            current = self.ws.call('session.ticket-status', selector)
            self.ws.call('session.ticket-cancel', dict(selector, request_id='cancel-' + ticket,
                         expected_revision=current['revision'], reason='cancel unclaimed window'))

    def test_contract_ambiguous_or_colliding_legacy_open_is_preserved(self):
        sid = self.bind()['session_id']
        self.db.execute("INSERT INTO runtime_openings VALUES(?,'original','opened','time')", (sid,))
        other = self.folder / 'other'
        other.mkdir()
        pid = self.ws.call('project.register', dict(path=str(other)))['project_id']
        self.db.execute("INSERT INTO bindings VALUES('other',?,?,'import',?)", (pid, self.role, sid))
        selector = dict(project_id=self.project, session_id=sid, kind='open', ticket_id='original')
        self.assertEqual(self.ws.call('session.ticket-status', selector)['actions'], [])
        evidence = dict(installation_id=self.install, native_target='native-1', terminal='console A',
                        terminal_closed=True, worker_verification='retired old VM', worker_disposition='isolated',
                        observation='stopped', method='checked native history')
        decision = dict(selector, expected_revision=0, request_id='resolve', disposition='stopped',
                        evidence=evidence, reason='terminated original host')
        self.error('RECONCILE_REQUIRED', 'session.ticket-reconcile', decision)
        self.db.execute("DELETE FROM bindings WHERE binding_id='other'")
        self.error('NOT_FOUND', 'session.ticket-status', dict(selector, project_id=pid))
        self.db.execute("""INSERT INTO runtime_open_ops(open_id,project_id,session_id,action,state,created_at,finished_at)
                        VALUES('original',?,?,'locate','finished','time','later')""", (pid, sid))
        self.error('VERSION_CONFLICT', 'session.ticket-reconcile', decision)
        self.assertEqual(self.db.execute('SELECT ticket FROM runtime_openings').fetchone()[0], 'original')
        self.assertEqual(self.db.execute('SELECT count(*) FROM runtime_ticket_decisions').fetchone()[0], 0)

    def test_contract_direct_open_and_service_share_interrupted_request(self):
        sid = self.bind()['session_id']
        params = dict(self.base, session_id=sid, request_id='open-key', terminal='desktop', execute=True)
        with patch.object(runtime, '_desktop_launcher', return_value=['fixture']), \
                patch.object(runtime.open_tickets, 'execute', side_effect=InterruptedError), self.assertRaises(InterruptedError):
            runtime.open_session(self.db, params, terminal='desktop')
        with patch.object(runtime, '_background') as spawn:
            result = self.ws.call('session.open', params)
            self.assertEqual(result['state'], 'reserved')
            self.assertEqual(runtime.open_session(self.db, params, terminal='desktop'), result)
            self.error('REQUEST_CONFLICT', 'session.open', dict(params, terminal='current'))
            new = self.ws.call('session.open', dict(params, request_id='another'))
            self.assertEqual((new['action'], new['opening_ticket']['ticket_id']), ('locate', result['open_id']))
            self.assertNotEqual(new['open_id'], result['open_id'])
            spawn.assert_not_called()

    def test_contract_focus_claim_survives_interrupted_action(self):
        sid = self.bind()['session_id']
        self.db.execute("UPDATE runtimes SET capabilities=json_set(capabilities,'$.focus','declared')")
        self.db.execute("INSERT INTO runtime_openings VALUES(?,'existing','opened','time')", (sid,))
        params = dict(self.base, session_id=sid, request_id='focus', execute=True)
        with patch.object(runtime, '_focus_target', return_value='/dev/ttys123'), \
                patch.object(runtime, '_focus_terminal', side_effect=InterruptedError) as focus:
            with self.assertRaises(InterruptedError):
                self.ws.call('session.open', params)
            replay = self.ws.call('session.open', params)
            self.assertEqual((replay['state'], replay['actions']), ('claimed', ['reconcile']))
            focus.assert_called_once()
        self.settle_focus(sid, replay)

    def settle_focus(self, sid, operation):
        selector = dict(project_id=self.project, session_id=sid, kind='open', ticket_id=operation['open_id'])
        decision = dict(selector, request_id='settle-' + operation['open_id'], expected_revision=operation['revision'],
                        reason='checked focus call', disposition='stopped', evidence=dict(native_target='native-1',
                        method='checked focus invocation', worker_disposition='exited', observation='stopped'))
        self.assertEqual(self.ws.call('session.ticket-reconcile', decision)['state'], 'stopped')
        self.assertEqual(self.db.execute('SELECT ticket FROM runtime_openings').fetchone()[0], 'existing')

    def test_contract_failed_focus_can_be_reconciled_in_same_process(self):
        sid = self.bind()['session_id']
        self.db.execute("UPDATE runtimes SET capabilities=json_set(capabilities,'$.focus','declared')")
        self.db.execute("INSERT INTO runtime_openings VALUES(?,'existing','opened','time')", (sid,))
        for case in ('nonzero', 'timeout', 'old-receipt'):
            params = dict(self.base, session_id=sid, request_id=case, execute=True)
            with self.subTest(case=case), patch.object(runtime, '_focus_target', return_value='/dev/ttys123'), \
                    patch.object(runtime.subprocess, 'run', return_value=subprocess.CompletedProcess([], 1, ''),
                                 side_effect=subprocess.TimeoutExpired('osascript', 5) if case == 'timeout' else None) as focus:
                opened = self.ws.call('session.open', params)
                self.assertEqual((opened['state'], opened['error_code']), ('unknown', 'RECONCILE_REQUIRED'))
                if case == 'old-receipt':
                    self.db.execute('UPDATE runtime_open_ops SET process_evidence=? WHERE open_id=?',
                                    (json.dumps(dict(v=1, worker=proc.capture(os.getpid()))), opened['open_id']))
                self.settle_focus(sid, opened)
                replay = self.ws.call('session.open', params)
                self.assertEqual((replay['open_id'], replay['state']), (opened['open_id'], 'stopped'))
                focus.assert_called_once()

    def test_contract_terminal_worker_killed_while_host_still_alive(self):
        from _runtime_fixture import write_host
        release = self.root / 'release'
        ready = self.root / 'entered'
        host = write_host(self.folder / 'fixture host', body="""
Path('entered').write_text('received')
end = time.monotonic() + 10
while not Path('release').exists() and time.monotonic() < end:
    time.sleep(.02)
""")
        self.db.execute('UPDATE runtimes SET path=?,fingerprint=? WHERE installation_id=?',
                        (str(host), runtime._fingerprint(host), self.install))
        sid = self.bind()['session_id']
        params = dict(self.base, session_id=sid, terminal='desktop', execute=True, request_id='open')
        with patch.object(runtime, '_background') as background, patch.object(runtime, '_desktop_launcher', return_value=['fixture']):
            opened = self.ws.call('session.open', params)
            argv = background.call_args.args[0]
            with patch.object(runtime.subprocess, 'call', return_value=0), patch.object(sys.stdin, 'isatty', return_value=False):
                runtime._interactive(self.db, opened['open_id'], opened['wake_gen'])
        if os.name == 'nt':
            # Own the actual worker handle and attach real console standard streams.
            argv = [sys._base_executable or sys.executable, *argv[1:]]
            options = dict(creationflags=subprocess.CREATE_NEW_CONSOLE)
        else:
            master, slave = os.openpty()
            self.addCleanup(os.close, master)
            self.addCleanup(os.close, slave)
            options = dict(stdin=slave, stdout=slave, stderr=subprocess.PIPE)
        with subprocess.Popen(argv, **options) as worker:
            try:
                end = time.monotonic() + 5
                while not ready.exists() and worker.poll() is None and time.monotonic() < end:
                    time.sleep(.02)
                self.assertTrue(ready.exists(), worker.stderr.read() if worker.stderr and worker.poll() is not None else 'host not ready')
                selector = dict(project_id=self.project, kind='open', ticket_id=opened['open_id'], session_id=sid)
                status = self.ws.call('session.ticket-status', selector)
                while status['observations'].get('host') != proc.MATCH and time.monotonic() < end:
                    time.sleep(.02)
                    status = self.ws.call('session.ticket-status', selector)
                self.assertEqual(status['observations'].get('host'), proc.MATCH)
                worker.kill()
                worker.wait(3)
                claimed = self.ws.call('session.open', params)
                self.assertEqual((claimed['state'], bool(claimed['authorized_at'])), ('claimed', True))
                decision = dict(selector, request_id='settle', expected_revision=claimed['revision'], reason='checked fixture',
                                disposition='stopped', evidence=dict(native_target='native-1', method='checked fixture exit',
                                worker_disposition='exited', observation='stopped'))
                blocked = self.error('RECONCILE_REQUIRED', 'session.ticket-reconcile', decision)
                self.assertEqual(blocked.details['observations']['host'], proc.MATCH)
            finally:
                release.touch()
                if worker.poll() is None:
                    worker.kill()
        end = time.monotonic() + 5
        while proc.MATCH in self.ws.call('session.ticket-status', selector)['observations'].values() and time.monotonic() < end:
            time.sleep(.02)
        self.assertEqual(self.ws.call('session.ticket-reconcile', decision)['state'], 'stopped')
        self.assertEqual(self.ws.call('session.open', params)['state'], 'stopped')
        with patch.object(runtime, '_background'), patch.object(runtime, '_desktop_launcher', return_value=['fixture']):
            new = self.ws.call('session.open', dict(params, request_id='new-open'))
        runtime.open_tickets.finish(self.db, opened['open_id'], opened['wake_gen'], claimed, 'finished')
        self.assertEqual(self.db.execute('SELECT ticket FROM runtime_openings').fetchone()[0], new['open_id'])

    def test_contract_reconciliation_fences_ungranted_terminal_without_unlocking(self):
        sid = self.bind()['session_id']
        params = dict(self.base, session_id=sid, terminal='desktop', execute=True, request_id='open')
        with patch.object(runtime, '_desktop_launcher', return_value=['fixture']), patch.object(runtime, '_background'):
            opened = self.ws.call('session.open', params)
        worker = proc.capture(os.getpid())
        key = opened['open_id']
        self.db.execute("""UPDATE runtime_open_ops SET state='claimed',consumed_at='claimed',revision=revision+1,
                        process_evidence=? WHERE open_id=?""", (json.dumps(dict(v=1, worker=worker)), key))
        self.db.execute("UPDATE runtime_openings SET state='opened' WHERE ticket=?", (key,))
        selector = dict(project_id=self.project, kind='open', ticket_id=key, session_id=sid)
        decision = dict(selector, request_id='check', expected_revision=opened['revision']+1, reason='checked host',
                        disposition='not_started', evidence=dict(native_target='native-1', method='history',
                        worker_disposition='isolated', observation='not_started'))
        refused = self.error('RECONCILE_REQUIRED', 'session.ticket-reconcile', decision)
        self.assertEqual(refused.details['wake_gen'], opened['wake_gen']+1)
        self.assertEqual(self.error('RECONCILE_REQUIRED', 'session.ticket-reconcile', decision).details, refused.details)
        self.assertEqual(self.db.execute('SELECT ticket FROM runtime_openings').fetchone()[0], key)
        with self.assertRaises(WorkspaceError) as late, patch.object(runtime.subprocess, 'Popen') as host:
            with runtime.runtime_auth.gated_process(self.db, 'open', key, opened['wake_gen'], worker, str(self.root), []):
                self.fail('stale terminal received a grant')
        self.assertEqual(late.exception.code, 'VERSION_CONFLICT')
        host.assert_not_called()

    def test_contract_legacy_opened_needs_closed_terminal_host_and_worker(self):
        sid = self.bind()['session_id']
        self.db.execute("INSERT INTO runtime_openings VALUES(?,'legacy','opened','time')", (sid,))
        self.db.execute("INSERT INTO runtime_terminals VALUES(?,'/dev/ttys123',124,'birth')", (sid,))
        selector = dict(project_id=self.project, session_id=sid, kind='open', ticket_id='legacy',
                        expected_revision=0, request_id='close', reason='checked former terminal')
        evidence = dict(method='native session history', native_target='native-1', observation='stopped',
                        worker_disposition='isolated')
        params = dict(selector, disposition='stopped', evidence=evidence)
        self.error('RECONCILE_REQUIRED', 'session.ticket-cancel', selector)
        self.error('RECONCILE_REQUIRED', 'session.ticket-reconcile', params)
        evidence.update(installation_id=self.install, terminal='/dev/ttys123', terminal_closed=True,
                        worker_verification='Terminated the original managed execution environment')
        with patch.object(runtime, '_process_start', return_value='birth'):
            self.error('RECONCILE_REQUIRED', 'session.ticket-reconcile', params)
        with patch.object(runtime, '_process_start', return_value=None):
            closed = self.ws.call('session.ticket-reconcile', params)
        self.assertEqual(closed['state'], 'stopped')
        self.assertEqual(self.ws.call('session.ticket-reconcile', params), closed)
        self.assertEqual(self.db.execute('SELECT count(*) FROM runtime_terminals').fetchone()[0], 0)
        self.assertEqual(self.db.execute('SELECT count(*) FROM runtime_openings').fetchone()[0], 0)
        audit = self.db.execute('SELECT source,evidence_json FROM runtime_ticket_decisions').fetchone()
        self.assertEqual((audit['source'], json.loads(audit['evidence_json'])), ('user', evidence))

    def test_contract_open_reserved_before_dispatch_and_rollback(self):
        sid = self.bind()['session_id']
        def after_commit(db,key):
            busy = self.error('WORKSPACE_RUNTIME_BUSY','workspace.rollback',dict(project_id=self.project))
            self.assertEqual(busy.details['tickets'][0]['ticket_id'],key)
            status = self.ws.call('session.ticket-status',dict(project_id=self.project,kind='open',ticket_id=key))
            return self.ws.call('session.ticket-cancel',dict(project_id=self.project,kind='open',ticket_id=key,
                session_id=sid,expected_revision=status['revision'],reason='window cancelled',request_id='stop'))
        params = dict(self.base,session_id=sid,terminal='desktop',execute=True,request_id='open')
        with patch.object(runtime,'_desktop_launcher',return_value=['fixture']), patch.object(runtime.open_tickets,'execute',side_effect=after_commit):
            result = self.ws.call('session.open',params)
        with patch.object(runtime,'_background') as worker:
            self.assertEqual(self.ws.call('session.open',params)['state'],'not_started')
            with self.assertRaises(WorkspaceError):
                runtime._interactive(self.db,result['ticket_id'],1)
            worker.assert_not_called()

    def test_contract_legacy_bound_can_settle_without_rebind(self):
        sid = self.bind()['session_id']
        first = self.start()
        self.db.execute("UPDATE sessions SET workdir_identity=NULL,identity_rev=0")
        self.db.execute("UPDATE runtime_starts SET session_id=?,state='bound',prompt=NULL,auth_snapshot=NULL",(sid,))
        selector = dict(project_id=self.project,kind='start',ticket_id=first['start_id'],session_id=sid,
                        request_id='decision',expected_revision=first['revision'],reason='checked native host')
        evidence = dict(native_target='native-1',method='native session history',worker_disposition='exited',observation='stopped')
        self.error('RECONCILE_REQUIRED','session.ticket-reconcile',dict(selector,disposition='not_started',evidence=evidence))
        command, parsed = parse_command(['session','ticket-reconcile','--evidence',json.dumps(evidence),
                                          '--expected-revision',str(first['revision'])])
        self.assertEqual(parsed['evidence'],evidence)
        self.assertEqual(self.ws.call(command,dict(selector,disposition='stopped',**{'evidence':evidence}))['state'],'stopped')

    def test_unconfirmed_start_exit_keeps_session_busy_until_reconciled(self):
        first = self.start()

        @contextmanager
        def gated(*args, **kwargs):
            self.db.execute("UPDATE runtime_starts SET authorized_at='granted'")
            yield SimpleNamespace(stdout=io.BytesIO(b'{"type":"thread.started","thread_id":"native-1"}\n'),
                                  returncode=0, exit_confirmed=False, exec_failed=False, cwd_changed=False)

        with patch.object(runtime.runtime_auth, 'gated_process', gated):
            runtime._run_start(self.db, first['start_id'], first['wake_gen'])
        session = self.db.execute('SELECT * FROM sessions').fetchone()
        ticket = self.db.execute('SELECT * FROM runtime_starts').fetchone()
        self.assertEqual((session['state'], ticket['state']), ('unknown', 'unknown'))
        sid = session['session_id']
        self.assertEqual(self.ws.call('session.open', dict(self.base, session_id=sid))['action'], 'locate')
        # The synthetic worker is gone before a human verifies the native host.
        with patch.object(proc, 'observations', return_value={'worker': proc.GONE}):
            evidence = dict(native_target='native-1', method='host history', worker_disposition='exited',
                            observation='stopped')
            self.ws.call('session.ticket-reconcile', dict(self.base, session_id=sid, kind='start',
                ticket_id=first['start_id'], request_id='settle', expected_revision=ticket['revision'],
                reason='confirmed exit', disposition='stopped', evidence=evidence))
        self.assertEqual(self.db.execute('SELECT state FROM sessions').fetchone()[0], 'stopped')
        self.assertEqual(self.ws.call('session.open', dict(self.base, session_id=sid))['action'], 'resume')
        self.assertTrue(self.ws.call('task.dispatch', dict(self.base, session_id=sid,
                            expected_version=self.task['revision']))['attempt_id'])

    def test_readonly_rule_projection_after_rollback(self):
        rule = self.profile / 'AGENTS.md'
        rule.write_text('initial', encoding='utf-8')
        sid = self.bind()['session_id']
        attempt = self.ws.call('task.dispatch', dict(self.base, session_id=sid,
                               expected_version=self.task['revision']))['attempt_id']
        rule.write_text('changed', encoding='utf-8')
        self.db.execute("""INSERT OR REPLACE INTO workspace_cutovers
            (project_id,mode,source_digest,sources,backup_path,rollback_path) VALUES(?,'legacy','','{}','','rolled')""",
                        (self.project,))
        params = dict(self.base, read_only=True, request_id='poll')
        with patch.dict(os.environ, CREW_ATTEMPT_ID=attempt), patch.object(runtime, 'lost_dispatches') as probe:
            self.db.execute('BEGIN IMMEDIATE')
            try:
                for command in ('task.events', 'task.list', 'task.overview'):
                    self.ws.call(command, params)
                detail = self.ws.call('task.get', params)
            finally:
                self.db.rollback()
            probe.assert_not_called()
        projection, = detail['compactions']
        self.assertEqual(projection['attempt_id'], attempt)
        self.assertIn(str(rule), projection['rule_sources'])
        self.assertTrue(projection['rules_digest'])
        self.assertTrue(projection['rule_sources_changed'])
        self.assertFalse(self.db.execute("SELECT 1 FROM events WHERE type='recovery.fetched'").fetchone())
        self.assertFalse(self.db.execute("SELECT 1 FROM workspace_requests WHERE request_id='poll'").fetchone())

    def test_rule_snapshot_bounds_git_by_hook_deadline(self):
        sid = self.bind()['session_id']
        (self.root / '.git').mkdir()
        with patch.object(subprocess, 'check_output', side_effect=subprocess.TimeoutExpired('git', .2)) as git:
            with self.assertRaises(WorkspaceError) as error:
                task_engine.rule_snapshot(self.db, self.project, sid, deadline=time.monotonic() + .2)
            self.assertEqual(error.exception.code, 'HOOK_TIMEOUT')
            self.assertGreater(git.call_args.kwargs['timeout'], 0)
            self.assertLessEqual(git.call_args.kwargs['timeout'], .2)
            git.reset_mock()
            with self.assertRaises(WorkspaceError) as error:
                task_engine.rule_snapshot(self.db, self.project, sid, deadline=time.monotonic() - 1)
            self.assertEqual(error.exception.code, 'HOOK_TIMEOUT')
            git.assert_not_called()

    def test_gate_records_workdir_loss_after_ready(self):
        from crew import launch_gate, workdir_identity
        snapshot = workdir_identity.collect(self.project, self.root, self.root)
        (self.folder / 'identity').write_text(json.dumps(snapshot), encoding='utf-8')
        host_marker = self.folder / 'host-ran'
        command = [sys.executable, launch_gate.__file__, str(self.folder), sys.executable, '-c',
                   'from pathlib import Path; import sys; Path(sys.argv[1]).touch()', str(host_marker)]
        with subprocess.Popen(command, cwd=self.root) as gate:
            try:
                deadline = time.monotonic() + 5
                while not (self.folder / 'ready').exists() and time.monotonic() < deadline and gate.poll() is None:
                    time.sleep(.01)
                self.assertTrue((self.folder / 'ready').exists())
                (self.root / '.git').write_text('invalid git boundary', encoding='utf-8')
                (self.folder / 'grant').touch()
                self.assertEqual(gate.wait(timeout=5), 124)
            finally:
                (self.folder / 'abort').touch()
        self.assertTrue(json.loads((self.folder / 'changed').read_text(encoding='utf-8')))
        self.assertFalse(host_marker.exists())

    def test_contract_host_disabled_before_and_after_reservation(self):
        initial = self.start()
        self.disable()
        self.db.execute("UPDATE runtimes SET capabilities='{}'")
        preview = self.ws.call('session.start',dict(self.base,adapter='agy'))
        self.assertEqual((preview['can_execute'],preview['error_code']),(False,'HOST_DISABLED'))
        self.error('HOST_DISABLED','session.start',dict(self.base,execute=True,prompt='test',request_id='denied'))
        with patch.object(runtime,'_dispatch_argv') as host:
            runtime._run_start(self.db,initial['start_id'],initial['wake_gen'])
            host.assert_not_called()
        status = self.ws.call('session.list',self.base)['starts'][0]
        self.assertEqual((status['state'],status['error_code']),('not_started','HOST_DISABLED'))
        self.assertTrue(status['finished_at'])
        self.assertEqual(self.db.execute('SELECT count(*) FROM runtime_starts').fetchone()[0],1)

    def test_contract_replace_workdir_and_explicit_rebind(self):
        sid = self.bind()
        self.root.rename(self.folder / 'old')
        self.root.mkdir()
        self.assertEqual(self.ws.call('session.open',self.base)['error_code'],'WORKDIR_CHANGED')
        self.error('WORKDIR_CHANGED','task.dispatch',dict(self.base,session_id=sid['session_id'],expected_version=self.task['revision']))
        result = self.ws.call('session.rebind',dict(self.base,session_id=sid['session_id'],native_id='native-1',
            workdir=str(self.root),expected_identity_rev=sid['identity_rev'],request_id='rebind',reason='verified moved checkout'))
        self.assertNotEqual(result['old_identity']['cwd']['id'],result['new_identity']['cwd']['id'])
        self.assertEqual(self.db.execute('SELECT count(*) FROM session_rebindings').fetchone()[0],1)
        subprocess.run(['git','init','-q',str(self.root)], check=True)
        self.assertEqual(self.ws.call('session.open',self.base)['error_code'],'WORKDIR_CHANGED')

    def test_contract_registered_profile_and_rule_only_ack(self):
        rule = self.profile / 'AGENTS.md'
        rule.write_bytes(b'one')
        sid = self.bind()['session_id']
        def outside_lock(original):
            def checked(*args,**kwargs):
                with closing(_connect(self.ws.path,timeout=.05)) as other:
                    other.execute('BEGIN IMMEDIATE')
                return original(*args,**kwargs)
            return checked
        with patch.dict(os.environ,CODEX_HOME=str(self.folder)), patch.object(task_engine,'rules',outside_lock(task_engine.rules)):
            dispatched = self.ws.call('task.dispatch',dict(self.base,session_id=sid,expected_version=self.task['revision']))
            assign = dict(self.base,session_id=sid,attempt_id=dispatched['attempt_id'])
            packet = self.ws.call('task.recover',assign)
            self.assertIn(str(rule),packet['rule_sources'])
            self.assertFalse(packet['rule_sources_changed'])
            rule.write_bytes(b'two')
            self.assertTrue(self.ws.call('task.recover',assign)['rule_sources_changed'])
            self.ws.call('task.policy',dict(self.base,acknowledge_rules=True,expected_version=dispatched['revision']))
            self.assertFalse(self.ws.call('task.recover',assign)['rule_sources_changed'])

    def test_contract_launch_cancel_releases_task_and_rejects_late_worker(self):
        sid = self.bind()['session_id']
        with patch.object(runtime,'_background'):
            dispatched = self.ws.call('task.dispatch',dict(self.base,session_id=sid,launch=True,
                expected_version=self.task['revision'],request_id='dispatch'))
        key = dispatched['attempt_id']
        launch = dispatched['launch']
        cancelled = self.ws.call('session.ticket-cancel',dict(project_id=self.project,kind='launch',ticket_id=key,
            session_id=sid,request_id='cancel',expected_revision=launch['revision'],reason='not sent'))
        with patch.object(runtime,'_dispatch_argv') as host:
            runtime._run_attempt(self.db,key,launch['wake_gen'])
            host.assert_not_called()
        self.assertEqual(cancelled['state'],'not_started')
        task = self.ws.call('task.get',self.base)
        self.assertIsNone(task['active_attempt_id'])
        self.assertEqual(task['phase'],'changes_requested')
        self.assertEqual(self.db.execute("SELECT source FROM events WHERE type='task.reconcile'").fetchone()[0],'user')
        self.assertEqual(self.db.execute("SELECT count(*) FROM events WHERE type='attempt.started'").fetchone()[0],0)
        old_worker = subprocess.run([sys.executable,runtime.__file__,'dispatch',str(self.ws.path),key],capture_output=True)
        self.assertNotEqual(old_worker.returncode,0)

    def test_contract_legacy_opening_is_scoped_and_materialized_on_decision(self):
        sid = self.bind()['session_id']
        self.db.execute("INSERT INTO runtime_openings VALUES(?,'old-open','reserved','now')",(sid,))
        selector = dict(project_id=self.project,kind='open',ticket_id='old-open',session_id=sid)
        status = self.ws.call('session.ticket-status',selector)
        self.assertTrue(status['legacy'])
        other = self.folder / 'other'
        other.mkdir()
        pid = self.ws.call('project.register',dict(path=str(other)))['project_id']
        self.error('NOT_FOUND','session.ticket-status',dict(selector,project_id=pid))
        self.assertEqual(self.db.execute('SELECT count(*) FROM runtime_open_ops').fetchone()[0],0)
        self.ws.call('session.ticket-cancel',dict(selector,expected_revision=0,request_id='cancel-old',reason='revoke'))
        result = runtime.open_tickets.view(self.db, 'old-open')
        self.assertEqual((result['open_id'], result['action'], result['executed'], result['exit_code'], result['reason']),
                         ('old-open', 'resume', False, None, 'revoke'))
        self.assertEqual(self.db.execute('SELECT count(*) FROM runtime_openings').fetchone()[0],0)

    def test_cancel_requested_window_preserves_result_on_replay(self):
        sid = self.bind()['session_id']
        params = dict(self.base, session_id=sid, terminal='desktop', execute=True, request_id='open-window')
        with patch.object(runtime, '_desktop_launcher', return_value=['fixture']), patch.object(runtime, '_background') as wake:
            opened = self.ws.call('session.open', params)
            self.ws.call('session.ticket-cancel', dict(self.base, session_id=sid, kind='open',
                ticket_id=opened['open_id'], expected_revision=opened['revision'], reason='cancel resume',
                request_id='cancel-window'))
            result = self.ws.call('session.open', params)
            wake.assert_called_once()
        self.assertEqual((result['action'], result['executed'], result['exit_code'], result['reason']),
                         ('open_requested', False, None, 'cancel resume'))

    def test_start_settlement_preserves_independent_active_attempt(self):
        sid = self.bind()['session_id']
        self.ws.call('task.dispatch', dict(self.base, session_id=sid, expected_version=self.task['revision']))
        self.db.execute("""INSERT INTO runtime_starts(start_id,project_id,task_id,role_id,installation_id,
            request_id,workdir,state,session_id,created_at) VALUES('old',?,?,?,?,'old',?,'bound',?,'now')""",
            (self.project, self.task['task_id'], self.role, self.install, str(self.root), sid))
        self.db.execute("UPDATE sessions SET state='running' WHERE session_id=?", (sid,))
        self.ws.call('session.ticket-reconcile', dict(self.base, kind='start', session_id=sid, ticket_id='old',
            expected_revision=0, request_id='settle-old', disposition='stopped', reason='verified first turn',
            evidence=dict(native_target='native-1', method='history', worker_disposition='exited', observation='stopped')))
        self.assertEqual(self.db.execute('SELECT state FROM sessions WHERE session_id=?', (sid,)).fetchone()[0], 'running')

    def test_contract_prepared_open_denied_after_reservation(self):
        sid = self.bind()['session_id']
        original = runtime.open_tickets.execute
        def disable_before_claim(db,key):
            self.disable()
            return original(db,key)
        with patch.object(runtime,'_background') as worker, patch.object(runtime,'_desktop_launcher',return_value=['fixture']), \
                patch.object(runtime.open_tickets,'execute',side_effect=disable_before_claim):
            self.error('HOST_DISABLED','session.open',dict(self.base,session_id=sid,terminal='desktop',execute=True))
            worker.assert_not_called()
        row = self.db.execute('SELECT state,error_code,finished_at FROM runtime_open_ops').fetchone()
        self.assertEqual(tuple(row[:2]),('not_started','HOST_DISABLED'))
        self.assertTrue(row[2])

    def test_contract_old_profile_requires_explicit_fill_and_legacy_snapshot_comparison(self):
        self.db.execute('UPDATE runtimes SET profile_dir=NULL')
        registration = dict(adapter='codex',path=sys.executable)
        self.error('ROUTE_CONFLICT','runtime.register',registration)
        self.assertIsNone(self.db.execute('SELECT profile_dir FROM runtimes').fetchone()[0])
        registered = self.ws.call('runtime.register',dict(registration,profile_dir=str(self.profile)))
        self.assertEqual(registered['installation_id'],self.install)
        self.error('VERSION_CONFLICT','runtime.register',dict(registration,profile_dir=str(self.root)))
        sid = self.bind()['session_id']
        dispatched = self.ws.call('task.dispatch',dict(self.base,session_id=sid,expected_version=self.task['revision']))
        assignment = dict(self.base,session_id=sid,attempt_id=dispatched['attempt_id'])
        packet = self.ws.call('task.recover',assignment)
        self.db.execute('UPDATE task_rule_sources SET snapshot=?',(json.dumps(packet['rule_sources']),))
        self.assertFalse(task_engine.rules_changed(self.db,assignment))
        (self.profile / 'AGENTS.override.md').write_bytes(b'updated')
        self.assertTrue(task_engine.rules_changed(self.db,assignment))
        self.assertEqual(json.loads(self.db.execute('SELECT snapshot FROM task_rule_sources').fetchone()[0]),packet['rule_sources'])
        self.error('VERSION_CONFLICT','task.policy',dict(self.base,acknowledge_rules=True,expected_rules_digest=packet['rules_digest'],
                                                         expected_version=dispatched['revision']))

    def test_contract_authorized_before_grant_and_real_launcher_cwd(self):
        from crew import runtime_auth
        ticket = self.start()
        key, gen = ticket['start_id'],ticket['wake_gen']
        worker = proc.capture(os.getpid())
        self.db.execute("UPDATE runtime_starts SET state='awaiting_receipt',consumed_at='now',prompt=NULL,process_evidence=?",
                        (json.dumps(dict(v=1,worker=worker)),))
        touch = Path.touch
        def check_grant(path,*args,**kwargs):
            if path.name == 'grant':
                status = self.ws.call('session.ticket-status',dict(project_id=self.project,kind='start',ticket_id=key))
                self.assertTrue(status['authorized_at'])
                self.error('WORKSPACE_RUNTIME_BUSY','workspace.rollback',dict(project_id=self.project))
            return touch(path,*args,**kwargs)
        script = "import os,sys;sys.stdout.buffer.write(os.getcwd().encode('utf-8'));sys.exit(17)"
        with patch.object(Path,'touch',check_grant):
            with runtime_auth.gated_process(self.db,'start',key,gen,worker,self.root,[sys.executable,'-c',script],
                                            stdout=subprocess.PIPE) as child:
                output = child.stdout.read().decode().strip()
        self.assertEqual((Path(output),child.returncode),(self.root,17))
        evidence = json.loads(self.db.execute('SELECT process_evidence FROM runtime_starts').fetchone()[0])
        self.assertTrue(evidence['host']['birth'])
        if os.name == 'nt':
            self.assertNotEqual(evidence['launcher']['pid'],evidence['host']['pid'])

    def test_contract_inactive_unknown_blocker_and_idempotent_settlement(self):
        self.ws.call('workspace.activate',dict(project_id=self.project))
        self.ws.call('workspace.rollback',dict(project_id=self.project))
        self.db.execute("""INSERT INTO runtime_starts(start_id,project_id,task_id,role_id,installation_id,
            request_id,workdir,state,created_at) VALUES('old',?,?,?,?,'old',?,'unknown','now')""",
            (self.project,self.task['task_id'],self.role,self.install,str(self.root)))
        selector = dict(project_id=self.project,kind='start',ticket_id='old')
        busy = self.error('WORKSPACE_RUNTIME_BUSY','workspace.activate',dict(project_id=self.project))
        self.assertEqual(busy.details['tickets'][0]['ticket_id'],'old')
        self.error('WORKSPACE_INACTIVE','session.ticket-wake',dict(selector,request_id='wake',expected_revision=0))
        self.assertEqual(self.ws.call('session.ticket-list',dict(project_id=self.project))['tickets'][0]['state'],'unknown')
        result = self.ws.call('session.ticket-reconcile',dict(selector,request_id='settle',expected_revision=0,
            disposition='stopped',reason='checked host',evidence=dict(native_target='old first turn',method='host history',
                                                                       worker_disposition='isolated',observation='stopped')))
        self.assertTrue(result['finished_at'])
        self.assertEqual(self.ws.call('workspace.activate',dict(project_id=self.project))['mode'],'workspace')

    def test_contract_linked_worktree_and_branch_changes(self):
        self.root = self.folder / 'new git repository'
        subprocess.run(['git','init','-q',str(self.root)],check=True)
        def git(*args):
            subprocess.run(['git','-C',str(self.root),'-c','user.name=Fixture','-c','user.email=t@example.invalid',*args],
                           check=True,stdout=subprocess.DEVNULL)
        git('commit','--allow-empty','-qm','fixture')
        project = self.ws.call('project.register',dict(path=str(self.root)))['project_id']
        linked = self.folder / 'linked'
        git('worktree','add','-q','-b','second',str(linked))
        from crew import workdir_identity
        first = workdir_identity.collect(project,self.root,self.root)
        second = workdir_identity.collect(project,self.root,linked)
        self.assertEqual(first['common_dir'],second['common_dir'])
        self.assertNotEqual(first['git_dir'],second['git_dir'])
        aliases = [str(self.root / '.git' / '..' / Path(first[key]['path']).relative_to(self.root))
                   for key in ('toplevel', 'git_dir', 'common_dir')]
        with patch.object(subprocess, 'check_output', return_value='\n'.join(aliases)):
            self.assertEqual(workdir_identity.verify(self.db, project, self.root, json.dumps(first)), first)
        git('switch','-qc','another')
        self.assertEqual(workdir_identity.verify(self.db,project,self.root,json.dumps(first)),first)
        self.assertEqual(workdir_identity.verify(self.db,project,linked,json.dumps(second)),second)

    def test_contract_unreadable_rule_does_not_acknowledge(self):
        sid = self.bind()['session_id']
        dispatch = self.ws.call('task.dispatch',dict(self.base,session_id=sid,expected_version=self.task['revision']))
        before = self.db.execute('SELECT snapshot FROM task_rule_sources').fetchone()[0]
        (self.profile / 'AGENTS.override.md').write_text('changed', encoding='utf-8')
        with patch.object(task_engine,'_rule_digest',side_effect=PermissionError):
            self.error('INVALID_EVIDENCE','task.policy',dict(self.base,acknowledge_rules=True,expected_version=dispatch['revision']))
        self.assertEqual(self.db.execute('SELECT snapshot FROM task_rule_sources').fetchone()[0],before)
        self.assertEqual(self.db.execute("SELECT count(*) FROM events WHERE type='policy.updated'").fetchone()[0],0)

    @unittest.skipUnless(os.name=='nt','requires native Windows directory junctions')
    def test_contract_native_windows_junction_rebind(self):
        sid = self.bind()
        junction = self.folder / 'junction'
        result = subprocess.run(['cmd.exe','/d','/c','mklink','/j',str(junction),str(self.root)],capture_output=True)
        if result.returncode:
            self.skipTest('Test volume does not permit creating a directory junction')
        self.error('WORKDIR_CHANGED','session.rebind',dict(self.base,session_id=sid['session_id'],native_id='native-1',
            workdir=str(junction),expected_identity_rev=sid['identity_rev'],reason='verify',request_id='junction'))



class ProcessContract(unittest.TestCase):
    def test_contract_native_birth_reuse_permission_and_exit(self):
        with subprocess.Popen([sys.executable,'-c','import sys;sys.stdin.buffer.read()'],stdin=subprocess.PIPE) as child:
            original = proc.capture(child.pid)
            self.assertEqual(proc.compare(original),proc.MATCH)
            self.assertEqual(proc.compare(dict(original,birth='old')),proc.GONE)
            with patch.object(proc,'_birth',side_effect=PermissionError):
                self.assertEqual(proc.compare(original),proc.UNKNOWN)
            self.assertEqual(proc.compare(dict(pid=child.pid)),proc.UNKNOWN)
            child.stdin.close()
            child.wait()
            self.assertEqual(proc.compare(original),proc.GONE)

    def test_windows_gate_identity_with_a_redirector(self):
        from crew import runtime_auth
        redirector = r'C:\project\.venv\Scripts\python.exe'
        interpreter = r'F:\Python313\python.exe'
        host = [redirector, 'host.py', 'resume', 'session']
        with patch.object(runtime_auth, 'os', SimpleNamespace(name='nt')), \
                patch.object(runtime_auth, 'sys', SimpleNamespace(executable=redirector)), \
                patch.object(proc, 'windows_interpreter_image', return_value=interpreter):
            command = runtime_auth._gate_command('channel', host)
        self.assertEqual(command[0], interpreter)
        self.assertEqual(Path(command[1]).name, 'launch_gate.py')
        self.assertEqual(command[2:], ['channel', *host])
        process = SimpleNamespace(pid=72)
        record = dict(pid=72, platform='win32', birth='320')
        with patch.object(proc, 'windows_child_identity', return_value=record) as retained:
            self.assertEqual(runtime_auth._windows_gate_identity(process, dict(pid=72)), record)
            retained.assert_called_once_with(process)
            with self.assertRaises(WorkspaceError) as mismatch:
                runtime_auth._windows_gate_identity(process, dict(pid=71))
            self.assertEqual(mismatch.exception.code, 'CAPABILITY_UNAVAILABLE')
            retained.return_value = dict(pid=72, reason='access denied')
            with self.assertRaises(WorkspaceError):
                runtime_auth._windows_gate_identity(process, dict(pid=72))

    @unittest.skipUnless(sys.platform.startswith('linux'),'requires native Linux procfs and boot_id')
    def test_contract_native_linux_proc(self):
        record = proc.capture(os.getpid())
        self.assertEqual(record['domain'],Path('/proc/sys/kernel/random/boot_id').read_text(encoding='utf-8').strip())
        self.assertTrue(record['birth'].isdigit())

    @unittest.skipUnless(os.name=='nt','requires native Windows signalled process HANDLE')
    def test_contract_native_windows_retained_handle(self):
        child = subprocess.Popen([sys.executable,'-c','import sys;sys.stdin.buffer.read()'],stdin=subprocess.PIPE)
        record = proc.capture(child.pid)
        child.communicate()
        self.assertIsNotNone(child._handle)
        self.assertEqual(proc.compare(record),proc.GONE)

    def test_contract_unverified_residual_group_never_proves_owned_process(self):
        leader = proc.capture(os.getpid())
        if os.name == 'nt':
            self.assertEqual(proc.compare(leader), proc.MATCH)
            self.assertEqual(proc.group_state(leader), proc.UNKNOWN)
            return
        with patch.object(proc,'compare',return_value=proc.GONE), patch.object(os,'killpg') as signal_group:
            self.assertEqual(proc.group_state(leader),proc.UNKNOWN)
            signal_group.assert_called_once_with(os.getpid(),0)
        with patch.object(proc,'compare',return_value=proc.UNKNOWN), patch.object(os,'killpg',side_effect=PermissionError):
            self.assertEqual(proc.group_state(leader),proc.UNKNOWN)

    @unittest.skipUnless(sys.platform.startswith('linux'),'requires native Linux zombie and /proc/stat')
    def test_contract_native_linux_zombie_and_unusual_comm(self):
        import time
        code = """import ctypes,sys
ctypes.CDLL(None).prctl(15,b'left ) ( right',0,0,0)
print('ready',flush=True)
sys.stdin.read()
"""
        with subprocess.Popen([sys.executable,'-c',code],stdin=subprocess.PIPE,stdout=subprocess.PIPE) as child:
            self.assertEqual(child.stdout.readline(),b'ready\n')
            saved = proc.capture(child.pid)
            self.assertEqual(proc.compare(saved),proc.MATCH)
            child.stdin.close()
            deadline = time.monotonic()+3
            while proc.compare(saved) != proc.GONE and time.monotonic()<deadline:
                time.sleep(.01)
            self.assertEqual(proc.compare(saved),proc.GONE)
            self.assertTrue(Path(f'/proc/{child.pid}/stat').exists())

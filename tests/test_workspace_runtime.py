"""Runtime operations use disposable SQLite files and a deterministic fake CLI."""
from concurrent.futures import ThreadPoolExecutor
from contextlib import closing
from io import BytesIO
import json
import os
from pathlib import Path
import signal
import sqlite3
import subprocess
import sys
import tempfile
import threading
import time
import unittest
from unittest.mock import Mock, patch

from _runtime_fixture import write_host

from crew import catalog, runtime, process_evidence
from crew.workspace import Workspace
from crew.workspace_base import WorkspaceError


class NativeReceiptTests(unittest.TestCase):
    def test_agy_stream_reads_only_authoritative_conversation_ids(self):
        events = [
            [{'event': 'init', 'conversation_id': 'inside-array'}],
            {'event': 'init', 'conversation_id': ['bad-id']},
            {'event': 'init', 'init': {'conversation_id': 'nested-init'}},
            {'event': 'init', 'conversation_id': 'agy-start', 'init': {'model': 'test', 'cwd': '/workspace'}},
            {'event': 'step_update', 'type': 'init', 'conversation_id': 'step-id',
             'step_update': {'content': '{"event":"init","conversation_id":"model-id"}',
                             'tool_output': {'result': {'conversation_id': 'tool-id'}}}},
            {'event': 'result', 'conversation_id': 'outer-result', 'result': []},
            {'event': 'result', 'result': {'conversation_id': {'id': 'bad-id'}}},
            {'event': 'result', 'result': {'conversation_id': '', 'session_id': 'wrong-key'}},
            {'event': 'result', 'result': {'conversation_id': 'agy-end', 'status': 'ok', 'response': 'done'}},
        ]
        stream = BytesIO('\n'.join(map(json.dumps, events)).encode('utf-8'))
        self.assertEqual(list(runtime._native_ids(stream, 'agy')), ['agy-start', 'agy-end'])

    def test_legacy_native_receipt_types_remain_supported(self):
        cases = [
            ('agy', {'type': 'init', 'conversation_id': 'conversation', 'session_id': 'session'}, 'conversation'),
            ('agy', {'type': 'system', 'subtype': 'init', 'session_id': 'session'}, 'session'),
            ('agy', {'type': 'system', 'subtype': 'other', 'session_id': 'session'}, None),
            ('agy', {'type': 'result', 'session_id': 'session'}, 'session'),
            ('codex', {'type': 'thread.started', 'thread_id': 'thread'}, 'thread'),
            ('claude', {'type': 'system', 'subtype': 'init', 'session_id': 'session'}, 'session'),
            ('claude', {'type': 'result', 'session_id': 'session'}, 'session'),
            ('codex', {'event': 'init', 'conversation_id': 'conversation'}, None),
            ('claude', {'event': 'result', 'result': {'conversation_id': 'conversation'}}, None),
        ]
        for adapter, event, expected in cases:
            with self.subTest(adapter=adapter, event=event):
                self.assertEqual(runtime._native_id(adapter, event), expected)


class RuntimeTests(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.addCleanup(self.tmp.cleanup)
        self.root = Path(self.tmp.name).resolve()
        ws = Workspace(self.root / 'workspace.db')
        self.db = sqlite3.connect(ws.path, isolation_level=None)
        self.db.row_factory = sqlite3.Row
        self.addCleanup(self.db.close)
        self.project = catalog.handle(self.db, 'project.register', {'path': str(self.root)})['project_id']
        self.role = catalog.handle(self.db, 'role.create', {'project_id': self.project, 'group': 'execution', 'role_type': 'tester'})['role_id']
        catalog.handle(self.db, 'route.init', {'project_id': self.project})
        task = ws.call('task.create', {'project_id': self.project, 'title': 'test'})
        self.task_id = task['task_id']
        self.help_text = 'Usage: resume SESSION_ID --json --print --output-format --conversation --resume --model --config'
        self.binary = write_host(self.root / 'mock host', help_text=self.help_text)
        self.install = runtime.handle(self.db, 'runtime.register', {'adapter': 'codex', 'path': str(self.binary), 'probe': True})
        self.base = {'project_id': self.project, 'role_id': self.role, 'task_id': self.task_id}

    def bind(self, native='exact-1', **kwargs):
        return runtime.handle(self.db, 'session.bind', dict(self.base, installation_id=self.install['installation_id'],
                                                             native_id=native, **kwargs))

    def attempt(self, session, attempt='one'):
        self.db.execute("UPDATE tasks SET phase='dispatch_pending', active_attempt_id=? WHERE task_id=?",
                        (attempt, self.task_id))
        self.db.execute("""INSERT INTO attempts(attempt_id,task_id,role_id,session_id,status,stage,role_name,
                        route_json,prompt_json,scope_json,policy_revision,created_at,updated_at)
                        VALUES(?,?,?,?, 'dispatch_pending','implementation','test','{}','{}','{}',1,'now','now')""",
                        (attempt, self.task_id, self.role, session))

    def test_probe_is_syntax_evidence_and_a_replaced_executable_requires_reprobe(self):
        self.assertEqual(self.install['capabilities']['resume'], 'declared')
        self.assertEqual(self.install['capabilities']['compact'], 'unknown')
        self.assertEqual(self.install['version'], '1.2.3')
        self.binary.write_text(self.binary.read_text(encoding='utf-8') + '\n# changed', encoding='utf-8')
        row = runtime.handle(self.db, 'runtime.list', {})['items'][0]
        self.assertFalse(row['fresh'])
        self.assertEqual(row['capabilities']['resume'], 'unknown')

    def test_probe_result_is_discarded_after_binary_or_profile_changes(self):
        params = {'installation_id':self.install['installation_id']}
        for change in ('profile','binary'):
            with self.subTest(change=change):
                prepared = runtime.prepare_probes(self.db, 'runtime.probe', params)
                if change == 'profile':
                    self.db.execute("UPDATE runtimes SET profile='other-profile'")
                else:
                    self.binary.write_text(self.binary.read_text(encoding='utf-8') + '\n# replaced', encoding='utf-8')
                self.db.execute('BEGIN IMMEDIATE')
                try:
                    with self.assertRaises(WorkspaceError) as exc:
                        runtime.apply_probes(self.db, 'runtime.probe', params, prepared)
                    self.assertEqual(exc.exception.code,'VERSION_CONFLICT')
                finally:
                    self.db.rollback()

    def test_late_concurrent_probe_does_not_overwrite_published_evidence(self):
        params = {'installation_id':self.install['installation_id']}
        for version in ('fixture 1.2.3', ''):
            with self.subTest(version=version), patch.object(runtime, '_help', return_value=version):
                first = runtime.prepare_probes(self.db, 'runtime.probe', params)
                second = runtime.prepare_probes(self.db, 'runtime.probe', params)
                saved = runtime.apply_probes(self.db, 'runtime.probe', params, second)
                late = runtime.apply_probes(self.db, 'runtime.probe', params, first)
                self.assertEqual(late['probed_at'], saved['probed_at'])
                self.assertEqual(late['capabilities'], saved['capabilities'])

    def test_windows_python_host_uses_interpreter_for_probe_and_launch(self):
        with patch.object(runtime, 'sys', Mock(wraps=sys, platform='win32', executable=sys.executable)):
            for path, prefix in [('host.PY', [sys.executable, 'host.PY']), ('host.exe', ['host.exe'])]:
                with self.subTest(path=path):
                    host = dict(self.install, path=path)
                    with patch.object(runtime.subprocess, 'run') as probe:
                        runtime._help(host, ['--version'])
                        self.assertEqual(probe.call_args.args[0], [*prefix, '--version'])
                    self.assertEqual(runtime._resume_argv(host, 'native'), [*prefix, 'resume', 'native'])
                    argv, packet = runtime._dispatch_argv(host, 'native', None, None, 'hello')
                    self.assertEqual((argv, packet), ([*prefix, 'exec', 'resume', '--json', 'native', '-'], 'hello'))

    def test_custom_profile_and_manual_adapter_remain_distinct(self):
        other = runtime.handle(self.db, 'runtime.register', {'adapter': 'codex', 'path': str(self.binary),
                               'profile': 'isolated', 'profile_dir': str(self.root)})
        self.assertNotEqual(self.install['installation_id'], other['installation_id'])
        manual = runtime.handle(self.db, 'runtime.register', {'adapter': 'local-bot', 'path': str(self.binary), 'probe': True})
        self.assertEqual(manual['capabilities']['dispatch'], 'unknown')
        self.assertEqual(len(runtime.handle(self.db, 'runtime.list', {})['items']), 3)

    def test_resolution_has_no_side_effect_and_preserves_exact_session(self):
        session = self.bind(state='idle')
        with patch('crew.runtime.subprocess.Popen') as popen:
            opened = runtime.handle(self.db, 'session.open', self.base)
            self.assertEqual(opened['argv'], ([sys.executable] if os.name == 'nt' else []) + [str(self.binary), 'resume', 'exact-1'])
            self.assertFalse(opened['executed'])
            popen.assert_not_called()
        again = self.bind()
        self.assertEqual(again['binding_id'], session['binding_id'])
        self.assertEqual(len(runtime.handle(self.db, 'binding.list', self.base)['items']), 1)
        self.assertEqual(len(runtime.handle(self.db, 'session.list', self.base)['items']), 1)

    def test_unknown_busy_or_ambiguous_never_starts_another_writer(self):
        one = self.bind()
        self.assertEqual(runtime.handle(self.db, 'session.open', self.base)['action'], 'locate')
        self.bind(state='idle')
        two = self.bind('exact-2', state='idle')
        with self.assertRaises(WorkspaceError) as exc:
            runtime.handle(self.db, 'session.open', self.base)
        self.assertEqual(exc.exception.code, 'AMBIGUOUS_TARGET')
        self.attempt(one['session_id'])
        self.assertEqual(runtime.handle(self.db, 'session.open', dict(self.base, attempt_id='one'))['action'], 'locate')
        open_two = runtime.handle(self.db, 'session.open', dict(self.base, session_id=two['session_id']))
        self.assertEqual(open_two['argv'][-1], 'exact-2')

    def test_session_in_another_project_or_option_as_id_rejected(self):
        outside = self.root.parent / 'unrelated'
        with self.assertRaises(WorkspaceError):
            self.bind('--last', state='idle')
        with self.assertRaises(WorkspaceError):
            self.bind(workdir=str(outside))

    def test_two_callers_dispatch_once_and_only_for_bound_route(self):
        session = self.bind(state='idle')
        self.attempt(session['session_id'])
        self.db.execute('UPDATE attempts SET route_json=?', (json.dumps({'adapter':'codex','model':'test-model'}),))
        runtime.reserve_attempt(self.db, 'one', packet={'goal': 'test'})
        saved = self.db.execute('SELECT model, packet FROM runtime_launches').fetchone()
        self.assertEqual(saved['model'], 'test-model')
        self.assertEqual(json.loads(saved['packet'])['goal'], 'test')
        with patch('crew.runtime._task_observation'), patch('crew.runtime.subprocess.Popen', side_effect=OSError) as popen:
            runtime._run_attempt(self.db, 'one', 1)
            runtime._run_attempt(self.db, 'one', 1)
        popen.assert_called_once()
        self.assertEqual(runtime.launch_status(self.db, 'one')['state'], 'not_started')

    def test_stop_evidence_requires_matching_native_receipt(self):
        write_host(self.binary, help_text=self.help_text, body="""
            if json.loads(sys.stdin.buffer.read())['goal'] != '核对输入':
                raise SystemExit(31)
            print(json.dumps({'type': 'thread.started', 'thread_id': 'exact-1'}))
        """)
        runtime.handle(self.db, 'runtime.probe', {'installation_id': self.install['installation_id']})
        one = self.bind(state='idle')
        self.attempt(one['session_id'])
        runtime.reserve_attempt(self.db, 'one', packet={'goal': '核对输入'})
        with patch('crew.runtime._task_observation') as observe:
            runtime._run_attempt(self.db, 'one', 1)
            self.assertEqual([c.args[-1] for c in observe.call_args_list], ['started','stopped'])
            runtime._run_attempt(self.db, 'one', 1)
            self.assertEqual(observe.call_count, 2)
        self.assertEqual(runtime._launch_view(self.db, 'one')['state'], 'stopped')
        self.assertIsNone(self.db.execute('SELECT packet FROM runtime_launches').fetchone()[0])

    def test_missing_separate_effort_switch_stops_before_native_process_creation(self):
        item = runtime.handle(self.db, 'runtime.register', {'adapter': 'agy', 'path': str(self.binary), 'probe': True})
        self.assertEqual(item['capabilities']['effort'], 'unsupported')
        with self.assertRaisesRegex(WorkspaceError, 'separate effort option'):
            runtime._dispatch_argv(item, 'ID', 'fixture-high', 'high', 'test')
        argv, _ = runtime._dispatch_argv(item, 'ID', 'fixture-high', None, 'test')
        self.assertIn('fixture-high', argv)
        self.assertNotIn('--effort', argv)

    def test_agy_conflicting_init_and_result_leave_attempt_unknown(self):
        write_host(self.binary, help_text=self.help_text, body=
                   "print(json.dumps({'event':'init','conversation_id':'exact-1','init':{'model':'test','cwd':'/workspace'}}))\n"
                   "print(json.dumps({'event':'result','result':{'conversation_id':'other-id','status':'ok','response':'done'}}))\n")
        self.install = runtime.handle(self.db, 'runtime.register', {'adapter': 'agy', 'path': str(self.binary), 'probe': True})
        session = self.bind(state='idle')
        self.attempt(session['session_id'])
        runtime.reserve_attempt(self.db, 'one', packet='work')
        with patch('crew.runtime._task_observation') as observe:
            runtime._run_attempt(self.db, 'one', 1)
            self.assertEqual([c.args[-1] for c in observe.call_args_list], ['started', 'unknown'])
        self.assertEqual(runtime._launch_view(self.db, 'one')['state'], 'unknown')

    def test_new_session_id_from_receipt_is_linked_to_requested_role_and_task(self):
        write_host(self.binary, help_text=self.help_text, body=
                   "print(json.dumps({'type': 'thread.started', 'thread_id': 'brand-new'}))\n")
        runtime.handle(self.db, 'runtime.probe', {'installation_id':self.install['installation_id']})
        creation = dict(self.base, installation_id=self.install['installation_id'], prompt='User supplied first turn',
                        request_id='one-start')
        preview = runtime.handle(self.db, 'session.start', creation)
        self.assertFalse(preview['executed'])
        self.assertEqual(preview['initial']['policy_revision'], 1)
        self.assertIn('role_prompt', preview['initial'])
        ticket = runtime.handle(self.db, 'session.start', dict(creation, execute=True))['start_id']
        with patch('crew.runtime.subprocess.Popen') as worker:
            runtime.start_session(self.db, ticket)
            runtime.start_session(self.db, ticket)
            self.assertEqual(worker.call_count, 1)
        runtime._run_start(self.db, ticket, 1)
        runtime._run_start(self.db, ticket, 1)
        self.assertEqual(runtime._start_view(self.db,ticket)['state'], 'bound')
        target = runtime.handle(self.db, 'session.open', self.base)
        self.assertEqual(target['native_id'], 'brand-new')
        self.assertEqual(target['action'], 'resume')

    def test_focus_uses_c_locale_when_recording_and_checking_process_birth(self):
        sid = self.bind(state='idle')['session_id']
        self.db.execute("INSERT INTO runtime_openings VALUES(?,?,'opened','time')", (sid, 'open-ticket'))
        tty = '/dev/ttys123'
        english = 'Tue Dec  1 18:20:10 2026'
        chinese = '二 12月/ 1 18:20:10 2026'

        def simulate_ps(argv, *, env, **options):
            self.assertEqual(argv, ['/bin/ps', '-p', '100', '-o', 'tty=', '-o', 'lstart='])
            date = chinese if env.get('LC_ALL') == 'zh_TW.UTF-8' else english
            return subprocess.CompletedProcess(argv, 0, f'ttys123  {date}\n')

        with patch.object(runtime, 'sys', Mock(wraps=sys, platform='darwin', executable=sys.executable)), patch.object(runtime.os, 'ttyname', return_value=tty, create=True), \
                patch.object(runtime.subprocess, 'run', side_effect=simulate_ps) as ps:
            with patch.dict(os.environ, {'TERM_PROGRAM': 'Apple_Terminal', 'LC_ALL': 'zh_TW.UTF-8'}):
                runtime._remember_terminal(self.db, sid, 100)
            self.assertEqual(self.db.execute('SELECT process_start FROM runtime_terminals').fetchone()[0], english)
            with patch.dict(os.environ, {'LC_ALL': 'C.UTF-8'}):
                result = runtime.handle(self.db, 'session.open', self.base)
            self.assertEqual(result['action'], 'focus')
            self.assertFalse(result['executed'])
        self.assertEqual([call.kwargs['env']['LC_ALL'] for call in ps.call_args_list], ['C', 'C'])

    def test_focus_requires_matching_live_tty_and_birth_and_rejects_localized_legacy_record(self):
        session = self.bind(state='idle')
        sid = session['session_id']
        self.db.execute("INSERT INTO runtime_openings VALUES(?,?,'opened','time')", (sid, 'open-ticket'))
        english = 'Tue Dec  1 18:20:10 2026'
        cases = [
            (english, f'ttys456 {english}', 0),
            (english, 'ttys123 Tue Dec  1 18:20:11 2026', 0),
            (english, f'ttys123 {english}', 1),
            ('二 12月/ 1 18:20:10 2026', f'ttys123 {english}', 0),
        ]
        for stored, output, status in cases:
            with self.subTest(stored=stored, output=output, status=status):
                self.db.execute("INSERT OR REPLACE INTO runtime_terminals VALUES(?, '/dev/ttys123', 100, ?)", (sid, stored))
                with patch.object(runtime, 'sys', Mock(wraps=sys, platform='darwin', executable=sys.executable)), \
                        patch.object(runtime.subprocess, 'run', return_value=subprocess.CompletedProcess([], status, output)) as run:
                    result = runtime.open_session(self.db, self.base, terminal='desktop')
                self.assertEqual(result['action'], 'locate')
                self.assertFalse(result['executed'])
                self.assertEqual(result['argv'], [])
                run.assert_called_once()
                self.assertEqual(self.db.execute('SELECT state FROM runtime_openings').fetchone()[0], 'opened')

    def test_focus_requires_explicit_terminal_acknowledgement(self):
        # This test simulates a probed Apple Terminal on every platform.
        self.db.execute("UPDATE runtimes SET capabilities=json_set(capabilities,'$.focus','declared') "
                        "WHERE installation_id=?", (self.install['installation_id'],))
        sid = self.bind(state='idle')['session_id']
        self.db.execute("INSERT INTO runtime_openings VALUES(?,?,'opened','time')", (sid, 'open-ticket'))
        self.db.execute("INSERT INTO runtime_terminals VALUES(?, '/dev/ttys123', 100, 'C birth time')", (sid,))
        cases = [(0, 'focused\n', 'focus', True), (0, 'absent\n', 'locate', False), (1, 'focused\n', 'locate', False)]
        for status, output, action, executed in cases:
            with self.subTest(status=status, output=output), patch.object(runtime, 'sys', Mock(wraps=sys, platform='darwin', executable=sys.executable)), \
                    patch.object(runtime, '_process_start', return_value='C birth time') as birth, \
                    patch.object(runtime.subprocess, 'run', return_value=subprocess.CompletedProcess([], status, output)) as osa:
                result = runtime.open_session(self.db, self.base, terminal='desktop')
                self.assertEqual((result['action'], result['executed']), (action, executed))
                self.assertEqual(birth.call_count, 2)
                self.assertEqual(osa.call_args.args[0][0], '/usr/bin/osascript')
                self.assertEqual(osa.call_args.args[0][-1], '/dev/ttys123')

    def test_desktop_failure_releases_ticket_and_later_query_can_retry(self):
        sid = self.bind(state='idle')['session_id']
        launcher = ['/usr/bin/osascript', '-e', 'fixture']
        with patch.object(runtime, '_desktop_launcher', return_value=launcher), patch.object(runtime, '_background') as background:
            first = runtime.open_session(self.db, self.base, terminal='desktop')
            self.assertEqual((first['action'], first['executed'], first['argv']), ('open_requested', False, []))
            worker = background.call_args.args[0]
            ticket = self.db.execute('SELECT ticket FROM runtime_openings').fetchone()[0]
            self.assertEqual(worker[-4:], ['open', str(self.root / 'workspace.db'), ticket, '1'])

            pending = runtime.open_session(self.db, self.base, terminal='desktop')
            self.assertEqual((pending['action'], pending['argv']), ('locate', []))
            background.assert_called_once()

            observer = sqlite3.connect(worker[-3], isolation_level=None)
            self.addCleanup(observer.close)
            observer.row_factory = sqlite3.Row
            with patch.object(runtime.subprocess, 'call', return_value=1) as spawn:
                self.assertEqual(runtime._interactive(observer, worker[-2], int(worker[-1])), 1)
                spawn.assert_called_once_with(launcher)
            self.assertIsNone(self.db.execute('SELECT 1 FROM runtime_openings WHERE session_id=?', (sid,)).fetchone())
            retry = runtime.handle(self.db, 'session.open', self.base)
            self.assertEqual((retry['action'], retry['executed']), ('resume', False))
            self.assertEqual(retry['argv'], ([sys.executable] if os.name == 'nt' else []) + [str(self.binary), 'resume', 'exact-1'])
            self.assertEqual(runtime.open_session(self.db, self.base, terminal='desktop')['action'], 'open_requested')
            self.assertEqual(background.call_count, 2)
            with patch.object(runtime.subprocess, 'Popen') as native, self.assertRaises(WorkspaceError) as exc:
                runtime._interactive(self.db, ticket, 1)
            native.assert_not_called()
            self.assertEqual(exc.exception.code, 'VERSION_CONFLICT')
            self.assertNotEqual(self.db.execute('SELECT ticket FROM runtime_openings').fetchone()[0], ticket)

    def test_desktop_acknowledgement_and_signal_leave_reservation_pending(self):
        sid = self.bind(state='idle')['session_id']
        with patch.object(runtime, '_desktop_launcher',return_value=['fixture']), patch.object(runtime,'_background'):
            key = runtime.open_session(self.db,self.base,terminal='desktop')['open_id']
        for exit_status in (0, -15):
            with self.subTest(exit_status=exit_status), patch.object(runtime, '_desktop_launcher', return_value=['fixture']), \
                    patch.object(runtime.subprocess, 'call', return_value=exit_status):
                runtime._interactive(self.db, key, 1)
                pending = runtime.handle(self.db, 'session.open', self.base)
                self.assertEqual((pending['action'], pending['executed']), ('locate', False))
                self.assertEqual(self.db.execute('SELECT state FROM runtime_openings').fetchone()[0], 'reserved')

    def test_desktop_failure_does_not_remove_a_claimed_terminal(self):
        sid = self.bind(state='idle')['session_id']
        with patch.object(runtime, '_desktop_launcher',return_value=['fixture']), patch.object(runtime,'_background'):
            key = runtime.open_session(self.db,self.base,terminal='desktop')['open_id']

        def claim_before_launcher_fails(_):
            self.db.execute("UPDATE runtime_open_ops SET state='claimed',consumed_at='now' WHERE open_id=?", (key,))
            self.db.execute("UPDATE runtime_openings SET state='opened' WHERE ticket=?", (key,))
            self.db.execute("INSERT INTO runtime_terminals VALUES(?, '/dev/ttys123', 100, 'C birth time')", (sid,))
            return 1

        with patch.object(runtime, '_desktop_launcher', return_value=['fixture']), \
                patch.object(runtime.subprocess, 'call', side_effect=claim_before_launcher_fails):
            runtime._interactive(self.db, key, 1)
        self.assertEqual(self.db.execute('SELECT state FROM runtime_openings').fetchone()[0], 'opened')
        self.assertEqual(self.db.execute('SELECT pid FROM runtime_terminals').fetchone()[0], 100)

    def test_desktop_worker_spawn_error_releases_unclaimed_ticket(self):
        self.bind(state='idle')
        with patch.object(runtime, '_desktop_launcher', return_value=['fixture']), \
                patch.object(runtime, '_background', side_effect=OSError('spawn failed')):
            with self.assertRaisesRegex(WorkspaceError, 'retry or use an attached terminal'):
                runtime.open_session(self.db, self.base, terminal='desktop')
        self.assertEqual(runtime.handle(self.db, 'session.open', self.base)['action'], 'resume')

    def test_pause_after_committed_dispatch_prevents_native_start(self):
        session = self.bind(state='idle')
        self.attempt(session['session_id'])
        runtime.reserve_attempt(self.db, 'one', packet={'goal':'old work'})
        self.db.execute("UPDATE tasks SET phase='paused'")
        with patch('crew.runtime._task_observation'), patch('crew.runtime.subprocess.Popen') as native:
            runtime._run_attempt(self.db, 'one', 1)
            native.assert_not_called()
        self.assertEqual(runtime.launch_status(self.db, 'one')['state'], 'not_started')

    def test_missing_receipt_retains_unknown_attempt(self):
        session = self.bind(state='idle')
        self.attempt(session['session_id'])
        runtime.reserve_attempt(self.db, 'one', packet='work')
        with patch('crew.runtime._task_observation') as observe:
            runtime._run_attempt(self.db, 'one', 1)
            self.assertEqual([c.args[-1] for c in observe.call_args_list], ['unknown'])
        self.assertEqual(runtime._launch_view(self.db, 'one')['state'], 'unknown')


class NativeCliRoundTrip(unittest.TestCase):
    def wait_for(self, read, check):
        deadline = time.monotonic() + 8
        while True:
            result = read()
            if check(result):
                return result
            if time.monotonic() >= deadline:
                self.fail(f'Wait for native evidence timed out: {result}')
            time.sleep(.04)

    def live_dispatch(self, *, emit_receipt):
        from crew.workspace import Workspace

        temporary = tempfile.TemporaryDirectory()
        self.addCleanup(temporary.cleanup)
        root = Path(temporary.name).resolve()
        workspace = Workspace(root / 'workspace.db')
        scope = {'project_id': workspace.call('project.register', {'path':str(root)})['project_id']}
        binary = write_host(root / 'fixture-codex', body=f"""
            root = Path(__file__).parent
            with (root / 'starts').open('a', encoding='utf-8') as log:
                print(os.getpid(), file=log)
            if {emit_receipt!r}:
                print('{{"type":"thread.started","thread_id":"live-fixture"}}', flush=True)
            while not (root / 'release').exists():
                time.sleep(.02)
        """)
        self.addCleanup((root / 'release').touch)
        installed = workspace.call('runtime.register', {'adapter':'codex','path':str(binary),'probe':True})
        role = workspace.call('role.create', scope)['role_id']
        task = workspace.call('task.create', dict(scope, title='Live native fixture'))
        bind = dict(scope, task_id=task['task_id'], role_id=role, installation_id=installed['installation_id'],
                    native_id='live-fixture', state='idle')
        session = workspace.call('session.bind', bind)['session_id']
        dispatch = dict(scope, task_id=task['task_id'], role_id=role, session_id=session,
                        expected_version=task['revision'], request_id='live-dispatch', launch=True)
        return root, workspace, bind, dispatch

    def test_worker_killed_while_native_process_lives_and_receipts_arrive_late(self):
        root, workspace, _, dispatch = self.live_dispatch(emit_receipt=False)
        scheduled = []
        # Both callers can see the committed reservation before any worker claims it.
        with patch('crew.runtime._background', side_effect=scheduled.append):
            def dispatch_once(_):
                return workspace.call('task.dispatch', dispatch)['attempt_id']

            with ThreadPoolExecutor(max_workers=2) as pool:
                first, second = pool.map(dispatch_once, range(2))
        self.assertEqual(first, second)
        self.assertEqual(len(scheduled), 2)
        workers = []
        try:
            for argv in scheduled:
                workers.append(subprocess.Popen(argv, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL))
            starts = root / 'starts'
            self.wait_for(lambda: starts.read_text(encoding='utf-8').splitlines() if starts.exists() else [], bool)
            task = {'task_id': dispatch['task_id']}
            get = lambda: workspace.call('task.get', task)
            self.assertEqual(get()['active_attempt']['launch']['state'], 'awaiting_receipt')
            with closing(sqlite3.connect(root / 'workspace.db')) as db:
                group = json.loads(db.execute('SELECT packet FROM runtime_launches').fetchone()[0])
                read_evidence = lambda: json.loads(db.execute('SELECT process_evidence FROM runtime_launches').fetchone()[0])
                evidence = self.wait_for(read_evidence, lambda value: 'host' in value)
                leader = evidence['launcher']
            self.assertEqual(group['worker_pid'], evidence['worker']['pid'])
            if os.name == 'nt':
                self.assertEqual(process_evidence.compare(evidence['worker']), process_evidence.MATCH)
                process_evidence.stop_windows_host(evidence['worker'])
                self.assertCountEqual([proc.wait(4) for proc in workers], [0, 1])
                self.assertEqual(process_evidence.compare(evidence['worker']), process_evidence.GONE)
                self.assertEqual(process_evidence.compare(evidence['host']), process_evidence.MATCH)
                self.assertEqual(process_evidence.group_state(leader), process_evidence.UNKNOWN)
            else:
                worker = next(proc for proc in workers if proc.pid == group['worker_pid'])
                worker.kill()
                self.assertEqual(worker.wait(4), -signal.SIGKILL)
                self.assertEqual(process_evidence.group_state(leader), process_evidence.MATCH)
            lost = get()
            self.assertEqual((lost['phase'], lost['active_attempt']['launch']['state']), ('needs_reconcile', 'unknown'))
            self.assertEqual(get()['revision'], lost['revision'])
            with self.assertRaises(WorkspaceError) as busy:
                workspace.call('task.reconcile', dict(task, attempt_id=first, disposition='stopped',
                               reason='Verify live child before releasing', expected_version=lost['revision']))
            self.assertEqual(busy.exception.code, 'RECONCILE_REQUIRED')
            receipt = dict(task, attempt_id=first, session_id=dispatch['session_id'], source='fixture')
            late = workspace.call('task.observe', dict(receipt, type='attempt.started', source_event_key='late-start'))
            self.assertEqual((late['phase'], late['active_attempt']['launch']['state']), ('working', 'running'))
            self.assertEqual(get()['phase'], 'working')
            with patch('crew.runtime._background') as relaunch:
                replay = workspace.call('task.dispatch', dispatch)
                self.assertEqual((replay['attempt_id'], replay['launch']['state']), (first, 'running'))
                relaunch.assert_not_called()
            self.assertEqual(len(starts.read_text(encoding='utf-8').splitlines()), 1)
            (root / 'release').touch()
            if os.name == 'nt':
                self.wait_for(lambda: process_evidence.compare(evidence['host']), lambda state: state == process_evidence.GONE)
                self.wait_for(lambda: process_evidence.compare(leader), lambda state: state == process_evidence.GONE)
                with self.assertRaises(WorkspaceError) as uncertain:
                    workspace.call('task.observe', dict(receipt, type='attempt.stopped', source_event_key='end'))
                self.assertEqual(uncertain.exception.code, 'RECONCILE_REQUIRED')
                selector = dict(project_id=dispatch['project_id'], kind='launch', ticket_id=first,
                                session_id=dispatch['session_id'])
                ticket = workspace.call('session.ticket-status', selector)
                decision = workspace.call('session.ticket-reconcile', dict(
                    selector, expected_revision=ticket['revision'], request_id='settle-host',
                    disposition='stopped', reason='Verified worker, launcher and fixture exited',
                    evidence=dict(native_target='live-fixture', worker_disposition='exited',
                                  method='checked native process creation times', observation='stopped')))
                self.assertEqual(decision['state'], 'stopped')
                self.assertEqual(get()['phase'], 'changes_requested')
            else:
                self.wait_for(lambda: process_evidence.group_state(leader) == process_evidence.GONE, bool)
                stopped = workspace.call('task.observe', dict(receipt, type='attempt.stopped', source_event_key='end'))
                self.assertEqual((stopped['phase'], stopped['active_attempt']['run_state'],
                                  stopped['active_attempt']['launch']['state']), ('working', 'stopped', 'stopped'))
            ignored = workspace.call('task.observe', dict(receipt, type='attempt.started', source_event_key='later'))
            self.assertFalse(ignored['applied'])
            self.assertEqual(ignored['attempts'][0]['launch']['state'], 'stopped')
        finally:
            (root / 'release').touch()
            for process in workers:
                process.wait(5)

    def test_native_delivery_keeps_session_and_role_reserved_until_process_exit(self):
        root, workspace, bind, dispatch = self.live_dispatch(emit_receipt=True)
        assignment = {key: dispatch[key] for key in ('task_id', 'role_id', 'session_id')}
        task = {'task_id':dispatch['task_id']}
        launch = workspace.call('task.dispatch', dispatch)
        active = self.wait_for(lambda: workspace.call('task.get', task), lambda current: current['phase'] == 'working')
        actor = dict(assignment, attempt_id=launch['attempt_id'])
        delivered = workspace.call('task.deliver', dict(actor, expected_version=active['revision'],
                                   policy_revision=active['policy_revision'], summary='Delivered before exit',
                                   evidence=['Matched native start']))
        self.assertEqual((delivered['phase'], delivered['attempts'][0]['run_state']), ('completed', 'running'))
        self.assertEqual(workspace.call('session.open', assignment)['action'], 'locate')
        with self.assertRaises(WorkspaceError) as busy:
            workspace.call('task.observe', dict(actor, type='attempt.stopped'))
        self.assertEqual(busy.exception.code, 'RECONCILE_REQUIRED')
        new = workspace.call('task.create', {'project_id':bind['project_id'], 'title':'Second task'})
        target = dict(bind, task_id=new['task_id'])
        same_session = workspace.call('session.bind', target)['session_id']
        other_session = workspace.call('session.bind', dict(target, native_id='another-fixture'))['session_id']
        self.assertEqual(workspace.call('session.open', assignment)['action'], 'locate')
        next_dispatch = dict(task_id=new['task_id'], role_id=bind['role_id'], expected_version=new['revision'])
        for code, session in [('RECONCILE_REQUIRED', same_session), ('CAPACITY_EXCEEDED', other_session)]:
            with self.assertRaises(WorkspaceError) as blocked:
                workspace.call('task.dispatch', dict(next_dispatch, session_id=session, launch=True))
            self.assertEqual(blocked.exception.code, code)
        (root / 'release').touch()
        ended = self.wait_for(lambda: workspace.call('task.get', task),
                              lambda current: current['attempts'][0]['run_state'] == 'stopped')
        self.assertEqual(ended['phase'], 'completed')
        self.assertEqual(ended['revision'], delivered['revision'])
        self.assertEqual(ended['attempts'][0]['launch']['state'], 'stopped')
        self.assertEqual(workspace.call('task.dispatch', dict(next_dispatch, session_id=same_session))['phase'],
                         'dispatch_pending')

    def test_concurrent_slow_probes_allow_real_hook_to_commit_before_release(self):
        from crew.workspace import Workspace

        with tempfile.TemporaryDirectory() as folder:
            root = Path(folder).resolve()
            db_path = root / 'workspace.db'
            workspace = Workspace(db_path)
            project = workspace.call('project.register', {'path':folder})['project_id']
            executable = write_host(root / 'codex', help_text='SESSION_ID --json')
            registration = {'adapter':'codex','path':str(executable)}
            installed = workspace.call('runtime.register', registration)
            role = workspace.call('role.create', {'project_id':project,'group':'execution'})['role_id']
            task = workspace.call('task.create', {'project_id':project,'title':'Short-deadline hook'})['task_id']
            session = workspace.call('session.bind', {'project_id':project,'task_id':task,'role_id':role,
                                     'installation_id':installed['installation_id'],'native_id':'live-hook'})
            entries = [
                ('runtime.probe', {'installation_id':installed['installation_id'],'request_id':'probe'}),
                ('runtime.list', {'probe':True,'request_id':'list'}),
                ('runtime.register', {**registration,'profile':'other','probe':True,'request_id':'register'}),
            ]
            rendezvous = threading.Barrier(len(entries) + 1)
            release = threading.Event()
            thread = threading.local()
            original = runtime._help

            def slow_help(*args):
                if not getattr(thread,'entered',False):
                    thread.entered = True
                    rendezvous.wait(4)
                    release.wait(4)
                return original(*args)

            with ThreadPoolExecutor(max_workers=3) as pool, patch('crew.runtime._help',side_effect=slow_help), patch.dict(os.environ, {'PATH':folder}):
                futures = [pool.submit(workspace.call, command, params) for command, params in entries]
                try:
                    rendezvous.wait(5)
                    workspace.receive(folder,'codex', {'hook_event_name':'PostCompact','session_id':'live-hook',
                                                      'compaction_id':'during-probes','trigger':'auto'})
                    with closing(sqlite3.connect(db_path)) as read:
                        count = read.execute('SELECT count(*) FROM compactions WHERE session_id=? AND source_event_key=?',
                                             (session['session_id'],'during-probes')).fetchone()[0]
                    self.assertEqual(count, 1)
                    self.assertTrue(all(not f.done() for f in futures))
                finally:
                    release.set()
                results = [future.result(6) for future in futures]
            self.assertEqual(results[0]['version'],'1.2.3')
            self.assertTrue(results[0]['fresh'])
            self.assertIn(installed['installation_id'], [item['installation_id'] for item in results[1]['items']])
            self.assertEqual(results[2]['profile'],'other')
            with patch('crew.runtime._help', side_effect=AssertionError('cached idempotent probe should not relaunch help')):
                for (command, params), expected in zip(entries, results):
                    self.assertEqual(workspace.call(command,params), expected)

    def test_cross_host_handoff_through_committed_workspace_calls(self):
        from crew.workspace import Workspace
        with tempfile.TemporaryDirectory() as folder:
            root = Path(folder).resolve()
            workspace = Workspace(root / 'workspace.db')
            project = workspace.call('project.register', {'path':str(root)})['project_id']
            route = root / 'routing.md'
            route.write_text('| type | adapter | model | effort |\n|---|---|---|---|\n'
                             '| backend_fix | codex | | |\n| review | agy | | |\n', encoding='utf-8')
            workspace.call('route.bind', {'project_id':project, 'path':str(route)})
            task = workspace.call('task.create', {'project_id':project, 'title':'Integration fixture',
                                                   'workflow':'independent_review'})
            request = {'project_id':project, 'task_id':task['task_id']}
            for host, step in [('codex','deliver'), ('agy','review')]:
                native = 'fixture-' + host
                if host == 'codex':
                    receipts = [{'type': 'thread.started', 'thread_id': native}]
                else:
                    receipts = [
                        {'event': 'init', 'conversation_id': native, 'init': {'model': 'test', 'cwd': '/workspace'}},
                        {'event': 'result', 'result': {'conversation_id': native, 'status': 'ok', 'response': 'done'}},
                    ]
                script = write_host(root / host, version='test-cli 1.0.0',
                                    help_text='SESSION_ID --json --conversation --print --output-format',
                                    body=f'for receipt in {receipts!r}:\n    print(json.dumps(receipt))')
                install = workspace.call('runtime.register', {'path':str(script),'adapter':host,'probe':True})
                role = workspace.call('role.create', {'project_id':project, 'group':'execution', 'role_type':host,
                                                      'runtime_id':install['installation_id']})['role_id']
                worker = dict(request, role_id=role)
                creation = dict(worker, installation_id=install['installation_id'], execute=True,
                                prompt='Test fixture starts a fresh conversation', request_id='start-' + host)
                start = workspace.call('session.start', creation)
                self.assertEqual(start['start_id'], workspace.call('session.start',creation)['start_id'])
                linked = self.wait_for(lambda:workspace.call('session.list', worker)['items'],
                                       lambda rows:len(rows) == 1 and rows[0]['state'] == 'idle')[0]
                self.assertEqual(linked['native_id'], native)
                worker['session_id'] = linked['session_id']
                pre = workspace.call('task.get', request)
                dispatch = dict(worker, expected_version=pre['revision'], request_id='dispatch-' + host, launch=True)
                attempt = workspace.call('task.dispatch',dispatch)['attempt_id']
                actual = self.wait_for(lambda:workspace.call('task.get',request),
                                       lambda t:t['active_attempt']['status'] == 'stopped')
                self.assertEqual(workspace.call('task.dispatch',dispatch)['attempt_id'], attempt)
                action = dict(worker, attempt_id=attempt, expected_version=actual['revision'],
                              policy_revision=actual['policy_revision'], summary='Verified in disposable CLI fixture')
                if step == 'deliver':
                    result = workspace.call('task.deliver', dict(action, evidence=['Matched expected native identity']))
                    self.assertEqual(result['phase'], 'waiting_review')
                else:
                    result = workspace.call('task.review', dict(action, verdict='pass', deliverable_id=actual['deliverable_id']))
                    self.assertEqual(result['phase'], 'waiting_acceptance')


if __name__ == '__main__':
    unittest.main()

"""Exercise process-independent writes, project routing, and packaged entry points."""
from concurrent.futures import ThreadPoolExecutor
from contextlib import closing
from pathlib import Path
import sqlite3
import stat
import subprocess
import sys
import tempfile
from threading import Barrier
import time
import unittest
from unittest.mock import patch

from crew.workspace import Workspace, _connect, workspace_active
from crew.workspace_base import WorkspaceError


class WorkspaceServiceTests(unittest.TestCase):
    def setUp(self):
        temp = tempfile.TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        self.root = Path(temp.name).resolve()
        self.db = self.root / 'workspace.db'
        self.workspace = Workspace(self.db)
        self.project = self.workspace.call('project.register', {'path': str(self.root)})['project_id']

    def test_dashboard_from_project_directory_opens_that_project(self):
        from crew.workspace_cli import execute
        other_dir = self.root / 'client'
        other_dir.mkdir()
        other = self.workspace.call('project.register', {'path': str(other_dir)})['project_id']
        with patch('crew.workspace_cli.os.getcwd', return_value=str(other_dir)), patch('crew.web.serve') as serve:
            execute(self.workspace, 'dashboard', {})
            self.assertEqual(serve.call_args.kwargs['project_id'], other)
            self.assertIs(serve.call_args.kwargs['workspace'], self.workspace)
            execute(self.workspace, 'dashboard', {'project_id': self.project})
            self.assertEqual(serve.call_args.kwargs['project_id'], self.project)

    def test_racing_writers_replay_one_result_even_after_another_revision(self):
        data = {'project_id': self.project, 'request_id': 'same-create', 'title': 'one assignment'}
        with ThreadPoolExecutor(max_workers=6) as pool:
            ids = list(pool.map(lambda _: Workspace(self.db).call('task.create', data)['task_id'], range(12)))
        self.assertEqual(len(set(ids)), 1)
        task_id = ids[0]
        self.workspace.call('task.pause', {'task_id': task_id, 'reason': 'hold', 'expected_version': 1})
        cached = self.workspace.call('task.create', data)
        self.assertEqual(cached['revision'], 1)
        self.assertEqual([e['type'] for e in self.workspace.call('task.events', {'task_id': task_id})['items']],
                         ['task.created', 'task.pause'])
        with self.assertRaises(WorkspaceError) as mismatch:
            self.workspace.call('task.create', dict(data, title='different'))
        self.assertEqual(mismatch.exception.code, 'REQUEST_CONFLICT')

    def test_first_clients_open_the_same_new_store(self):
        start = Barrier(8)
        new_db = self.root / 'first-use.sqlite3'

        def open_store(_):
            start.wait(timeout=5)
            return Workspace(new_db).call('project.list')['items']

        with ThreadPoolExecutor(max_workers=8) as pool:
            self.assertEqual(list(pool.map(open_store, range(8))), [[]] * 8)
        self.assertEqual(stat.S_IMODE(new_db.stat().st_mode), 0o600)

    def test_first_processes_keep_all_writes_to_the_new_store(self):
        new_db = self.root / 'process-first-use' / 'workspace.sqlite3'
        projects = [self.root / f'project-{index}' for index in range(4)]
        for project in projects:
            project.mkdir()

        register = '''
import sys
from crew.workspace import Workspace

Workspace(sys.argv[1]).call('project.register', {'path': sys.argv[2]})
'''

        def open_store(project):
            subprocess.run([sys.executable, '-c', register, str(new_db), str(project)],
                           check=True, timeout=10)

        with ThreadPoolExecutor(max_workers=len(projects)) as pool:
            list(pool.map(open_store, projects))
        items = Workspace(new_db).call('project.list')['items']
        self.assertCountEqual([item['root'] for item in items], map(str, projects))
        self.assertEqual(stat.S_IMODE(new_db.stat().st_mode), 0o600)

    def test_read_only_connection_sees_commits_from_local_and_external_writers(self):
        update = 'UPDATE lock_regression SET value = value + 1'
        with closing(_connect(self.db)) as writer:
            writer.execute('CREATE TABLE lock_regression (value INTEGER NOT NULL)')
            writer.execute('INSERT INTO lock_regression VALUES (0)')

        external_write = '''
from contextlib import closing
import sqlite3
import sys

with closing(sqlite3.connect(sys.argv[1])) as writer, writer:
    writer.execute(sys.argv[2])
'''
        with closing(sqlite3.connect(self.db.as_uri() + '?mode=ro', uri=True)) as reader:
            self.assertEqual(reader.execute('SELECT value FROM lock_regression').fetchone()[0], 0)
            values = []
            for _ in range(10):
                with closing(_connect(self.db)) as writer:
                    writer.execute('BEGIN IMMEDIATE')
                    writer.execute(update)
                    writer.commit()
                subprocess.run([sys.executable, '-c', external_write, str(self.db), update],
                               check=True, timeout=10)
                values.append(reader.execute('SELECT value FROM lock_regression').fetchone()[0])
        self.assertEqual(values, list(range(2, 21, 2)))

    def test_database_and_sidecars_reject_symlinks_and_non_regular_files(self):
        for suffix in ('', '-wal', '-shm', '-journal'):
            for kind in ('symlink', 'directory'):
                with self.subTest(suffix=suffix, kind=kind), tempfile.TemporaryDirectory(dir=self.root) as temp:
                    db_path = Path(temp) / 'workspace.sqlite3'
                    leaf = db_path.with_name(db_path.name + suffix)
                    if kind == 'symlink':
                        leaf.symlink_to(self.db)
                    else:
                        leaf.mkdir()
                    for read_only in (False, True):
                        with self.assertRaises(WorkspaceError) as rejected:
                            _connect(db_path, read_only=read_only)
                        self.assertEqual(rejected.exception.code, 'INVALID_PATH')

    def test_explicit_project_must_match_task_when_replaying_request(self):
        other = self.root / 'other'
        other.mkdir()
        other_id = self.workspace.call('project.register', {'path': str(other)})['project_id']
        task = self.workspace.call('task.create', {'project_id': self.project, 'title': 'test'})
        with self.assertRaises(WorkspaceError):
            self.workspace.call('task.get', {'project_id': other_id, 'task_id': task['task_id']})

    def test_legacy_detection_does_not_create_a_new_store(self):
        missing = self.root / 'absent' / 'workspace.sqlite3'
        self.assertFalse(workspace_active(self.root, db_path=missing))
        self.assertFalse(missing.parent.exists())

    def dispatch_inputs(self, *, probe=True, state='idle'):
        self.executable = self.root / 'fixture-codex'
        self.executable.write_text(
            '#!/bin/sh\ncase "$*" in\n*--version*) echo "fixture 1.0.0";;\n'
            '*--help*) echo "SESSION_ID --json --model --config";;\n'
            """*) echo '{"type":"thread.started","thread_id":"worker-native"}';;\n"""
            'esac\n'
        )
        self.executable.chmod(0o700)
        scope = {'project_id': self.project}
        role = self.workspace.call('role.create', scope)['role_id']
        installation = self.workspace.call('runtime.register',
            {'adapter': 'codex', 'path': str(self.executable), 'probe': probe})['installation_id']
        task = self.workspace.call('task.create', dict(scope, title='Dispatch', context={'rules': 'x' * 6200}))
        assignment = dict(scope, role_id=role, task_id=task['task_id'])
        bind = dict(assignment, installation_id=installation, native_id='worker-native', state=state)
        session = self.workspace.call('session.bind', bind)['session_id']
        return bind, dict(assignment, session_id=session, launch=True, expected_version=task['revision'],
                          request_id='dispatch')

    def expect_code(self, code, command, params):
        with self.assertRaises(WorkspaceError) as caught:
            self.workspace.call(command, params)
        self.assertEqual(caught.exception.code, code)

    def test_dispatch_preflight_rolls_back_attempt_and_request(self):
        bind, dispatch = self.dispatch_inputs(probe=False, state='unknown')
        task = {'task_id': dispatch['task_id']}
        with patch('crew.runtime._background') as background:
            self.expect_code('CAPABILITY_UNAVAILABLE', 'task.dispatch', dispatch)
            self.workspace.call('runtime.probe', {'installation_id': bind['installation_id']})
            self.expect_code('RECONCILE_REQUIRED', 'task.dispatch', dispatch)
            self.workspace.call('session.bind', dict(bind, state='running'))
            self.expect_code('RECONCILE_REQUIRED', 'task.dispatch', dispatch)
            background.assert_not_called()
            current = self.workspace.call('task.get', task)
            self.assertEqual((current['phase'], current['revision'], current['attempts']), ('todo', 1, []))
            with closing(_connect(self.db)) as read:
                self.assertEqual(read.execute('SELECT count(*) FROM runtime_launches').fetchone()[0], 0)
                self.assertEqual(read.execute('SELECT count(*) FROM workspace_requests').fetchone()[0], 0)
            self.workspace.call('session.bind', dict(bind, state='idle'))
            self.assertEqual(self.workspace.call('task.dispatch', dispatch)['launch']['state'], 'reserved')
            background.assert_called_once()

    def test_dispatch_replay_after_kickoff_failure_and_worker_recovery_gate(self):
        _, dispatch = self.dispatch_inputs()
        with patch('crew.runtime._background', side_effect=OSError('worker unavailable')):
            first = self.workspace.call('task.dispatch', dispatch)
        self.assertEqual(first['launch']['state'], 'reserved')
        self.assertIn('Local worker could not be started', first['launch']['detail'])
        attempt_id = first['attempt_id']
        with closing(_connect(self.db)) as read:
            intent = read.execute('SELECT state,packet FROM runtime_launches WHERE attempt_id=?',
                                  (attempt_id,)).fetchone()
            self.assertEqual(intent['state'], 'reserved')
            self.assertIn('x' * 6200, intent['packet'])
            self.assertEqual(read.execute('SELECT fetched_revision FROM recovery_status').fetchone()[0], 0)
            self.assertEqual(read.execute('SELECT count(*) FROM workspace_requests').fetchone()[0], 1)
        workspace = Workspace(self.db)
        self.assertEqual(workspace.call('task.dispatch', dispatch)['attempt_id'], attempt_id)
        task = {'task_id': dispatch['task_id']}
        deadline = time.monotonic() + 6
        while (latest := workspace.call('task.get', task))['active_attempt']['run_state'] != 'stopped':
            if time.monotonic() >= deadline:
                self.fail(f'Native fixture did not exit: {latest}')
            time.sleep(.03)
        actor = {**task, 'attempt_id': attempt_id, 'role_id': dispatch['role_id'], 'session_id': dispatch['session_id']}
        delivery = dict(actor, expected_version=latest['revision'], policy_revision=latest['policy_revision'],
                        summary='Checked', evidence=['Fixture exited'])
        self.expect_code('STALE_POLICY', 'task.deliver', delivery)
        self.workspace.call('task.recover', actor)
        self.expect_code('STALE_POLICY', 'task.deliver', delivery)
        with patch.dict('os.environ', {'CREW_ATTEMPT_ID': attempt_id}):
            self.workspace.call('task.recover', actor)
        self.assertEqual(self.workspace.call('task.deliver', delivery)['phase'], 'completed')
        with patch('crew.runtime._background') as background:
            replay = workspace.call('task.dispatch', dispatch)
            self.assertEqual(replay['attempt_id'], attempt_id)
            self.assertEqual(replay['launch']['state'], 'stopped')
            background.assert_not_called()

    def test_manual_handoff_can_reconcile_a_delivered_attempt(self):
        bind, dispatch = self.dispatch_inputs()
        manual = dict(dispatch, launch=False)
        assigned = self.workspace.call('task.dispatch', manual)
        original = {'task_id':assigned['task_id'], 'attempt_id':assigned['attempt_id'],
                    'session_id':dispatch['session_id'], 'role_id':dispatch['role_id']}
        started = self.workspace.call('task.observe', dict(original, type='attempt.started', source_event_key='start'))
        bindings = self.workspace.call('binding.list', {'project_id': self.project, 'role_id': original['role_id']})
        bound = next(b for b in bindings['items'] if b['session_id'] == original['session_id'])
        self.workspace.call('task.recover', {**original, 'binding_id': bound['binding_id']})
        delivered = self.workspace.call('task.deliver', dict(original, expected_version=started['revision'],
                                        policy_revision=started['policy_revision'], summary='Handed over',
                                        evidence=['Checked result']))
        self.assertEqual(delivered['phase'], 'completed')
        second = self.workspace.call('task.create', {'project_id':self.project, 'title':'Next manual assignment'})
        session = self.workspace.call('session.bind', dict(bind, task_id=second['task_id']))['session_id']
        next_dispatch = dict(task_id=second['task_id'], session_id=session, role_id=bind['role_id'],
                             expected_version=second['revision'])
        self.expect_code('RECONCILE_REQUIRED', 'task.dispatch', next_dispatch)
        disposition = dict(original, expected_version=delivered['revision'], reason='Verified external host exit')
        self.expect_code('INVALID_INPUT', 'task.reconcile', dict(disposition, disposition='not_started'))
        reconciled = self.workspace.call('task.reconcile', dict(disposition, disposition='stopped'))
        self.assertEqual((reconciled['phase'], reconciled['revision'], reconciled['attempts'][0]['run_state']),
                         ('completed', delivered['revision'], 'stopped'))
        next_attempt = self.workspace.call('task.dispatch', next_dispatch)
        old_stop = self.workspace.call('task.observe', dict(original, type='attempt.stopped', source_event_key='late'))
        self.assertFalse(old_stop['applied'])
        current = self.workspace.call('task.get', {'task_id':second['task_id']})['active_attempt']
        self.assertEqual((current['attempt_id'], current['run_state']), (next_attempt['attempt_id'], 'dispatch_pending'))

    def test_dispatch_known_native_exec_failure_releases_the_assignment(self):
        from crew import runtime

        bind, dispatch = self.dispatch_inputs()
        interpreter = self.root / 'shell'
        interpreter.symlink_to('/bin/sh')
        self.executable.write_text(self.executable.read_text().replace('#!/bin/sh', f'#!{interpreter}'))
        self.workspace.call('runtime.probe', {'installation_id': bind['installation_id']})

        def run_worker(argv):
            interpreter.unlink()
            with closing(_connect(self.db)) as db:
                runtime._run_attempt(db, argv[-2], int(argv[-1]))

        with patch('crew.runtime._background', side_effect=run_worker):
            failed = self.workspace.call('task.dispatch', dispatch)
        self.assertEqual(failed['launch']['state'], 'not_started')
        latest = self.workspace.call('task.get', {'task_id': dispatch['task_id']})
        self.assertEqual((latest['phase'], latest['active_attempt_id']), ('changes_requested', None))
        self.assertEqual(latest['attempts'][0]['run_state'], 'failed')
        interpreter.symlink_to('/bin/sh')
        with patch('crew.runtime._background'):
            retry = self.workspace.call('task.dispatch', dict(dispatch, expected_version=latest['revision'],
                                        request_id='retry-after-known-failure'))
        self.assertNotEqual(retry['attempt_id'], failed['attempt_id'])

    def test_replay_of_legacy_orphan_advances_to_reconciliation_without_launch(self):
        _, dispatch = self.dispatch_inputs()
        with patch('crew.runtime._background') as background:
            reserved = self.workspace.call('task.dispatch', dispatch)
            with closing(_connect(self.db)) as db:
                db.execute('DELETE FROM runtime_launches WHERE attempt_id=?', (reserved['attempt_id'],))
            replay = self.workspace.call('task.dispatch', dispatch)
            background.assert_called_once()
        self.assertEqual(replay['attempt_id'], reserved['attempt_id'])
        self.assertEqual(replay['launch']['state'], 'unknown')
        current = self.workspace.call('task.get', {'task_id': dispatch['task_id']})
        self.assertEqual((current['phase'], current['active_attempt']['run_state']), ('needs_reconcile', 'unknown'))
        cleared = self.workspace.call('task.reconcile', {'task_id':current['task_id'],
            'expected_version':current['revision'], 'attempt_id':reserved['attempt_id'],'session_id':dispatch['session_id'],
            'expected_revision':replay['launch']['revision'], 'request_id':'clear-old-launch',
            'disposition':'stopped', 'reason':'Verified old host stopped',
            'evidence':dict(native_target=dispatch['session_id'], method='fixture ledger',worker_disposition='isolated',observation='stopped')})
        with patch('crew.runtime._background'):
            retried = self.workspace.call('task.dispatch', dict(dispatch, expected_version=cleared['revision'],
                                          request_id='new-after-reconcile'))
        self.assertEqual(retried['launch']['state'], 'reserved')

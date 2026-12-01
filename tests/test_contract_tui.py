from contextlib import closing, redirect_stdout
from io import StringIO
import unittest
from unittest.mock import Mock, patch

from crew.workspace_tui import Terminal


class TerminalContract(unittest.TestCase):
    def setUp(self):
        project = {'root': '/project', 'project_id': 'P'}
        self.service = Mock()
        self.service.call.return_value = project
        self.terminal = Terminal(self.service, None, 'P')

    def test_contract_tui_legacy_reconcile(self):
        task = dict(task_id='T', revision=4, phase='needs_reconcile', reconcile_target='legacy_import')
        sessions = {'items': [dict(session_id='known-session', role_id='R', adapter='codex', state='unknown')]}
        for responses in (['reconcile', ''], ['reconcile', 'q'], ['reconcile', 'y', ' ']):
            self.service.call.reset_mock()
            with redirect_stdout(StringIO()), patch('builtins.input', side_effect=responses):
                self.terminal.task_action(task)
            self.service.call.assert_not_called()
        self.service.call.side_effect = [dict(task, phase='changes_requested'), sessions]
        output = StringIO()
        with redirect_stdout(output), patch('builtins.input', side_effect=['reconcile', 'y', 'verified stopped']):
            self.terminal.task_action(task, {'R': 'Engineer'})
        calls = self.service.call.call_args_list
        self.assertEqual(calls[0].args, ('task.reconcile', dict(task_id='T', project_id='P', expected_version=4,
                         target='legacy_import', disposition='stopped', reason='verified stopped')))
        self.assertEqual(calls[1].args, ('session.list', {'task_id': 'T', 'project_id': 'P'}))
        self.assertIn('known-session · R · codex · unknown', output.getvalue())

    def test_contract_tui_new_session_confirmation(self):
        role = dict(role_id='role', display_name='Engineer', role_type='implementer')
        for confirm in ('', 'y'):
            self.service.call.reset_mock()
            self.service.call.side_effect = [{'items': [role]}, {'can_execute': True}, {}]
            with redirect_stdout(StringIO()), patch.object(self.terminal, 'select_runtime', return_value={'installation_id': 'I'}), \
                    patch('builtins.input', side_effect=['1', '', '2', 'opening message', confirm]):
                self.terminal.bind_session('T')
            starts = [c.args[1] for c in self.service.call.call_args_list if c.args[0] == 'session.start']
            self.assertEqual(len(starts), 2 if confirm else 1)
            self.assertEqual(starts[0], dict(task_id='T', project_id='P', role_id='role', installation_id='I',
                                            workdir='/project', prompt='opening message'))
            if confirm:
                self.assertEqual(starts[1], dict(starts[0], execute=True, request_id=starts[1]['request_id']))
                self.assertTrue(starts[1]['request_id'])

    def test_contract_disabled_preview_skips_confirmation(self):
        role = dict(role_id='r',display_name='Engineer',role_type='implementer')
        self.service.call.side_effect = [dict(items=[role]),dict(can_execute=False,error_code='HOST_DISABLED')]
        out = StringIO()
        with redirect_stdout(out), patch.object(self.terminal,'select_runtime',return_value={'installation_id':'i'}), \
                patch('builtins.input',side_effect=['1','','2','hello']) as inputs:
            self.terminal.bind_session('T')
        self.assertEqual(inputs.call_count,4)
        self.assertIn('HOST_DISABLED',out.getvalue())

    def test_contract_overview_sees_old_signoff_and_number_opens_exact_task(self):
        from pathlib import Path
        from tempfile import TemporaryDirectory
        import sqlite3
        from crew.workspace import Workspace
        with TemporaryDirectory() as temp:
            service = Workspace(Path(temp) / 'db')
            project = service.call('project.register',dict(path=temp))['project_id']
            old = service.call('task.create',dict(project_id=project,title='old signoff'))['task_id']
            with closing(sqlite3.connect(service.path)) as db, db:
                db.execute("UPDATE tasks SET phase='waiting_acceptance',updated_at='2000' WHERE task_id=?",(old,))
            for i in range(50):
                service.call('task.create',dict(project_id=project,title=f'closed {i}'))
            with closing(sqlite3.connect(service.path)) as db, db:
                db.execute("UPDATE tasks SET phase='completed' WHERE task_id<>?",(old,))
            result = service.call('task.overview',dict(project_id=project))
            self.assertEqual((result['mine'],result['active_count'],result['closed_count']),(1,1,50))
            terminal = Terminal(service,None,project)
            with redirect_stdout(StringIO()), patch('builtins.input',side_effect=['1','q']), patch.object(terminal,'task_view') as opened:
                terminal.run()
            opened.assert_called_once_with(old)

    def test_contract_overview_priority_and_counts_share_snapshot(self):
        import json
        from pathlib import Path
        import sqlite3
        from tempfile import TemporaryDirectory
        from crew import task_engine
        from crew.workspace import Workspace
        with TemporaryDirectory() as temp:
            service = Workspace(Path(temp) / 'db')
            pid = service.call('project.register',dict(path=temp))['project_id']
            role = service.call('role.create',dict(project_id=pid,group='execution',role_type='tester'))['role_id']
            cases = [('needs_reconcile',None,None),('todo',None,None),('todo',role,None),
                     ('working',role,'old blocker'),('reviewing',role,[]),('paused',role,None)]
            ids = []
            with closing(sqlite3.connect(service.path,isolation_level=None)) as db:
                db.row_factory = sqlite3.Row
                db.execute('PRAGMA journal_mode=WAL')
                for phase,owner,blockers in cases:
                    key = service.call('task.create',dict(project_id=pid,title=phase))['task_id']
                    ids.append(key)
                    db.execute('UPDATE tasks SET phase=?,next_role_id=?,context_json=?,updated_at=? WHERE task_id=?',
                               (phase,owner,json.dumps(dict(blockers=blockers)),'same time',key))
                def change_between_queries(sql):
                    if 'ORDER BY CASE' in sql:
                        with closing(sqlite3.connect(service.path)) as other, other:
                            other.execute("UPDATE tasks SET phase='completed' WHERE task_id=?",(ids[0],))
                db.execute('BEGIN')
                db.set_trace_callback(change_between_queries)
                page = task_engine.overview(db,dict(project_id=pid))
            self.assertEqual([row['task_id'] for row in page['items']],ids[:5])
            self.assertEqual([page[k] for k in ('active_count','mine','verify','handoff','working','waiting')],[6,2,1,1,2,1])
            self.assertEqual(service.call('task.overview',dict(project_id=pid))['active_count'],5)

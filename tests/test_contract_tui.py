from contextlib import redirect_stdout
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
            self.service.call.side_effect = [{'items': [role]}, {}, {}]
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

from contextlib import closing, redirect_stdout
from io import StringIO
from pathlib import Path
import sqlite3
import tempfile
import unittest
from unittest.mock import patch

from crew import i18n, workspace
from crew.workspace_base import WorkspaceError
from crew.workspace_tui import Terminal


class SettingsContract(unittest.TestCase):
    def setUp(self):
        folder = tempfile.TemporaryDirectory()
        self.addCleanup(folder.cleanup)
        path = Path(folder.name) / '工作区 #1.sqlite3'
        with closing(sqlite3.connect(path)) as db:
            db.execute('PRAGMA journal_mode=WAL')
            for module in workspace._modules():
                db.executescript(module.SCHEMA)
            db.executescript(workspace.REQUESTS)
            db.execute(f'PRAGMA user_version={workspace.SCHEMA_VERSION}')
            for project in ('A', 'B'):
                db.execute('INSERT INTO projects(project_id,name,root,scope_key,created_at) VALUES(?,?,?,?,?)',
                           (project, project, str(path.parent / project), project, 'today'))
            db.commit()
        self.ws = workspace.Workspace(path)

    def settings(self, project='A', **params):
        return self.ws.call('task.settings', dict(project_id=project, **params))

    def test_contract_settings_scope_and_replay(self):
        self.settings(threshold=2)
        self.assertEqual(self.settings(scope='global'), dict(scope='*', threshold=3))
        first = self.settings(scope='global', threshold=7, request_id='first')
        self.assertEqual(first, dict(scope='*', threshold=7))
        self.assertEqual(self.settings(scope='global'), first)
        self.assertEqual(self.settings('B'), dict(scope='B', threshold=7))
        self.settings(scope='global', threshold=9, request_id='second')
        self.assertEqual(self.settings(scope='global', threshold=7, request_id='first'), first)
        self.assertEqual(self.settings(scope='global')['threshold'], 9)
        with self.assertRaises(WorkspaceError) as error:
            self.settings(scope='global', threshold=8, request_id='first')
        self.assertEqual(error.exception.code, 'REQUEST_CONFLICT')
        self.settings(scope='global', threshold=0)
        for scope in ('*', 'globla', 'A', '', False, [], {}):
            for params in ({}, {'threshold': 5}):
                with self.subTest(scope=scope, params=params), self.assertRaises(WorkspaceError) as error:
                    self.settings(scope=scope, **params)
                self.assertEqual(error.exception.code, 'INVALID_INPUT')
        for bad in (-1, True):
            with self.assertRaises(WorkspaceError) as error:
                self.settings(scope='global', threshold=bad)
            self.assertEqual(error.exception.code, 'INVALID_INPUT')
        self.assertEqual(self.settings('B'), dict(scope='B', threshold=0))
        self.assertEqual(self.settings(scope='global'), dict(scope='*', threshold=0))
        for params in ({}, {'scope': None}, {'scope': 'project'}):
            self.assertEqual(self.settings(**params), dict(scope='A', threshold=2))

    def test_contract_settings_tui_labels(self):
        terminal = Terminal(self.ws, None, 'A')
        for lang, scope, caption in [('en', 'global', 'Global threshold'), ('zh', 'global', '全局阈值'),
                                     ('en', 'project', 'Effective project threshold'), ('zh', 'project', '当前项目生效阈值')]:
            self.settings(threshold=2)
            self.settings(scope='global', threshold=7)
            output = StringIO()
            with patch.object(i18n, 'LANG', lang), patch('builtins.input', side_effect=[scope, '0']), redirect_stdout(output):
                terminal.settings()
            self.assertIn(f"{caption} {7 if scope == 'global' else 2}", output.getvalue())
            self.assertIn(f'{caption}: 0', output.getvalue())

from contextlib import closing
import sqlite3
import unittest

from crew import catalog, runtime, task_engine
from crew.workspace_base import WorkspaceError
from crew.workspace_migration import SourceRecord, _display_fields


class MigrationContract(unittest.TestCase):
    def fields(self, key='旧任务', workflow=None, **data):
        return _display_fields(SourceRecord('codex', 'legacy', 'task', key, data), workflow)

    def test_contract_display_fallbacks_and_limits(self):
        for key in ('旧任务', '长' * 5000):
            title, goal, summary, acceptance = self.fields(key, title=' \t', state=None)
            self.assertTrue(title.startswith('迁入任务（codex / '))
            self.assertLessEqual(len(title), 4096)
            self.assertEqual((title, title, []), (goal, summary, acceptance))
            self.assertEqual(title, self.fields(key)[0])
            self.assertNotEqual(title, self.fields(key + '2')[0])
        title = '文' * 4095 + ' 后续'
        values = self.fields(title=title, state={'goal': ['一', '二'], 'summary': None},
                             workflow={'goal': ['  '], 'acceptance': ' 验收 '})
        self.assertEqual(values, ('文' * 4095, '一\n二', '一\n二', ['验收']))

    def test_contract_invalid_even_when_lower_priority(self):
        for data, workflow, field in [
            ({'title': []}, {}, 'title'), ({'state': False}, {}, 'state'),
            ({'state': {'goal': ['a', 2]}}, {'goal': 'priority'}, 'goal'),
            ({'state': {'summary': {}}}, {}, 'summary'), ({}, {'goal': 3}, 'goal'),
            ({}, {'attempts': ['damaged']}, 'attempts'),
            ({}, {'acceptance': ['']}, 'acceptance'), ({}, {'acceptance': ['x'] * 129}, 'acceptance'),
            ({}, {'acceptance': 'x' * 4097}, 'acceptance')
        ]:
            with self.subTest(field=field), self.assertRaisesRegex(WorkspaceError, 'codex task 旧任务:.*' + field) as error:
                self.fields(workflow=workflow, **data)
            self.assertEqual(error.exception.code, 'MIGRATION_SOURCE_INVALID')

    def test_contract_task_view_with_partial_schema(self):
        with closing(sqlite3.connect(':memory:')) as db:
            db.row_factory = sqlite3.Row
            db.executescript(catalog.SCHEMA + runtime.SCHEMA + task_engine.SCHEMA)
            task = task_engine.create(db, {'project_id': 'p', 'title': 'Task'})
            db.execute("UPDATE tasks SET phase='needs_reconcile'")
            row = task_engine.get_task(db, task)
            for detail in (False, True):
                self.assertNotIn('reconcile_target', task_engine.task_view(db, row, detail))

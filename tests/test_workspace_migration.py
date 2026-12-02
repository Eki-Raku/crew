"""Real legacy SQLite/WAL fixtures and file-backed workspace cutover."""
from contextlib import closing
import hashlib
import json
import os
from pathlib import Path
import shutil
import sqlite3
import subprocess
import sys
import tempfile
import unittest
from unittest.mock import patch

from crew import core, hosts
from crew.context_store import ContextStore
from crew.workspace import Workspace, workspace_active
from crew.workspace_base import WorkspaceError
from crew.workspace_migration import imported_task, legacy_session_task, host_enabled, has_legacy_project, legacy_compactions


class WorkspaceMigrationTests(unittest.TestCase):
    def setUp(self):
        temporary = tempfile.TemporaryDirectory()
        self.addCleanup(temporary.cleanup)
        self.root = Path(temporary.name).resolve()
        self.project = self.root / '项目 #1'
        self.project.mkdir()
        env = patch.dict(os.environ, {
            'CODEX_HOME': str(self.root / 'codex'), 'CLAUDE_CONFIG_DIR': str(self.root / 'claude'),
            'CREW_DATA_HOME': str(self.root / 'legacy'), 'CREW_WORKSPACE_HOME': str(self.root / 'workspace')})
        env.start()
        self.addCleanup(env.stop)
        self.ws = Workspace()
        self.project_id = self.ws.call('project.register', {'path': str(self.project)})['project_id']

    def call(self, command, **params):
        return self.ws.call(command, {'project_id': self.project_id, **params})

    def old_task(self, host='codex', sid='session-a', project=None):
        with patch.object(hosts, 'CURRENT', host):
            store = ContextStore(project or self.project)
            task = store.open_session(host, sid, title='一项已有任务')
            store.patch(task['task_id'], task['version'], {'summary': '进度', 'decisions': ['保留所有证据']})
        return store, task['task_id']

    def test_contract_hook_preview_incremental_and_active_display_repair(self):
        from crew import context_hooks
        store, normal = self.old_task()
        with patch.object(hosts, 'CURRENT', 'codex'):
            context_hooks.handle({'hook_event_name': 'SessionStart', 'session_id': 'untitled'}, self.project)
        preview = self.call('workspace.migrate', request_id='preview')
        self.assertEqual(preview['generated_title_count'], 1)
        self.assertFalse((self.ws.path.parent / 'migration-backups').exists())
        with closing(sqlite3.connect(self.ws.path)) as db:
            self.assertEqual(db.execute('SELECT count(*) FROM workspace_requests').fetchone()[0], 0)
        applied = self.call('workspace.migrate', apply=True)
        mappings = self.call('workspace.history', kind='task')['items']
        untitled = next(r for r in mappings if r['legacy_key'] != normal)
        self.assertEqual(untitled['payload']['title'], '')
        target = untitled['target_id']
        title = f"迁入任务（codex / {untitled['legacy_key']}）"
        before = self.call('task.get', task_id=target)
        self.assertEqual((before['title'], before['goal']), (title, title))
        for stage in ('same', 'incremental', 'active'):
            if stage == 'incremental':
                store.patch(normal, store.read(normal)['version'], {'goal': 'changed'})
            elif stage == 'active':
                self.call('workspace.activate')
            with closing(sqlite3.connect(self.ws.path)) as db:
                db.execute('UPDATE tasks SET goal=? WHERE task_id=?', ('\t\n', target))
                db.commit()
            repaired = self.call('workspace.migrate', apply=True)
            self.assertFalse(repaired['unchanged'])
            if stage != 'incremental':
                self.assertEqual(repaired['backup_path'], applied['backup_path'])
            applied = repaired
            after = self.call('task.get', task_id=target)
            self.assertEqual((after['revision'], after['goal']), (before['revision'] + 1, title))
            self.assertTrue(self.call('workspace.migrate', apply=True)['unchanged'])
            before = after
        events = self.call('task.events', task_id=target)['items']
        self.assertEqual(sum(e['type'] == 'task.imported' for e in events), 1)

    def test_contract_display_repair_conflict_rolls_back(self):
        self.old_task()
        self.old_task(sid='another')
        applied = self.call('workspace.migrate', apply=True)
        with closing(sqlite3.connect(self.ws.path)) as db:
            db.execute("UPDATE tasks SET title=''")
            db.execute('UPDATE tasks SET revision=revision+1 WHERE rowid=(SELECT max(rowid) FROM tasks)')
            db.commit()
            before = list(db.execute('SELECT * FROM workspace_imports'))
            with self.assertRaises(WorkspaceError) as error:
                self.call('workspace.migrate', apply=True)
            self.assertEqual(error.exception.code, 'MIGRATION_TARGET_CHANGED')
            self.assertEqual(list(db.execute('SELECT * FROM workspace_imports')), before)
            self.assertEqual(db.execute("SELECT count(*) FROM tasks WHERE title=''").fetchone()[0], 2)
        self.assertEqual(self.call('workspace.status')['backup_path'], applied['backup_path'])

    def test_contract_preview_and_apply_reject_damaged_source(self):
        store, old_id = self.old_task()
        applied = self.call('workspace.migrate', apply=True)
        before = self.call('workspace.history')
        with closing(sqlite3.connect(store.path)) as db:
            db.execute('CREATE TABLE workflows(task_id TEXT PRIMARY KEY,version INTEGER,data TEXT)')
            db.execute('INSERT INTO workflows VALUES(?,1,?)', (old_id, '{}'))
            for field, bad in [('title', b'invalid'), ('state', 'bad json'), ('state', '[]'), ('state', '{"goal":[2]}'),
                               ('data', 'null'), ('data', 'broken'), ('data', '{"acceptance":[""]}')]:
                table = 'workflows' if field == 'data' else 'tasks'
                db.execute(f'UPDATE {table} SET {field}=?', (bad,))
                db.commit()
                for apply in (False, True):
                    with self.subTest(field=field, bad=bad, apply=apply), self.assertRaisesRegex(
                            WorkspaceError, old_id) as error:
                        self.call('workspace.migrate', apply=apply)
                    self.assertEqual(error.exception.code, 'MIGRATION_SOURCE_INVALID')
                db.execute(f'UPDATE {table} SET {field}=?', ('{}',))
                db.commit()
        self.assertEqual(self.call('workspace.history'), before)
        self.assertEqual(self.call('workspace.status')['backup_path'], applied['backup_path'])

    def test_contract_reconcile_imported_workflows_and_dispatch(self):
        from concurrent.futures import ThreadPoolExecutor
        from crew.workspace_cli import parse_command
        home = Path(os.environ['CODEX_HOME'])
        home.mkdir(exist_ok=True)
        installation = self.call('runtime.register', adapter='codex', path=sys.executable, profile_dir=str(home))
        role = {'description': 'd', 'model': 'm', 'effort': 'low', 'instructions': 'p'}
        core.save(self.project/'.crew/config.json', {'schema_version': 1, 'roles': {'implementer': role}})
        store, unique = self.old_task(sid='legacy-session')
        _, ambiguous = self.old_task(sid='ambiguous')
        _, missing = self.old_task(sid='missing')
        with closing(sqlite3.connect(store.path)) as db:
            db.execute('CREATE TABLE workflows(task_id TEXT PRIMARY KEY,version INTEGER,data TEXT)')
            for key, sid, roles in [(unique, 'legacy-session', ['implementer']), (missing, 'missing', []),
                                    (ambiguous, 'ambiguous', ['implementer', 'other'])]:
                data = dict(phase='implementing', attempts=[dict(agent_id=sid, role=r) for r in roles])
                db.execute('INSERT INTO workflows VALUES(?,1,?)', (key, json.dumps(data)))
            db.commit()
        self.call('workspace.migrate', apply=True)
        self.call('workspace.activate')
        self.call('route.init', path=str(self.project/'routes.md'))
        role_id = self.call('role.list')['items'][0]['role_id']
        for mapping in self.call('workspace.history', kind='task')['items']:
            target = mapping['target_id']
            task = self.call('task.get', task_id=target)
            self.assertEqual(task['reconcile_target'], 'legacy_import')
            sessions = self.call('session.list', task_id=target)['items']
            self.assertEqual(len(sessions), int(mapping['legacy_key'] == unique))
            command, args = parse_command(['task', 'reconcile', '--task', target, '--target', 'legacy_import',
                                           '--disposition', 'stopped', '--reason', '已核实停止',
                                           '--expected-version', str(task['revision'])])
            for extra, code in [({'session_id': ''}, 'STALE_ASSIGNMENT'), ({'attempt_id': ''}, 'STALE_ASSIGNMENT'),
                                ({'attempt_id': 'wrong'}, 'STALE_ASSIGNMENT'), ({'target': 'other'}, 'INVALID_INPUT'),
                                ({'disposition': 'not_started'}, 'INVALID_INPUT'), ({'reason': ''}, 'INVALID_INPUT')]:
                with self.assertRaises(WorkspaceError) as error:
                    self.call(command, **(args | extra))
                self.assertEqual(error.exception.code, code)

            def submit(key):
                try:
                    return self.call(command, **args, request_id=key)
                except WorkspaceError as exc:
                    return exc.code

            keys = [target + '-1', target + '-2']
            with ThreadPoolExecutor(2) as pool:
                results = list(pool.map(submit, keys))
            self.assertIn('VERSION_CONFLICT', results)
            winner = next(i for i, result in enumerate(results) if isinstance(result, dict))
            result = results[winner]
            self.assertEqual(submit(keys[winner]), result)
            self.assertEqual((result['phase'], result['revision'], result['attempts']),
                             ('changes_requested', task['revision'] + 1, []))
            self.assertEqual(self.call('session.list', task_id=target)['items'], sessions)
            events = [e for e in self.call('task.events', task_id=target)['items'] if e['type'] == 'task.reconcile']
            self.assertEqual(len(events), 1)
            self.assertEqual((events[0]['source'], events[0]['attempt_id'], events[0]['session_id']),
                             ('user', None, None))
            self.assertEqual(events[0]['payload']['legacy_task_id'], mapping['legacy_key'])
            self.assertEqual(self.call('workspace.history', task_id=target, kind='task')['items'][0]['target_revision'],
                             str(task['revision']))
            bound = self.call('session.bind', task_id=target, role_id=role_id, native_id='new-' + target,
                              state='idle', installation_id=installation['installation_id'])
            dispatched = self.call('task.dispatch', task_id=target, role_id=role_id, session_id=bound['session_id'],
                                   expected_version=result['revision'])
            self.call('task.reconcile', task_id=target, attempt_id=dispatched['attempt_id'],
                      expected_version=dispatched['revision'], disposition='not_started', reason='manual dispatch only')
        with closing(sqlite3.connect(store.path)) as db:
            self.assertTrue(all(json.loads(row[0])['phase'] == 'implementing' for row in db.execute('SELECT data FROM workflows')))

    def test_contract_incremental_display_and_backup_failure(self):
        from crew import workspace_migration
        store, key = self.old_task()
        applied = self.call('workspace.migrate', apply=True)
        mapping = self.call('workspace.history', kind='task')['items'][0]
        target = mapping['target_id']
        with closing(sqlite3.connect(store.path)) as old:
            old.execute("UPDATE tasks SET title=?, state=?", (' \t', json.dumps({'goal': ['新', '目标']})))
            old.execute('CREATE TABLE workflows(task_id TEXT PRIMARY KEY,version INTEGER,data TEXT)')
            old.execute('INSERT INTO workflows VALUES(?,1,?)', (key, json.dumps({'goal': ' ', 'acceptance': ' OK '})))
            old.commit()
        previous = self.call('task.get', task_id=target)
        with patch.object(workspace_migration, '_save_text', side_effect=OSError('disk full')):
            with self.assertRaisesRegex(WorkspaceError, 'disk full'):
                self.call('workspace.migrate', apply=True)
        self.assertEqual(self.call('task.get', task_id=target), previous)
        self.assertEqual(self.call('workspace.history', kind='task')['items'], [mapping])
        backup = Path(applied['backup_path'])
        self.assertEqual(list(backup.parent.iterdir()), [backup])
        self.call('workspace.migrate', apply=True)
        after = self.call('task.get', task_id=target)
        self.assertEqual((after['title'], after['goal'], after['summary'], after['acceptance']),
                         (f'迁入任务（codex / {key}）', '新\n目标', '新\n目标', ['OK']))

    def test_contract_legacy_reconcile_requires_unique_present_source(self):
        from crew import task_engine
        store, key = self.old_task()
        with closing(sqlite3.connect(store.path)) as old:
            old.execute('CREATE TABLE workflows(task_id TEXT PRIMARY KEY,version INTEGER,data TEXT)')
            old.execute('INSERT INTO workflows VALUES(?,1,?)', (key, json.dumps({'phase': 'implementing'})))
            old.commit()
        self.call('workspace.migrate', apply=True)
        task = self.call('task.list')['items'][0]
        with closing(sqlite3.connect(self.ws.path)) as db:
            db.row_factory = sqlite3.Row
            for sql, params in [
                ("UPDATE workspace_imports SET present=0 WHERE kind='workflow'", ()),
                ("UPDATE workspace_imports SET present=0 WHERE kind='task'", ()),
                ("UPDATE workspace_imports SET source='unrelated' WHERE kind='workflow'", ()),
                ("UPDATE workspace_imports SET payload=? WHERE kind='workflow'",
                 (json.dumps(dict(task_id=key, data=dict(phase='completed'))),)),
                ("INSERT INTO workspace_imports SELECT project_id,source_key || 'copy',host,source,kind,legacy_key,"
                 "payload,target_id,target_revision,present FROM workspace_imports WHERE kind='task'", ())
            ]:
                db.execute(sql, params)
                row = task_engine.get_task(db, task)
                self.assertNotIn('reconcile_target', task_engine.task_view(db, row))
                with self.assertRaises(WorkspaceError) as error:
                    task_engine.reconcile(db, row, dict(target='legacy_import', disposition='stopped'), 'verified')
                self.assertEqual(error.exception.code, 'STALE_ASSIGNMENT')
                db.rollback()

    def test_isolation_prompt_provenance_wal_and_idempotent_import(self):
        role = dict(model='model', effort='low', instructions=' 行一\n行二\n', description='implement', max_instances=3)
        core.save(self.project / '.crew/config.json', {'schema_version': 1, 'enabled': False,
                  'roles': {'implementer': {**role, 'hosts': {'claude': {**role, 'instructions': '', 'disabled': True}}}}})
        old, task_id = self.old_task()
        other, _ = self.old_task('claude')
        self.assertNotEqual(old.path, other.path)
        with closing(sqlite3.connect(old.path)) as writer:
            writer.execute("UPDATE tasks SET title='仅 WAL 中的标题' WHERE task_id=?", (task_id,))
            writer.commit()
            with patch.object(hosts, 'CURRENT', 'codex'):
                core.record({'hook_event_name': 'PostCompact', 'trigger': 'auto', 'session_id': 'session-a'}, self.project)
            preview = self.call('workspace.migrate')
            self.assertFalse(preview['applied'])
            self.assertFalse((self.ws.path.parent / 'migration-backups').exists())
            with self.assertRaisesRegex(WorkspaceError, 'import existing'):
                self.call('workspace.activate')
            imported = self.call('workspace.migrate', apply=True)
            backup = Path(imported['backup_path'])
            with closing(sqlite3.connect(backup / 'codex.sqlite3')) as saved:
                self.assertEqual(saved.execute('SELECT title FROM tasks').fetchone()[0], '仅 WAL 中的标题')
            self.assertEqual(preview['source_digest'], imported['source_digest'])
            self.assertTrue(self.call('workspace.migrate', apply=True)['unchanged'])
        roles = self.call('role.list', include_archived=True)['items']
        self.assertEqual(len(roles), 2)
        active = next(r for r in roles if not r['archived'])
        self.assertEqual(self.call('role.prompt', role_id=active['role_id'])['effective'], role['instructions'])
        self.assertEqual(self.call('workspace.history', kind='compaction')['items'][0]['payload']['auto'], 1)
        with closing(sqlite3.connect(self.ws.path)) as db:
            db.row_factory = sqlite3.Row
            target_id = imported_task(db, self.project_id, 'codex', task_id)
            self.assertEqual(legacy_session_task(db,self.project_id,'codex','session-a'), target_id)
            self.assertFalse(host_enabled(db,self.project_id,'codex'))
        task = self.call('task.get', task_id=target_id)
        self.assertEqual(task['title'], '仅 WAL 中的标题')
        self.assertEqual(len(self.call('task.list')['items']), 2)

    def test_known_legacy_presets_are_versioned_and_custom_prompt_is_verbatim(self):
        # Published Codex coordinator instructions from v0.4.0.
        old_prompt = (
            'Coordinate the current task. Establish the goal, constraints and acceptance criteria, '
            'then arrange work according to difficulty and dependencies. Complete simple tasks '
            'directly; delegate independent work when it provides a clear benefit, with inputs, '
            'scope, deliverables and acceptance criteria. Track important decisions and progress, '
            'integrate results and inspect the evidence. When handing off, record completed work, '
            'open issues, relevant files and next steps. Select executors from configured roles and'
            ' avoid duplicate exploration or unproductive orchestration.'
        )
        role = {'model': 'm', 'effort': 'low', 'description': 'd'}
        with patch.object(hosts, 'CURRENT', 'claude'):
            claude_prompt = core.presets('zh')['coordinator']['instructions']
        custom_prompt = old_prompt + '\n '
        core.save(Path(os.environ['CODEX_HOME']) / 'crew/config.json', {
            'schema_version': 1, 'roles': {'coordinator': {**role, 'instructions': custom_prompt}},
        })
        core.save(self.project / '.crew/config.json', {
            'schema_version': 1,
            'roles': {'coordinator': {**role, 'instructions': old_prompt,
                      'hosts': {'claude': {**role, 'instructions': claude_prompt}}}},
        })
        preview = self.call('workspace.migrate')
        applied = self.call('workspace.migrate', apply=True)
        for key in ('counts', 'source_digest', 'unclaimed_scopes'):
            self.assertEqual(applied[key], preview[key])
        for host, expected, language, reference in (
            ('codex', old_prompt, 'en', 'v0.4.0'),
            ('claude', claude_prompt, 'zh', 'v0.5.1'),
        ):
            with self.subTest(host=host):
                entry = next(entry for entry in self.call('workspace.history', kind='role', host=host)['items']
                             if entry['payload']['scope'] == 'project')
                prompt = self.call('role.prompt', role_id=entry['target_id'])
                digest = hashlib.sha256(expected.encode()).hexdigest()
                self.assertEqual(entry['payload']['preset_template'],
                                 {'language': language, 'reference': reference, 'sha256': digest})
                self.assertEqual(prompt['template_version'], digest)
                self.assertEqual(prompt['default_prompt'], expected)
                self.assertEqual(prompt['overlay'], '')
                self.assertEqual(prompt['effective'], expected)

        # Remove the project override and confirm the custom coordinator text
        # becomes effective as written, including its trailing whitespace.
        (self.project / '.crew/config.json').unlink()
        self.call('workspace.migrate', apply=True)
        entry = next(entry for entry in self.call('workspace.history', kind='role', host='codex')['items']
                     if entry['present'])
        self.assertNotIn('preset_template', entry['payload'])
        prompt = self.call('role.prompt', role_id=entry['target_id'])
        self.assertEqual(prompt['default_prompt'], '')
        self.assertEqual(prompt['overlay'], custom_prompt)
        self.assertEqual(prompt['effective'], custom_prompt)
        self.assertTrue(self.call('workspace.migrate', apply=True)['unchanged'])

    def test_git_worktree_receipts_use_exact_checkout_and_keep_legacy_db_readable(self):
        def git(directory, *args):
            env = {key: value for key, value in os.environ.items() if not key.startswith('GIT_')}
            subprocess.run(['git', '-C', str(directory), *args], check=True, capture_output=True, env=env)

        main = self.root / 'main'
        main.mkdir()
        git(main, 'init')
        git(main, '-c', 'user.name=Crew Test', '-c', 'user.email=crew@example.invalid',
            '-c', 'commit.gpgsign=false', 'commit', '--allow-empty', '-m', 'initial')
        linked = self.root / 'linked checkout'
        git(main, 'worktree', 'add', '--detach', str(linked))
        reused = self.root / 'reused checkout'
        git(main, 'worktree', 'add', '--detach', str(reused))
        # Git still lists this path, but its current worktree no longer shares
        # the common directory with main.
        (reused / '.git').unlink()
        git(reused, 'init')
        other = self.root / 'other'
        other.mkdir()
        project_id = self.ws.call('project.register', {'path': str(linked)})['project_id']

        def call(command, **params):
            return self.call(command, project_id=project_id, **params)

        old, task_id = self.old_task(project=linked)
        other_store, _ = self.old_task(project=reused, sid='unrelated')
        event = {'hook_event_name': 'PostCompact', 'trigger': 'auto', 'session_id': 'session-a'}
        with patch.object(hosts, 'CURRENT', 'codex'):
            for path in (main, linked, linked, reused, other):
                core.record(event, path)
            codex_paths = [core.receipt_path(path) for path in (main, linked)]
        with patch.object(hosts, 'CURRENT', 'claude'):
            core.record(event, linked)
            claude_path = core.receipt_path(linked)

        preview = call('workspace.migrate')
        self.assertEqual(preview['counts'], {'compaction': 3, 'receipt': 4, 'session': 1, 'task': 1})
        self.assertEqual(preview['unclaimed_scopes']['codex'], [other_store.scope_id])
        self.assertEqual(call('workspace.history')['items'], [])
        old_bytes = old.path.read_bytes()
        applied = call('workspace.migrate', apply=True)
        for key in ('counts', 'source_digest', 'unclaimed_scopes'):
            self.assertEqual(applied[key], preview[key])
        rows = call('workspace.history', kind='compaction')['items']
        self.assertEqual({(row['host'], row['source']): row['payload']['auto'] for row in rows},
                         {('codex', str(codex_paths[0])): 1, ('codex', str(codex_paths[1])): 2,
                          ('claude', str(claude_path)): 1})
        receipts = call('workspace.history', kind='receipt')['items']
        self.assertEqual(len({row['source_key'] for row in receipts}), 4)
        self.assertEqual({row['source'] for row in receipts}, {str(path) for path in (*codex_paths, claude_path)})
        self.assertEqual(call('workspace.history', kind='task')['items'][0]['legacy_key'], task_id)
        backup = Path(applied['backup_path'])
        for name, path in [(f'codex-receipts-{codex_paths[0].name}', codex_paths[0]),
                           ('codex-receipts.json', codex_paths[1]), ('claude-receipts.json', claude_path)]:
            self.assertEqual((backup / name).read_bytes(), path.read_bytes())
        with closing(sqlite3.connect(backup / 'codex.sqlite3')) as db:
            self.assertEqual(db.execute('PRAGMA quick_check').fetchone()[0], 'ok')
            self.assertIn(task_id, {row[0] for row in db.execute('SELECT task_id FROM tasks')})

        repeated = call('workspace.migrate', apply=True)
        self.assertTrue(repeated['unchanged'])
        self.assertEqual(repeated['backup_path'], applied['backup_path'])
        self.assertEqual(call('workspace.history', kind='receipt')['items'], receipts)
        with patch.object(hosts, 'CURRENT', 'codex'):
            core.record(event, main)
        with self.assertRaises(WorkspaceError) as error:
            call('workspace.activate')
        self.assertEqual(error.exception.code, 'MIGRATION_SOURCE_CHANGED')
        self.assertEqual(call('workspace.history', kind='receipt')['items'], receipts)
        self.assertEqual(call('workspace.migrate', apply=True)['counts']['receipt'], 5)
        self.assertEqual(call('workspace.activate')['mode'], 'workspace')
        self.assertEqual(call('workspace.rollback')['mode'], 'legacy')
        self.assertEqual(old.path.read_bytes(), old_bytes)
        self.assertEqual(old.read(task_id)['state']['summary'], '进度')
        (linked / '.git').unlink()
        git(linked, 'init')
        with self.assertRaises(WorkspaceError) as error:
            call('workspace.migrate')
        self.assertEqual(error.exception.code, 'MIGRATION_SOURCE_INVALID')

    def test_activation_detects_drift_and_preserves_project_history(self):
        store, old_id = self.old_task()
        self.call('workspace.migrate', apply=True)
        version = store.read(old_id)['version']
        store.patch(old_id,version,{'summary':'new milestone'})
        with self.assertRaisesRegex(WorkspaceError, 'sources changed'):
            self.call('workspace.activate')
        self.call('workspace.migrate', apply=True)
        status = self.call('workspace.activate')
        self.assertEqual(status['mode'],'workspace')
        self.assertTrue(workspace_active(self.project))
        created = self.call('task.create', title='新工作区独有的任务')
        rollback = self.call('workspace.rollback')
        self.assertEqual(rollback['mode'], 'legacy')
        self.assertFalse(workspace_active(self.project))
        root = Path(rollback['rollback_path'])
        events = json.loads((root/'workspace-events.json').read_text(encoding='utf-8'))
        self.assertIn(created['task_id'], [r['task_id'] for r in events['events']])
        with closing(sqlite3.connect(root/'workspace.sqlite3')) as saved:
            self.assertTrue(saved.execute('SELECT 1 FROM tasks WHERE task_id=?',(created['task_id'],)).fetchone())
        self.assertEqual(store.read(old_id)['state']['summary'], 'new milestone')
        self.assertEqual(self.call('workspace.rollback')['rollback_path'], str(root))

    def test_other_project_is_pending_and_trashed_state_is_retained(self):
        store, old_id = self.old_task()
        other_root = self.root/'other'
        other_root.mkdir()
        other, other_id = self.old_task(project=other_root)
        store.delete(old_id)
        plan = self.call('workspace.migrate',apply=True)
        self.assertIn(other.scope_id,plan['unclaimed_scopes']['codex'])
        history = self.call('workspace.history',kind='task')['items']
        self.assertEqual([r['legacy_key'] for r in history],[old_id])
        self.assertNotIn(other_id, {r['target_id'] for r in history})
        self.assertEqual(self.call('task.get',task_id=history[0]['target_id'])['phase'],'trashed')
        self.assertEqual(self.call('task.list')['items'],[])

    def test_import_old_custom_goal_shape_and_workflow_snapshot(self):
        store, old_id = self.old_task()
        store.patch(old_id, store.read(old_id)['version'], {'summary': ['first', 'second'], 'goal': ['one', 'two']})
        store.decision_put('format', 'stable', scope='project')
        store.decision_put('retired', 'remove', scope='global')
        store.decision_delete('retired', scope='global', expected_version=1)
        with closing(sqlite3.connect(store.path)) as legacy:
            legacy.execute('CREATE TABLE workflows(task_id TEXT PRIMARY KEY, version INTEGER, data TEXT)')
            legacy.execute('INSERT INTO workflows VALUES(?,1,?)',
                           (old_id, json.dumps({'phase':'implementing', 'resources':{'resource':{'status':'open'}}})))
            legacy.commit()
        self.call('workspace.migrate', apply=True)
        row = self.call('workspace.history', kind='task')['items'][0]
        target = row['target_id']
        task = self.call('task.get', task_id=target)
        self.assertEqual(task['phase'], 'needs_reconcile')
        self.assertEqual(task['goal'], 'one\ntwo')
        self.assertEqual(task['summary'], 'first\nsecond')
        decisions = self.call('workspace.history', kind='decision')['items']
        self.assertEqual({r['payload']['key']:r['payload']['deleted'] for r in decisions}, {'format':0,'retired':1})
        with closing(sqlite3.connect(store.path)) as legacy:
            legacy.execute("UPDATE workflows SET data=?,version=2", (json.dumps({'phase':'completed'}),))
            legacy.commit()
        self.call('workspace.migrate', apply=True)
        self.assertEqual(self.call('task.get',task_id=target)['phase'], 'completed')
        ledger = self.call('workspace.history', task_id=target)['items']
        self.assertEqual({r['kind'] for r in ledger}, {'task','session','workflow'})

    def test_source_and_destination_edit_conflict_rolls_back_import(self):
        store, old_id = self.old_task()
        original = self.call('workspace.migrate', apply=True)
        target = self.call('workspace.history',kind='task')['items'][0]['target_id']
        with closing(sqlite3.connect(self.ws.path)) as db:
            db.execute("UPDATE tasks SET title='workspace edit',revision=revision+1 WHERE task_id=?", (target,))
            db.commit()
        store.patch(old_id,store.read(old_id)['version'], {'summary':'source edit'})
        with self.assertRaises(WorkspaceError) as error:
            self.call('workspace.migrate',apply=True)
        self.assertEqual(error.exception.code,'MIGRATION_TARGET_CHANGED')
        self.assertEqual(self.call('workspace.status')['source_digest'], original['source_digest'])
        self.assertEqual(self.call('task.get',task_id=target)['title'],'workspace edit')

    def test_cross_project_global_role_preserves_identity_on_source_edit(self):
        path = Path(os.environ['CODEX_HOME'])/'crew/config.json'
        role = {'instructions':'v1', 'description':'d', 'effort':'low','model':'example'}
        core.save(path, {'schema_version':1,'roles':{'test':role}})
        second = self.root/'second'
        second.mkdir()
        project2 = self.ws.call('project.register',{'path':str(second)})['project_id']
        for project in (self.project_id,project2):
            self.ws.call('workspace.migrate',{'project_id':project,'apply':True})
        role_id = self.call('role.list')['items'][0]['role_id']
        self.assertEqual(self.ws.call('role.list',{'project_id':project2})['items'][0]['role_id'],role_id)
        core.save(path, {'schema_version':1,'roles':{'test':{**role,'instructions':'v2'}}})
        for project in (self.project_id,project2):
            self.ws.call('workspace.migrate',{'project_id':project,'apply':True})
            self.assertEqual(self.ws.call('role.prompt',{'project_id':project,'role_id':role_id})['effective'],'v2')

    def test_known_native_session_rebinds_and_old_counter_stays_separate(self):
        # Migration discovers an installation on PATH without invoking the host.
        executable = self.root / 'bin' / ('codex.exe' if os.name == 'nt' else 'codex')
        executable.parent.mkdir()
        shutil.copy2(sys.executable, executable)
        home = Path(os.environ['CODEX_HOME'])
        home.mkdir()
        role = {'description':'d', 'model':'m','effort':'low','instructions':'p'}
        core.save(self.project/'.crew/config.json',{'schema_version':1,'roles':{'implementer':role}})
        store, old_id = self.old_task(sid='worker-123')
        with closing(sqlite3.connect(store.path)) as old:
            old.execute('CREATE TABLE workflows(task_id TEXT PRIMARY KEY,version INTEGER,data TEXT)')
            old.execute('INSERT INTO workflows VALUES(?,1,?)',(old_id,json.dumps({
                'phase':'needs_review','delivery':{'role':'implementer','agent_id':'worker-123'}})))
            old.commit()
        with patch.object(hosts,'CURRENT','codex'):
            core.record({'hook_event_name':'PostCompact','trigger':'auto','session_id':'worker-123'},self.project)
        with patch.dict(os.environ,{'PATH':str(executable.parent)+os.pathsep+os.environ['PATH']}):
            self.call('workspace.migrate',apply=True)
        with closing(sqlite3.connect(self.ws.path)) as db:
            db.row_factory=sqlite3.Row
            session = db.execute('SELECT session_id FROM session_links WHERE project_id=?',(self.project_id,)).fetchone()
            self.assertIsNotNone(session)
            info=legacy_compactions(db,self.project_id,session[0])
            self.assertEqual(info['auto'],1)
            self.assertEqual(db.execute('SELECT count(*) FROM compactions').fetchone()[0],0)

    def test_missing_backup_restored_from_matched_source(self):
        self.old_task()
        imported=self.call('workspace.migrate',apply=True)
        (Path(imported['backup_path'])/'codex.sqlite3').unlink()
        with self.assertRaises(WorkspaceError) as error:
            self.call('workspace.activate')
        self.assertEqual(error.exception.code,'BACKUP_INVALID')
        fresh=self.call('workspace.migrate',apply=True)
        self.assertNotEqual(fresh['backup_path'],imported['backup_path'])
        self.assertEqual(self.call('workspace.activate')['mode'],'workspace')

    def test_lightweight_legacy_detection_is_project_scoped(self):
        other=self.root/'another'
        other.mkdir()
        with closing(sqlite3.connect(self.ws.path)) as db:
            self.old_task(project=other)
            self.assertFalse(has_legacy_project(db,self.project_id))
            self.old_task(project=self.project)
            self.assertTrue(has_legacy_project(db,self.project_id))

    def context_cli(self, action, *arguments, host='codex', success=True):
        cli = Path(__file__).resolve().parents[1] / 'bin/crew'
        completed = subprocess.run([sys.executable, str(cli), '--lang', 'en', '--host', host,
                                    'context', action, '--project', str(self.project), *arguments],
                                   cwd=self.project, capture_output=True, encoding='utf-8')
        self.assertEqual(completed.returncode, 0 if success else 2, completed.stdout + completed.stderr)
        return json.loads(completed.stdout)

    def test_legacy_cli_reads_original_field_revisions_and_removed_keys(self):
        store, old = self.old_task()
        store.patch(old, store.read(old)['version'], {'decisions':None, 'progress':['tested']})
        full = self.context_cli('read', '--task', old)
        deltas = {since: self.context_cli('read', '--task', old, '--since', str(since))
                  for since in range(full['version'] + 1)}
        self.assertIn('decisions', deltas[full['version'] - 1]['removed'])
        future = self.context_cli('read','--task',old,'--since','9999',success=False)
        self.call('workspace.migrate', apply=True)
        self.call('workspace.activate')
        self.assertEqual(self.context_cli('read','--task',old), full)
        for since, expected in deltas.items():
            self.assertEqual(self.context_cli('read','--task',old,'--since',str(since)),expected)
        self.assertEqual(self.context_cli('read','--task',old,'--since','9999',success=False),future)
        err = self.context_cli('read','--task',old,'--since','-1',success=False)
        self.assertIn('nonnegative',err['message'])

    def test_legacy_cli_list_and_decisions_match_old_scope_and_lifecycle(self):
        store, archived = self.old_task()
        _, trashed = self.old_task(sid='trashed-session')
        _, active = self.old_task(sid='active-session')
        self.old_task('claude',sid='different-host')
        store.open_session('codex','second-link',task_id=active)
        store.archive(archived)
        store.delete(trashed)
        store.decision_put('duplicate','project value')
        store.decision_put('duplicate','global value',scope='global')
        store.decision_put('gone','private old value')
        store.decision_delete('gone',expected_version=1)
        cases = [('list',), ('list','--include-archived'), ('decisions',),
                 ('decisions','--include-deleted'), ('decisions','--scope','global','--include-deleted')]
        expected = {case:self.context_cli(*case) for case in cases}
        self.call('workspace.migrate',apply=True)
        self.call('workspace.activate')
        for case in cases:
            self.assertEqual(self.context_cli(*case),expected[case])
        self.assertNotIn('private old value',json.dumps(expected[('decisions','--include-deleted')]))
        errors = self.context_cli('read','--task',trashed,success=False)
        self.assertEqual(errors['error_type'],'DeletedTaskError')
        wrong = self.context_cli('read','--task',active,host='claude',success=False)
        self.assertEqual(wrong['error_type'],'NotFoundError')

    def test_changed_workspace_task_never_uses_legacy_field_versions(self):
        store, old = self.old_task()
        original=store.read(old)
        self.call('workspace.migrate',apply=True)
        self.call('workspace.activate')
        row=self.call('workspace.history',kind='task')['items'][0]
        target=row['target_id']
        task=self.call('task.get',task_id=target)
        self.call('task.policy',task_id=target,expected_version=task['revision'],context={'progress':'new state'})
        for opts in [(),('--since',str(original['version']))]:
            err=self.context_cli('read','--task',old,*opts,success=False)
            self.assertIn('workspace task has changed',err['message'])
            self.assertIn(target,err['message'])
            self.assertNotIn('changes',err)
        listing=self.context_cli('list')
        self.assertEqual(listing[0]['task_id'],old)
        self.assertTrue(listing[0]['snapshot_only'])
        self.assertEqual(listing[0]['workspace_task_id'],target)
        history=self.call('workspace.history',task_id=target,kind='task')['items'][0]
        self.assertEqual(history['payload']['state'],original['state'])
        self.assertEqual(self.call('task.get',task_id=target)['context']['progress'],'new state')

    def test_empty_activation_is_project_scoped(self):
        self.assertEqual(self.call('workspace.activate')['mode'], 'workspace')
        other = self.root/'other'
        other.mkdir()
        key = self.ws.call('project.register', {'path':str(other)})['project_id']
        self.assertEqual(self.ws.call('workspace.status', {'project_id':key})['mode'],'legacy')

    def test_bad_source_does_not_activate_or_mutate_legacy(self):
        path = self.project/'.crew/config.json'
        core.atomic(path, 'broken')
        with self.assertRaises(WorkspaceError):
            self.call('workspace.migrate', apply=True)
        self.assertEqual(path.read_text(encoding='utf-8'),'broken')
        self.assertEqual(self.call('workspace.status')['mode'],'legacy')


if __name__ == '__main__':
    unittest.main()

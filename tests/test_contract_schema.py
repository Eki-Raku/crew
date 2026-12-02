from concurrent.futures import ThreadPoolExecutor
from contextlib import closing
import hashlib
import json
import os
from pathlib import Path
import sqlite3
import subprocess
import sys
import tempfile
import threading
import unittest
from unittest.mock import patch

from crew import catalog, task_engine, workspace_upgrade
from crew.workspace import Workspace, workspace_selected
from crew.workspace_base import WorkspaceError


ROOT = Path(__file__).resolve().parents[1]
FROZEN = Path(__file__).with_name('fixtures') / 'workspace_v1.sql'


def seed_v1(path):
    with closing(sqlite3.connect(path)) as db:
        db.row_factory = sqlite3.Row
        db.execute('PRAGMA foreign_keys=ON')
        db.execute('PRAGMA journal_mode=WAL')
        db.executescript(FROZEN.read_text(encoding='utf-8'))
        pid = catalog.handle(db, 'project.register', {'path': str(path.parent)})['project_id']
        rid = catalog.handle(db, 'role.create', dict(project_id=pid, group='execution'))['role_id']
        tid = task_engine.handle(db, 'task.create', dict(project_id=pid, title='v1 task'))['task_id']
        db.execute("INSERT INTO runtimes(installation_id,adapter,path) VALUES('i','codex','old')")
        db.execute("INSERT INTO sessions VALUES('s','i','native',?,'idle','old')", (str(path.parent),))
        db.execute("INSERT INTO session_links VALUES(?,?,?,'s')", (pid, tid, rid))
        db.execute("INSERT INTO runtime_openings VALUES('s','open-ticket','opened','old')")
        for ticket in ('one', 'two'):
            db.execute("""INSERT INTO runtime_starts(start_id,project_id,task_id,role_id,installation_id,
                       session_id,request_id,workdir,state,created_at) VALUES(?,?,?,?,'i','s',?,?,'bound','old')""",
                       (ticket, pid, tid, rid, ticket, str(path.parent)))
        db.execute("""INSERT INTO attempts(attempt_id,task_id,role_id,session_id,stage,status,role_name,
                   route_json,prompt_json,scope_json,policy_revision,created_at,updated_at)
                   VALUES('launch',?,?,'s','implementation','running','r','{}','{}','{}',1,'old','old')""", (tid, rid))
        db.execute("INSERT INTO runtime_launches VALUES('launch','s','running','old','old',NULL,NULL,?,NULL)",
                   (json.dumps({'worker_pid': os.getpid()}),))
        db.execute("INSERT INTO workspace_cutovers VALUES(?,'workspace','','','',NULL,NULL,NULL)", (pid,))
        db.execute("INSERT INTO workspace_requests VALUES(?,'request','fingerprint','{}')", (pid,))
        db.commit()


def structure(path):
    with closing(sqlite3.connect(path)) as db:
        return db.execute('SELECT type,name,sql FROM sqlite_master ORDER BY type,name').fetchall()


class SchemaContract(unittest.TestCase):
    def setUp(self):
        temp = tempfile.TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        self.path = Path(temp.name).resolve() / 'workspace.sqlite3'
        seed_v1(self.path)

    def test_contract_preserve_pending_and_match_fresh_schema(self):
        with self.assertRaisesRegex(WorkspaceError, 'crew workspace upgrade'):
            Workspace(self.path)
        fresh = Workspace(self.path.with_name('fresh'))
        result = Workspace.upgrade(self.path)
        self.assertEqual({r['ticket_id'] for r in result['pending']}, {'one', 'two', 'open-ticket', 'launch'})
        self.assertEqual(structure(self.path), structure(fresh.path))
        self.assertFalse(Workspace.upgrade(self.path)['upgraded'])
        with closing(sqlite3.connect(self.path)) as db:
            self.assertEqual(db.execute('PRAGMA foreign_key_check').fetchall(), [])
            self.assertEqual(db.execute('SELECT state,session_id,finished_at,prompt FROM runtime_starts').fetchall(),
                             [('bound', 's', None, None)] * 2)
            self.assertEqual(db.execute('SELECT fingerprint,result FROM workspace_requests').fetchone(),
                             ('fingerprint', '{}'))
            self.assertEqual(json.loads(db.execute('SELECT packet FROM runtime_launches').fetchone()[0]),
                             {'worker_pid': os.getpid()})
            db.execute("DELETE FROM runtime_openings")
            db.execute("INSERT INTO runtime_openings VALUES('s','compatible','opened','now')")

    def test_contract_replay_preserves_v1_request_cache(self):
        with closing(sqlite3.connect(self.path)) as db:
            pid, tid, rid, sid = db.execute('SELECT * FROM session_links').fetchone()
            db.execute('DELETE FROM runtime_launches')
            requests = []
            for command, result in [('session.start', {'start_id': 'one'}),
                                    ('session.open', {'session_id': sid, 'action': 'focus'}),
                                    ('task.dispatch', {'attempt_id': 'launch'})]:
                args = dict(project_id=pid, task_id=tid, role_id=rid, execute=True, request_id=command)
                fingerprint = hashlib.sha256(json.dumps([command, args], sort_keys=True).encode()).hexdigest()
                db.execute('INSERT INTO workspace_requests VALUES(?,?,?,?)',
                           (pid, command, fingerprint, json.dumps(result)))
                requests.append((command, args))
            before = db.execute('SELECT * FROM workspace_requests ORDER BY request_id').fetchall()
            db.commit()
        Workspace.upgrade(self.path)
        ws = Workspace(self.path)
        with patch('crew.runtime._background') as spawned, patch('crew.runtime.open_session') as opened:
            for command, args in requests:
                result = ws.call(command, args)
                if command == 'session.open':
                    self.assertEqual((result['state'], result['session_id']), ('unknown', sid))
                if command == 'task.dispatch':
                    self.assertEqual(result['launch']['state'], 'unknown')
                with self.assertRaises(WorkspaceError) as conflict:
                    ws.call(command, dict(args, reason='changed'))
                self.assertEqual(conflict.exception.code, 'REQUEST_CONFLICT')
            spawned.assert_not_called()
            opened.assert_not_called()
        with closing(sqlite3.connect(self.path)) as db:
            self.assertEqual(db.execute('SELECT * FROM workspace_requests ORDER BY request_id').fetchall(), before)

    def test_contract_worker_must_match_entire_ticket_invocation(self):
        script = self.path.parent / 'old' / 'crew' / 'runtime.py'
        script.parent.mkdir(parents=True)
        script.write_text("import sys, time\nsys.stdout.buffer.write(b'ready\\n')\nsys.stdout.buffer.flush()\ntime.sleep(30)\n", encoding='utf-8')
        for action, ticket in [('open', 'open-ticket'), ('dispatch', 'launch'), ('start', 'one')]:
            with self.subTest(action=action), subprocess.Popen(
                [sys.executable, str(script), action, str(self.path), ticket], stdout=subprocess.PIPE
            ) as worker:
                try:
                    self.assertEqual(worker.stdout.readline(), b'ready\n')
                    with self.assertRaises(WorkspaceError) as error:
                        Workspace.upgrade(self.path)
                    self.assertEqual(error.exception.code, 'WORKSPACE_RUNTIME_BUSY')
                    self.assertTrue(str(error.exception).endswith(': ' + ticket))
                finally:
                    worker.kill()
        self.assertTrue(Workspace.upgrade(self.path)['upgraded'])

    def test_contract_competing_upgrades_and_open(self):
        entered, proceed = threading.Event(), threading.Event()
        original = workspace_upgrade.install

        def held_install(db):
            entered.set()
            self.assertTrue(proceed.wait(3))
            original(db)

        with patch.object(workspace_upgrade, 'install', held_install), ThreadPoolExecutor(3) as pool:
            first = pool.submit(Workspace.upgrade, self.path)
            self.assertTrue(entered.wait(3))
            second = pool.submit(Workspace.upgrade, self.path)
            opener = pool.submit(Workspace, self.path)
            proceed.set()
            self.assertTrue(first.result()['upgraded'])
            self.assertFalse(second.result()['upgraded'])
            self.assertEqual(opener.result().path, self.path)

    def test_contract_process_death_at_three_commit_boundaries(self):
        original = structure(self.path)
        for point in ('middle', 'version', 'committed'):
            with self.subTest(point=point):
                code = """
import os, sqlite3, sys
from unittest.mock import patch
from crew.workspace import Workspace
connect = sqlite3.connect
class Interrupted(sqlite3.Connection):
    def execute(self, sql, *args):
        result = super().execute(sql, *args)
        if ((sys.argv[2] == 'middle' and 'ADD COLUMN wake_gen' in sql)
                or (sys.argv[2] == 'version' and sql == 'PRAGMA user_version=2')):
            os._exit(71)
        return result
    def commit(self):
        super().commit()
        if sys.argv[2] == 'committed':
            os._exit(71)
with patch('sqlite3.connect', lambda *a, **kw: connect(*a, factory=Interrupted, **kw)):
    Workspace.upgrade(sys.argv[1])
"""
                p = subprocess.run([sys.executable, '-c', code, str(self.path), point], cwd=ROOT, timeout=10)
                self.assertEqual(p.returncode, 71)
                with closing(sqlite3.connect(self.path)) as db:
                    self.assertEqual(db.execute('PRAGMA user_version').fetchone()[0], 2 if point == 'committed' else 1)
                    self.assertFalse(db.execute('PRAGMA foreign_key_check').fetchall())
                if point != 'committed':
                    self.assertEqual(structure(self.path), original)
        self.assertFalse(Workspace.upgrade(self.path)['upgraded'])

    def test_contract_foreign_key_failure_rolls_back_all_ddl(self):
        before = structure(self.path)
        with closing(sqlite3.connect(self.path)) as db:
            db.execute("UPDATE runtime_starts SET session_id='missing' WHERE start_id='one'")
            db.commit()
        with self.assertRaisesRegex(WorkspaceError, 'foreign key'):
            Workspace.upgrade(self.path)
        self.assertEqual(structure(self.path), before)
        with closing(sqlite3.connect(self.path)) as db:
            self.assertEqual(db.execute('PRAGMA user_version').fetchone(), (1,))
            self.assertEqual(db.execute("SELECT session_id FROM runtime_starts WHERE start_id='one'").fetchone(),
                             ('missing',))

    def test_contract_unversioned_user_table_is_preserved(self):
        with closing(sqlite3.connect(self.path)) as db:
            db.execute('PRAGMA user_version=0')
        before = structure(self.path)
        for fn in (lambda: workspace_selected(self.path.parent, db_path=self.path),
                   lambda: Workspace(self.path), lambda: Workspace.upgrade(self.path)):
            with self.assertRaises(WorkspaceError) as error:
                fn()
            self.assertEqual(error.exception.code, 'UNSUPPORTED_SCHEMA')
        self.assertEqual(structure(self.path), before)

    def test_contract_cli_upgrade_is_database_scoped(self):
        def run(*args):
            p = subprocess.run([sys.executable, str(ROOT / 'bin/crew'), *args], cwd=ROOT,
                               env=dict(os.environ, CREW_WORKSPACE_HOME=str(self.path.parent)),
                               capture_output=True, encoding='utf-8', timeout=5)
            return json.loads(p.stdout)
        for args in [('project', 'list'), ('role', 'list', '--project', str(self.path.parent))]:
            error = run(*args)['error']
            self.assertEqual(error['code'], 'SCHEMA_UPGRADE_REQUIRED')
            self.assertIn('crew workspace upgrade', error['message'])
        self.assertTrue(run('workspace', 'upgrade', '--project-id', 'absent')['upgraded'])

from contextlib import closing
import json
import os
from pathlib import Path
import sqlite3
import subprocess
import sys
import tempfile
import time
import unittest
from unittest.mock import patch

from crew import core
from crew.workspace import Workspace
from test_contract_schema import ROOT, seed_v1
import test_workspace_tasks as task_fixture


class HookCLIContract(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.root = Path(tmp.name).resolve()
        home = patch.dict(os.environ, {'CODEX_HOME': str(self.root / 'codex'),
                                       'CLAUDE_CONFIG_DIR': str(self.root / 'claude')})
        home.start()
        self.addCleanup(home.stop)
        self.path = self.root / 'workspace.sqlite3'
        self.event = dict(hook_event_name='PreToolUse', tool_name='apply_patch', cwd=str(self.root),
                          session_id='native', tool_input={'patch': '*** Begin Patch\n*** Add File: src/a\n+x\n*** End Patch'})

    def hook(self, payload=None, inject='', **env):
        # Isolated interpreter startup hook injects failures in the real CLI process.
        injection = self.root / 'instrument'
        injection.mkdir(exist_ok=True)
        (injection / 'sitecustomize.py').write_text(inject, encoding='utf-8')
        environment = dict(os.environ, PYTHONDONTWRITEBYTECODE='1',
                           PYTHONPATH=os.pathsep.join(map(str, (injection, ROOT))), CREW_HOST='codex',
                           CREW_WORKSPACE_HOME=str(self.path.parent), CREW_ATTEMPT_ID='', CREW_INSTALLATION_ID='',
                           CREW_DATA_HOME=str(self.root / 'context'))
        environment.update(env)
        start = time.monotonic()
        p = subprocess.run([sys.executable, str(ROOT / 'bin/crew'), 'hook', 'receive'],
                           input=json.dumps(self.event) if payload is None else payload, env=environment,
                           cwd=self.root, capture_output=True, encoding='utf-8', timeout=5)
        self.assertLess(time.monotonic() - start, 5)
        self.assertEqual(p.returncode, 0, p.stderr)
        self.assertNotIn('Error in sitecustomize', p.stderr)
        return json.loads(p.stdout)

    def deny(self, code=None, **kwargs):
        decision = self.hook(**kwargs)['hookSpecificOutput']
        self.assertEqual(decision['hookEventName'], 'PreToolUse')
        self.assertEqual(decision['permissionDecision'], 'deny')
        self.assertTrue(decision['permissionDecisionReason'])
        if code:
            self.assertIn(code, decision['permissionDecisionReason'])

    def test_contract_hook_upgrade_window(self):
        seed_v1(self.path)
        with core.lock(self.path):
            self.deny('crew workspace upgrade')
        with closing(sqlite3.connect(self.path)) as db:
            db.execute('BEGIN IMMEDIATE')
            db.execute('ALTER TABLE sessions ADD COLUMN workdir_identity TEXT')
            db.execute('PRAGMA user_version=2')
            self.deny('SCHEMA_UPGRADE_REQUIRED')
            db.rollback()
        Workspace.upgrade(self.path)
        self.assertEqual(self.hook(), {})  # Known session, no assigned attempt.
        with closing(sqlite3.connect(self.path)) as db:
            db.execute('PRAGMA user_version=73')
        self.deny('UNSUPPORTED_SCHEMA')

    def test_contract_v1_incomplete_ownership_evidence(self):
        seed_v1(self.path)
        with closing(sqlite3.connect(self.path)) as db:
            db.execute('DELETE FROM workspace_cutovers')
            db.commit()
            self.deny('SCHEMA_UPGRADE_REQUIRED')
            db.execute('DROP TABLE workspace_cutovers')
        self.deny('SCHEMA_UPGRADE_REQUIRED')

    def active_assignment(self):
        fixture = task_fixture.WorkspaceTasks()
        fixture.setUp()
        self.addCleanup(fixture.doCleanups)
        worker = fixture.start(fixture.impl)
        fixture.call("compact", worker, trigger="auto", source_event_key="require-recovery")
        self.path = fixture.ws.path.with_name('workspace.sqlite3')
        fixture.ws.path.rename(self.path)
        fixture.ws.path = self.path
        with closing(sqlite3.connect(self.path)) as db:
            db.execute("INSERT INTO workspace_cutovers VALUES(?,'workspace','','','',NULL,NULL,NULL)", (fixture.pid,))
            db.commit()
        self.event.update(cwd=str(fixture.root), session_id='impl-native')
        return fixture, worker

    def test_contract_hook_route_version_rules_commit_and_deadline(self):
        fixture, worker = self.active_assignment()
        commit_error = """
import sqlite3
connect = sqlite3.connect
class Broken(sqlite3.Connection):
    def commit(self):
        if self.total_changes:
            raise sqlite3.OperationalError('injected commit failure')
        super().commit()
sqlite3.connect = lambda *a, **kw: connect(*a, factory=Broken, **kw)
"""
        for stage, fault, reason in [
            ('route', "from crew import catalog\ndef bad(*a, **k): raise OSError('route')\ncatalog._scope=bad", 'STORAGE_ERROR'),
            ('version', "from crew import workspace\ndef bad(*a): raise OSError('version')\nworkspace._version=bad", 'STORAGE_ERROR'),
            ('connect', "from crew import workspace\ndef bad(*a, **k): raise OSError('connect')\nworkspace._connect=bad", 'STORAGE_ERROR'),
            ('rules', "from crew import task_engine\ndef bad(*a): raise OSError('rules')\ntask_engine.rules=bad", 'project rules'),
            ('commit', commit_error, 'STORAGE_ERROR'),
            ('outer timer', "import time\nfrom crew import catalog\ncatalog._scope=lambda *a, **kw: time.sleep(8)", 'HOOK_TIMEOUT'),
        ]:
            with self.subTest(stage=stage):
                self.deny(reason, inject=fault)
        with closing(sqlite3.connect(self.path)) as db:
            self.assertEqual(db.execute("SELECT COUNT(*) FROM events WHERE type='recovery.offered'").fetchone()[0], 0)

    def test_contract_hook_lock_only_required_for_receipts(self):
        fixture, worker = self.active_assignment()
        with closing(sqlite3.connect(self.path)) as db:
            db.execute('BEGIN IMMEDIATE')
            self.deny('DATABASE_BUSY')
            out = dict(self.event, tool_input={'patch': self.event['tool_input']['patch'].replace('src/a', 'elsewhere')})
            self.deny('allowed paths', payload=json.dumps(out))
            db.rollback()
            self.assertIn('additionalContext', self.hook()['hookSpecificOutput'])
            db.execute('BEGIN IMMEDIATE')
            self.assertEqual(self.hook(), {})
            db.rollback()

    def test_contract_hook_rechecks_policy_before_writing(self):
        fixture, worker = self.active_assignment()
        # A competing process can take the write lock during rule observation.
        # Its commit invalidates the pending recovery offer.
        change = """
from contextlib import closing
import sqlite3
from crew import task_engine
original = task_engine.rules
def change(path, **kw):
    task_engine.rules = original
    with closing(sqlite3.connect(%r, timeout=.1)) as other, other:
        other.execute("UPDATE tasks SET phase='paused'")
    return original(path, **kw)
task_engine.rules = change
""" % str(self.path)
        self.deny('phase', inject=change)
        with closing(sqlite3.connect(self.path)) as db:
            self.assertEqual(db.execute("SELECT COUNT(*) FROM events WHERE type='recovery.offered'").fetchone()[0], 0)
            db.execute("UPDATE tasks SET phase='working'")
            db.commit()
        disable = ("INSERT INTO workspace_imports(project_id,source_key,host,source,kind,legacy_key,payload) "
                   "SELECT project_id,'settings','codex','test','config','test',"
                   """'{"scope":"project","enabled":false}' FROM projects""")
        disable_after_read = change.replace("""other.execute("UPDATE tasks SET phase='paused'")""",
                                           f'other.execute({disable!r})')
        self.assertEqual(self.hook(inject=disable_after_read), {})
        with closing(sqlite3.connect(self.path)) as db:
            self.assertEqual(db.execute("SELECT COUNT(*) FROM events WHERE type='recovery.offered'").fetchone()[0], 0)

    @unittest.skipUnless(os.name == 'nt', 'requires a native Windows Job Object and process handles')
    def test_contract_windows_timeout_reaps_nested_children(self):
        import ctypes
        from ctypes import wintypes
        seed_v1(self.path)
        pids = self.root / 'children'
        child = ("import os, sys, time, subprocess; from pathlib import Path; "
                 "p = subprocess.Popen([sys.executable, '-c', 'import time; time.sleep(30)']); "
                 f"Path({str(pids)!r}).write_text(str(os.getpid()) + ' ' + str(p.pid)); time.sleep(30)")
        inject = ("from crew import catalog\nimport sys, subprocess\ndef block(*a, **kw):\n"
                  f"    subprocess.run([sys.executable, '-c', {child!r}])\ncatalog._scope = block")
        self.deny('HOOK_TIMEOUT', inject=inject, payload=json.dumps(self.event) + '\r\n')
        kernel = ctypes.WinDLL('kernel32', use_last_error=True)
        kernel.OpenProcess.restype = wintypes.HANDLE
        for pid in map(int, pids.read_text(encoding='utf-8').split()):
            handle = kernel.OpenProcess(0x100000, False, pid)
            if handle:
                try:
                    self.assertEqual(kernel.WaitForSingleObject(wintypes.HANDLE(handle), 500), 0)
                finally:
                    kernel.CloseHandle(wintypes.HANDLE(handle))
            else:
                self.assertEqual(ctypes.get_last_error(), 87)  # PID no longer exists.

    def test_contract_legacy_simulated_unbound_and_invalid_input(self):
        self.assertEqual(self.hook(), {})
        self.assertFalse(self.path.exists())
        self.deny('STORAGE_ERROR', CREW_ATTEMPT_ID='known')
        self.assertIn('systemMessage', self.hook(payload='[bad'))
        seed_v1(self.path)
        self.assertEqual(self.hook(payload=json.dumps(dict(self.event, session_id='unbound'))), {})
        self.assertEqual(self.hook(payload=json.dumps(dict(self.event, simulated=True))), {})
        self.assertNotIn('permissionDecision', json.dumps(self.hook(
            payload=json.dumps(dict(self.event, hook_event_name='UserPromptSubmit')))))
        with closing(sqlite3.connect(self.path)) as db:
            db.execute("UPDATE workspace_cutovers SET mode='legacy'")
            db.commit()
        self.assertEqual(self.hook(), {})

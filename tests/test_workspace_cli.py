import json
from contextlib import redirect_stdout
from io import StringIO
import os
from pathlib import Path
import subprocess
import sys
import tempfile
import time
import unittest
from unittest.mock import Mock, call, patch

from crew.workspace_cli import parse_command, write_result
from crew.workspace_tui import Terminal, report


if os.name == 'posix':
    import pty
    import select


ROOT = Path(__file__).resolve().parents[1]
CLI = ROOT / 'bin' / 'crew'


class WorkspaceCommands(unittest.TestCase):
    def setUp(self):
        temp = tempfile.TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        self.path = Path(temp.name).resolve()
        self.env = dict(os.environ, HOME=str(self.path), CREW_WORKSPACE_HOME=str(self.path / 'store'),
                        CODEX_HOME=str(self.path / 'codex'), CREW_LANG='en')
        self.project = self.path / 'a'
        self.project.mkdir()

    def cli(self, *args, data=None):
        result = subprocess.run([sys.executable, str(CLI), *args], cwd=self.project, env=self.env,
                                input=data, capture_output=True, encoding='utf-8', timeout=12)
        self.assertTrue(result.stdout.strip(), result.stderr)
        return result.returncode, json.loads(result.stdout)

    def ok(self, *args, data=None):
        code, result = self.cli(*args, data=data)
        self.assertEqual(code, 0, result)
        self.assertEqual(result['ok'], True)
        self.assertEqual(result['api_version'], 1)
        return result

    def terminal(self, project_id=None, keystrokes=b'', *, lang=None):
        cmd = [sys.executable, str(CLI), 'tui']
        if project_id:
            cmd.extend(['--project-id', project_id])
        env = dict(self.env, CREW_LANG=lang) if lang else self.env
        if os.name == 'nt':
            transcript = self.path / 'terminal.txt'
            driver = Path(__file__).with_name('_windows_console.py')
            result = subprocess.run([sys._base_executable or sys.executable, str(driver),
                                     str(transcript), keystrokes.decode(), *cmd[1:]],
                                    cwd=self.project, env=env, capture_output=True, timeout=12,
                                    creationflags=subprocess.CREATE_NEW_CONSOLE)
            self.assertEqual(result.returncode, 0, result.stderr)
            return transcript.read_text(encoding='utf-8')
        master, slave = pty.openpty()
        try:
            with subprocess.Popen(cmd, cwd=self.project, env=env, stdin=slave, stdout=slave, stderr=slave) as proc:
                os.write(master, keystrokes)
                output = bytearray()
                deadline = time.monotonic() + 10
                while proc.poll() is None or select.select([master], [], [], 0)[0]:
                    if time.monotonic() >= deadline:
                        proc.kill()
                        self.fail('Terminal did not exit: ' + bytes(output[-1200:]).decode(errors='replace'))
                    if select.select([master], [], [], 0.1)[0]:
                        output.extend(os.read(master, 32768))
                self.assertEqual(proc.returncode, 0, bytes(output).decode(errors='replace'))
                return bytes(output).decode()
        finally:
            os.close(master)
            os.close(slave)

    def test_structured_input_and_unknown_arguments(self):
        result = self.cli('task', 'create', '--file', '-', data='[]')
        self.assertEqual(result[0], 2)
        self.assertEqual(result[1]['error']['code'], 'INVALID_INPUT')
        result = self.cli('project', 'list', '--name', 'bad')
        self.assertEqual(result[0], 2)
        self.assertFalse((self.path / 'store' / 'workspace.sqlite3').exists())

    def test_examples_from_manual(self):
        command, params = parse_command(['--project-id', 'P', 'role', 'create', 'reviewer', '--group', 'execution',
                                         '--name', '评审', '--runtime', 'I', '--lang', 'zh'])
        self.assertEqual(command, 'role.create')
        self.assertEqual(params['role_type'], 'reviewer')
        self.assertEqual((params['display_name'], params['runtime_id']), ('评审', 'I'))
        command, params = parse_command(['session', 'open', '--task', 'T', '--role', 'R', '--json'])
        self.assertEqual(command, 'session.open')
        self.assertNotIn('execute', params)
        self.assertEqual((params['task_id'], params['role_id']), ('T', 'R'))

    def test_two_projects_and_json_replay(self):
        first = self.ok('project', 'register', '--path', '.', '--name', 'First')['project_id']
        other = self.path / 'b'
        other.mkdir()
        second = self.ok('project', 'register', '--path', str(other), '--name', 'Second')['project_id']
        role = self.ok('role', 'create', 'coordinator', '--project-id', first,
                       '--group', 'coordination', '--name', 'Coordinator')['role_id']
        data = json.dumps({'title': 'Repair', 'type': 'backend_fix', 'goal': 'Repair',
                           'workflow': 'simple', 'accountable_role_id': role,
                           'acceptance': ['Verified']})
        result = self.ok('task', 'create', '--project-id', first, '--file', '-', '--request-id', 'req', data=data)
        again = self.ok('task', 'create', '--project-id', first, '--request-id', 'req', '--file', '-', data=data)
        self.assertEqual(result, again)
        self.assertEqual(self.ok('task', 'list', '--project-id', second)['items'], [])
        self.assertEqual(self.ok('task', 'list')['items'][0]['task_id'], result['task_id'])
        history = self.ok('task', 'events', '--task', result['task_id'])['items']
        self.assertTrue(history)
        code, err = self.cli('task', 'get', '--task', result['task_id'], '--project-id', second)
        self.assertEqual(code, 1)
        self.assertFalse(err['ok'])

    def test_registered_project_uses_workspace_for_unqualified_role_commands(self):
        self.ok('project', 'register', '--path', '.')
        role = self.ok('role', 'create', 'implementer')
        result = self.ok('role', 'list')
        self.assertEqual([r['role_id'] for r in result['items']], [role['role_id']])
        updated = self.ok('role', 'update', role['role_id'], '--max-instances', '2')
        self.assertEqual(updated['max_instances'], 2)
        code, legacy = self.cli('role', 'list', '--legacy')
        self.assertEqual(code, 0)
        self.assertEqual(legacy, {})

    def test_terminal_project_selection(self):
        project = self.ok('project', 'register', '--path', '.', '--name', 'Crew test')['project_id']
        owner = self.ok('role', 'create', 'coordinator', '--group', 'coordination',
                        '--name', 'Test coordinator', '--project-id', project)['role_id']
        task = self.ok('task', 'create', '--title', 'Example task', '--goal', 'Verify',
                       '--acceptance', 'Conditions met', '--type', 'backend_fix',
                       '--workflow', 'simple', '--accountable-role-id', owner, '--project-id', project)
        output = self.terminal(project, b't\n\n1\nt\n\nq\n')
        self.assertIn('Crew test', output)
        self.assertIn(task['title'], output)
        self.assertIn('Timeline', output)

    def test_cli_task_can_be_assigned_to_existing_session_from_tui(self):
        project = self.ok('project', 'register', '--path', '.')['project_id']
        runtime = self.ok('runtime', 'register', '--adapter', 'codex',
                          '--path', sys.executable)['installation_id']
        role = self.ok('role', 'create', 'implementer', '--name', 'Worker', '--runtime', runtime)['role_id']
        session = self.ok('session', 'bind', '--role', role, '--runtime', runtime,
                          '--native-id', 'test-thread', '--state', 'idle')['session_id']
        task = self.ok('task', 'create', '--title', 'Handoff', '--type', 'backend_fix')
        self.terminal(project, b't\n\n1\na\ndispatch\n1\n1\nn\n\nq\n')
        actual = self.ok('task', 'get', '--task', task['task_id'])
        self.assertEqual(actual['phase'], 'dispatch_pending')
        self.assertEqual(actual['active_attempt']['session_id'], session)
        self.assertEqual(actual['next_actor']['id'], role)
        ids = ['--task', task['task_id'], '--attempt', actual['active_attempt_id'], '--session', session]
        working = self.ok('task', 'observe', *ids, '--type', 'attempt.started',
                          '--source-event-key', 'fixture-start')
        posted = self.ok('task', 'progress', *ids, '--role', role, '--expected-version', str(working['revision']),
                         '--policy-revision', str(working['policy_revision']), '--summary', 'Identified cause',
                         '--next', 'Repair', '--blockers', 'Waiting for a trace', '--evidence', 'Trace 1')
        self.assertEqual(posted['context']['blockers'], ['Waiting for a trace'])
        terminal = self.terminal(project, b't\n\n1\np\nRepair verified\nReview\n-\nTrace 2\n\nq\n')
        self.assertIn('Progress recorded', terminal)
        latest = self.ok('task', 'get', '--task', task['task_id'])
        self.assertEqual(latest['summary'], 'Repair verified')
        self.assertEqual(latest['context']['next'], ['Review'])
        self.assertEqual(latest['context']['blockers'], [])
        events = self.ok('task', 'events', '--task', task['task_id'])['items']
        self.assertEqual([e['payload']['evidence'] for e in events if e['type'] == 'task.progress'],
                         [['Trace 1'], ['Trace 2']])

    def test_tui_suppresses_picture_bytes_but_machine_json_keeps_them(self):
        url = 'data:image/png;base64,' + 'A' * 8192
        role = {'role_id': 'R', 'avatar_id': 'img_1', 'avatar_url': url, 'avatar_data': url}
        value = {'items': [role]}
        terminal = StringIO()
        with redirect_stdout(terminal):
            report(value)
        self.assertEqual(json.loads(terminal.getvalue())['items'], [{'role_id': 'R', 'avatar_id': 'img_1'}])
        machine = StringIO()
        with redirect_stdout(machine):
            write_result(value)
        self.assertEqual(json.loads(machine.getvalue())['items'][0]['avatar_url'], url)

    def test_acceptance_can_be_selected_from_both_interfaces(self):
        project = self.ok('project', 'register', '--path', '.')['project_id']
        reviewed = self.ok('task', 'create', '--title', 'Agent review', '--workflow', 'independent_review',
                           '--acceptance-mode', 'review')
        self.assertEqual(reviewed['acceptance_mode'], 'review')
        self.terminal(project, b'n\nRead back task\n\n\nconsultation\nhuman\nRead back\nq\n')
        tasks = self.ok('task', 'list', '--project-id', project)['items']
        self.assertEqual(next(task for task in tasks if task['title'] == 'Read back task')['acceptance_mode'], 'human')

    def test_tui_first_time_no_project_guides_registration(self):
        output = self.terminal(None, b't\n+\n\nDemo App\nq\n', lang='zh')
        self.assertIn('当前目录尚未登记项目', output)
        self.assertIn('当前尚无已登记项目，请先按 + 登记当前目录', output)
        self.assertIn('已登记项目: Demo App', output)
        self.assertIn('按 a 创建角色', output)
        self.assertNotIn('"scope_key"', output)
        projects = self.ok('project', 'list')['items']
        self.assertEqual([p['name'] for p in projects], ['Demo App'])

        other = self.path / 'unregistered'
        other.mkdir()
        self.project = other
        en_output = self.terminal(None, b'q\n', lang='en')
        self.assertIn('No project selected', en_output)
        self.assertIn('press p to select an existing project, or + to register this directory', en_output)

    def test_tui_day_two_overview_numbered_signoff_handoff_and_json_details(self):
        project = self.ok('project', 'register', '--path', '.', '--name', 'Demo App')['project_id']
        rt_codex = self.ok('runtime', 'register', '--adapter', 'codex', '--path', sys.executable)['installation_id']
        rt_agy = self.ok('runtime', 'register', '--adapter', 'agy', '--path', sys.executable)['installation_id']
        coord = self.ok('role', 'create', 'coordinator', '--group', 'coordination', '--name', '罗盘')['role_id']
        dev = self.ok('role', 'create', 'implementer', '--group', 'execution', '--name', '青铜',
                      '--runtime', rt_codex)['role_id']
        rev = self.ok('role', 'create', 'reviewer', '--group', 'execution', '--name', '白帆',
                      '--runtime', rt_agy)['role_id']

        t1 = self.ok('task', 'create', '--title', '修复登录重试', '--type', 'backend_fix', '--workflow', 'simple',
                     '--acceptance-mode', 'human', '--acceptance', '错误三次后停止', '--accountable-role-id', coord)
        s1 = self.ok('session', 'bind', '--task', t1['task_id'], '--role', dev, '--runtime', rt_codex,
                     '--native-id', 'codex-101', '--state', 'idle')['session_id']
        d1 = self.ok('task', 'dispatch', '--task', t1['task_id'], '--role', dev, '--session', s1,
                     '--expected-version', str(t1['revision']))
        o1 = self.ok('task', 'observe', '--task', t1['task_id'], '--attempt', d1['attempt_id'], '--session', s1,
                     '--type', 'attempt.started', '--source-event-key', 'k1')
        self.ok('task', 'deliver', '--task', t1['task_id'], '--attempt', d1['attempt_id'], '--role', dev,
                '--session', s1, '--expected-version', str(o1['revision']),
                '--policy-revision', str(o1['policy_revision']),
                '--summary', '限制重试 3 次并补齐测试', '--evidence', 'pytest 12 passed')
        self.ok('task', 'observe', '--task', t1['task_id'], '--attempt', d1['attempt_id'], '--session', s1,
                '--type', 'attempt.stopped', '--source-event-key', 'k1s')

        t2 = self.ok('task', 'create', '--title', '重构路由解析', '--type', 'backend_fix',
                     '--workflow', 'independent_review', '--acceptance-mode', 'human',
                     '--acceptance', '保留未知列', '--accountable-role-id', coord)
        s2 = self.ok('session', 'bind', '--task', t2['task_id'], '--role', dev, '--runtime', rt_codex,
                     '--native-id', 'codex-102', '--state', 'idle')['session_id']
        d2 = self.ok('task', 'dispatch', '--task', t2['task_id'], '--role', dev, '--session', s2,
                     '--expected-version', str(t2['revision']))
        o2 = self.ok('task', 'observe', '--task', t2['task_id'], '--attempt', d2['attempt_id'], '--session', s2,
                     '--type', 'attempt.started', '--source-event-key', 'k2')
        self.ok('task', 'deliver', '--task', t2['task_id'], '--attempt', d2['attempt_id'], '--role', dev,
                '--session', s2, '--expected-version', str(o2['revision']),
                '--policy-revision', str(o2['policy_revision']),
                '--summary', '完成表格增量编辑', '--evidence', 'unittest 24 passed')
        self.ok('task', 'observe', '--task', t2['task_id'], '--attempt', d2['attempt_id'], '--session', s2,
                '--type', 'attempt.stopped', '--source-event-key', 'k2s')
        self.ok('session', 'bind', '--task', t2['task_id'], '--role', rev, '--runtime', rt_agy,
                '--native-id', 'agy-rev-1', '--state', 'idle')

        t3 = self.ok('task', 'create', '--title', '排查压缩提醒', '--type', 'backend_fix', '--workflow', 'simple',
                     '--accountable-role-id', coord)
        s3 = self.ok('session', 'bind', '--task', t3['task_id'], '--role', dev, '--runtime', rt_codex,
                     '--native-id', 'codex-103', '--state', 'running')['session_id']
        d3 = self.ok('task', 'dispatch', '--task', t3['task_id'], '--role', dev, '--session', s3,
                     '--expected-version', str(t3['revision']))
        o3 = self.ok('task', 'observe', '--task', t3['task_id'], '--attempt', d3['attempt_id'], '--session', s3,
                     '--type', 'attempt.started', '--source-event-key', 'k3')
        self.ok('task', 'progress', '--task', t3['task_id'], '--attempt', d3['attempt_id'], '--role', dev,
                '--session', s3, '--expected-version', str(o3['revision']),
                '--policy-revision', str(o3['policy_revision']),
                '--summary', '已复现重复计数', '--blockers', '等待实机日志')

        # Home overview -> jump into #1 (waiting_acceptance) -> timeline -> numbered sign-off ->
        # jump into #1 (waiting_review) -> numbered review handoff to reviewer #2 (白帆)
        out_zh = self.terminal(project, b'1\nt\na\n1\n\n\n1\na\n1\n2\n1\nn\n\nq\n', lang='zh')
        self.assertIn('等我处理 1', out_zh)
        self.assertIn('待派发/评审 1', out_zh)
        self.assertIn('工作中 1', out_zh)
        self.assertIn('待行动: 我（用户）', out_zh)
        self.assertIn('阻塞: 等待实机日志', out_zh)
        self.assertIn('[登记交付]', out_zh)
        self.assertIn('pytest 12 passed', out_zh)
        self.assertIn('1. 签收完成 (finish) [推荐]', out_zh)
        self.assertIn('已完成「签收完成」: 修复登录重试', out_zh)
        self.assertIn('1. 转交评审 (dispatch) [推荐]', out_zh)
        self.assertIn('[已实施，需换人评审]', out_zh)
        self.assertIn('agy · agy-rev-1', out_zh)
        self.assertIn('已完成「转交评审」: 重构路由解析', out_zh)
        self.assertNotIn('"policy_revision"', out_zh)

        self.assertEqual(self.ok('task', 'get', '--task', t1['task_id'])['phase'], 'completed')
        handed = self.ok('task', 'get', '--task', t2['task_id'])
        self.assertEqual(handed['phase'], 'dispatch_pending')
        self.assertEqual(handed['next_actor']['id'], rev)

        # Verify phase guard (finish disallowed on working task), attention filter, English mode, and on-demand JSON
        out_en = self.terminal(project, b't\n2\n1\na\nfinish\nd\n\nq\n', lang='en')
        self.assertIn('Working 1', out_en)
        self.assertIn("Action 'finish' is unavailable in phase Working", out_en)
        self.assertIn('"task_id": "' + t3['task_id'] + '"', out_en)

    def test_tui_human_decisions_send_displayed_delivery_and_version(self):
        service = Mock()
        service.call.side_effect = [
            {'project_id': 'P'},
            {'phase': 'completed'},
            {'phase': 'changes_requested'},
        ]
        terminal = Terminal(service, self.project, 'P')
        task = {'task_id': 'T', 'phase': 'waiting_acceptance', 'revision': 7,
                'deliverable_id': 'current-delivery', 'summary': 'Original summary'}
        with redirect_stdout(StringIO()), patch('builtins.input', side_effect=[
            '1', '',
            'task.request-changes', '   ',
            '2', 'Add regression evidence',
        ]):
            for _ in range(3):
                terminal.task_action(task, {'R': 'Worker'})
        base = {'project_id': 'P', 'task_id': 'T', 'expected_version': 7, 'deliverable_id': 'current-delivery'}
        self.assertEqual(service.call.call_args_list[1:], [
            call('task.finish', {**base, 'summary': 'Original summary'}),
            call('task.request-changes', {**base, 'reason': 'Add regression evidence'}),
        ])

    def test_tui_attention_passes_filter_and_role_on_each_page(self):
        service = Mock()
        service.call.side_effect = [
            {'project_id': 'P'}, {'items': []},
            {'items': [{'task_id': 'T1', 'title': 'First result'}], 'next_cursor': 20},
            {'items': [{'task_id': 'T2', 'title': 'Next result'}], 'next_cursor': None},
        ]
        terminal = Terminal(service, self.project, 'P')
        with redirect_stdout(StringIO()), patch('builtins.input', side_effect=['2', '', 'm', '1']), \
                patch.object(terminal, 'task_view') as view:
            terminal.tasks(role_id='R')
        query = {'project_id': 'P', 'role_id': 'R', 'attention': 'working', 'limit': 20}
        self.assertEqual(service.call.call_args_list[-2:], [
            call('task.list', {**query, 'after': 0}),
            call('task.list', {**query, 'after': 20}),
        ])
        view.assert_called_once_with('T2')

    def test_tui_policy_delivery_changes_and_exact_host_reconcile(self):
        project = self.ok('project', 'register', '--path', '.')['project_id']
        runtime = self.ok('runtime', 'register', '--adapter', 'codex',
                          '--path', sys.executable)['installation_id']
        role = self.ok('role', 'create', 'implementer', '--name', 'Worker', '--runtime', runtime)['role_id']
        task = self.ok('task', 'create', '--file', '-', data=json.dumps({
            'title': 'Artifact handoff', 'goal': 'Keep this goal', 'acceptance_mode': 'human',
            'acceptance': ['Keep this check'], 'scope': {'allow_commit': False, 'notes': 'Keep this rule'},
            'context': {'decisions': ['Keep this decision']},
        }))
        ids = ['--task', task['task_id']]
        source = self.project / 'source files'
        source.mkdir()
        (source / 'report.txt').write_text('fixture delivery', encoding='utf-8')
        (source / 'checks.txt').write_text('fixture checks', encoding='utf-8')

        policy = self.terminal(project, b'1\na\ntask.policy\n\n\n{"allowed_paths":["source files"]}\n\nNarrow scope\n\nq\n',
                               lang='zh')
        self.assertIn('已完成「修改任务约束」', policy)
        updated = self.ok('task', 'get', *ids)
        self.assertEqual(updated['policy_revision'], task['policy_revision'] + 1)
        self.assertEqual(updated['scope'], {**task['scope'], 'allowed_paths': ['source files']})
        for field in ('goal', 'acceptance', 'context'):
            self.assertEqual(updated[field], task[field])

        self.terminal(project, b'1\na\npolicy\n\n\n={"allowed_paths":["source files"],"allow_commit":false}\n\n'
                      b'Remove obsolete note\n\nq\n', lang='zh')
        updated = self.ok('task', 'get', *ids)
        self.assertEqual(updated['scope'], {'allowed_paths': ['source files'], 'allow_commit': False})

        session = self.ok('session', 'bind', *ids, '--role', role, '--runtime', runtime,
                          '--native-id', 'artifact-thread', '--state', 'idle')['session_id']
        dispatched = self.ok('task', 'dispatch', *ids, '--role', role, '--session', session,
                             '--expected-version', str(updated['revision']))
        attempt = dispatched['attempt_id']
        self.ok('task', 'observe', *ids, '--attempt', attempt, '--session', session,
                '--type', 'attempt.started', '--source-event-key', 'artifact-start')
        out = self.terminal(project, b'1\na\n1\nArtifact delivered\nChecks passed\n'
                             b'"source files/report.txt" "source files/checks.txt"\n'
                             b'a\n2\n   \na\n2\nAdd test coverage\n'
                             b'a\nreconcile\n1\n2\nConfirmed host stopped\n\nq\n', lang='zh')
        for phrase in ('已完成「登记交付」', '请填写退回原因后再提交。', '已完成「退回修改」',
                       '重新派发给执行角色修订', '先前尝试仍占用会话', '已完成「核对运行状态」', attempt):
            self.assertIn(phrase, out)
        current = self.ok('task', 'get', *ids)
        self.assertEqual(current['phase'], 'changes_requested')
        self.assertEqual(set(current['latest_delivery']['files']), {'source files/report.txt', 'source files/checks.txt'})
        self.assertEqual(current['attempts'][0]['status'], 'delivered')
        self.assertEqual(current['attempts'][0]['run_state'], 'stopped')
        decisions = [event for event in self.ok('task', 'events', *ids)['items']
                     if event['type'] == 'task.changes_requested']
        self.assertEqual(len(decisions), 1)
        self.assertEqual(decisions[0]['payload']['deliverable_id'], current['deliverable_id'])
        self.assertEqual(decisions[0]['payload']['reason'], 'Add test coverage')
        self.ok('task', 'dispatch', *ids, '--role', role, '--session', session,
                '--expected-version', str(current['revision']))


if __name__ == '__main__':
    unittest.main()

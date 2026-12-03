import test from 'node:test'
import assert from 'node:assert/strict'
import { projectWorkbench } from '../src/project-workbench.js'

test('employee native actions only navigate after a click and preserve the exact binding', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  const employee = id => ({ id, project_id: 'project', config: {} })
  const staff = ['a', 'b', 'c', 'd', 'e', 'f'].map(employee)
  const snap = {
    project: { id: 'project' },
    objectives: [], observations: [], through_seq: 0,
    executions: staff.map(({ id }) => ({
      id: 'run-' + id,
      employee_id: id,
      session_id: id === 'f' ? null : 'session-' + id,
      initial_config: {},
      state: ['c', 'e'].includes(id) ? 'running' : 'exited',
    })),
    sessions: ['codex', 'claude', 'claude', 'antigravity', 'antigravity'].map((harness, index) => ({
      id: 'session-' + staff[index].id,
      native_id: 'native-' + staff[index].id,
      harness,
    })),
  }
  const opens = []
  const reads = []
  const workspace = { projects: [snap.project], employees: staff }
  const view = platform => projectWorkbench({
    platform,
    api: () => ({ OpenProjectNativeSession: (...args) => opens.push(args) }),
    call: async req => { reads.push(req.op); return snap },
    workspace: () => workspace,
    escape: String,
    redraw: () => {},
    visible: () => false,
  })
  const workbench = view('MacIntel')
  await workbench.open('project')
  assert.match(workbench.employeeCLI(staff[0]), /在 ChatGPT 桌面应用中打开 Codex 会话/)
  assert.match(workbench.employeeCLI(staff[1]), /<button[^>]+data-proj="reopen-claude-session"[^>]*>原窗口已关闭，在 macOS Terminal 重开 Claude Code 会话<\/button>/)
  assert.match(workbench.employeeCLI(staff[2]), /暂不能重开终端会话/)
  assert.match(workbench.employeeCLI(staff[3]), /<button[^>]+data-proj="reopen-antigravity-session"[^>]*>原窗口已关闭，在 macOS Terminal 重开 Antigravity 会话<\/button>/)
  assert.match(workbench.employeeCLI(staff[4]), /Antigravity 后台执行尚未确认成功退出/)
  assert.match(workbench.employeeCLI(staff[5]), /尚未确认原生会话/)
  assert.deepEqual(opens, [])
  await workbench.action('reopen-claude-session', JSON.stringify(['b', 'run-b', 'session-b']))
  await workbench.action('open-native-session', JSON.stringify(['a', 'run-a', 'session-a']))
  await workbench.action('open-native-session', JSON.stringify(['b', 'run-a', 'session-a']))
  await workbench.action('reopen-antigravity-session', JSON.stringify(['d', 'run-a', 'session-a']))
  await workbench.action('reopen-antigravity-session', JSON.stringify(['d', 'run-d', 'session-d']))
  assert.deepEqual(opens, [
    ['project', 'b', 'run-b', 'session-b', true],
    ['project', 'a', 'run-a', 'session-a', false],
    ['project', 'd', 'run-d', 'session-d', true],
  ])
  const linux = view('Linux x86_64')
  await linux.open('project')
  assert.match(linux.employeeCLI(staff[0]), /重开使用当前本机 Codex 配置/)
  assert.match(linux.employeeCLI(staff[0]), /原窗口已关闭，在 Linux 图形终端重开 Codex 会话/)
  assert.match(linux.employeeCLI(staff[1]), /<button[^>]+data-proj="reopen-claude-session"[^>]*>原窗口已关闭，在 Linux 图形终端重开 Claude Code 会话<\/button>/)
  assert.match(linux.employeeCLI(staff[2]), /暂不能重开终端会话/)
  assert.match(linux.employeeCLI(staff[3]), /原窗口已关闭，在 Linux 图形终端重开 Antigravity 会话/)
  assert.equal(opens.length, 3)
  await linux.action('reopen-claude-session', JSON.stringify(['b', 'run-b', 'session-b']))
  assert.deepEqual(opens.at(-1), ['project', 'b', 'run-b', 'session-b', true])
  await linux.action('reopen-codex-session', JSON.stringify(['a', 'run-a', 'session-a']))
  assert.deepEqual(opens.at(-1), ['project', 'a', 'run-a', 'session-a', true])
  await linux.action('reopen-antigravity-session', JSON.stringify(['d', 'run-d', 'session-d']))
  assert.deepEqual(opens.at(-1), ['project', 'd', 'run-d', 'session-d', true])
  const windows = view('Win32')
  await windows.open('project')
  assert.match(windows.employeeCLI(staff[1]), /没有可核实的原生会话入口/)
  assert.match(windows.employeeCLI(staff[3]), /没有可核实的原生会话入口/)
  assert.deepEqual(reads, ['project.read', 'project.read', 'project.read'])
})

test('project employees hide the legacy task panel while other views keep it', async () => {
  const { legacyNativePanel } = await import('../src/tasks.js')
  const task = { nativeAvailable: true, snapshot: { session: 'local-session' } }
  const button = (action, label) => `<button data-action="${action}">${label}</button>`
  assert.equal(legacyNativePanel(true, false, task, String, button), '')
  assert.match(legacyNativePanel(false, true, task, String, button), /local-session.*data-action="terminal"/)
  assert.match(legacyNativePanel(false, false, task, String, button), /尚无已验证的会话入口/)
})

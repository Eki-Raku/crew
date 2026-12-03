import test from 'node:test'
import assert from 'node:assert/strict'
import { projectWorkbench } from '../src/project-workbench.js'

test('employee native actions only navigate after a click and preserve the exact binding', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  const employee = id => ({ id, project_id: 'project', config: {} })
  const staff = ['a', 'b', 'c', 'd', 'e', 'f', 'g', 'h'].map(employee)
  const snap = {
    project: { id: 'project' },
    objectives: [], observations: [], through_seq: 0,
    executions: staff.map(({ id }) => ({
      id: 'run-' + id,
      employee_id: id,
      session_id: id === 'f' ? null : 'session-' + id,
      initial_config: {},
      runner_id: id === 'g' ? 'remote-runner' : 'local-project-runner',
      state: ['c', 'e'].includes(id) ? 'running' : 'exited',
    })),
    sessions: Object.entries({ a: 'codex', b: 'claude', c: 'claude', d: 'antigravity', e: 'antigravity', g: 'codex', h: 'antigravity' }).map(([id, harness]) => ({
      id: 'session-' + id,
      native_id: id === 'h' ? 'native-not-a-uuid' : '019b8175-9011-71b3-b8af-dec3211ce00' + staff.findIndex(s => s.id === id),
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
  assert.match(windows.employeeCLI(staff[0]), /在 Windows 控制台重开 Codex 会话/)
  assert.doesNotMatch(windows.employeeCLI(staff[0]), /open-native-session|ChatGPT 桌面应用/)
  assert.match(windows.employeeCLI(staff[1]), /在 Windows 控制台重开 Claude Code 会话/)
  assert.match(windows.employeeCLI(staff[3]), /在 Windows 控制台重开 Antigravity 会话/)
  assert.match(windows.employeeCLI(staff[4]), /尚未确认成功退出/)
  assert.match(windows.employeeCLI(staff[6]), /没有可核实的原生会话入口/)
  assert.match(windows.employeeCLI(staff[7]), /没有可核实的原生会话入口/)
  assert.equal(opens.length, 6)
  await windows.action('open-native-session', JSON.stringify(['a', 'run-a', 'session-a']))
  await windows.action('reopen-claude-session', JSON.stringify(['a', 'run-a', 'session-a']))
  await windows.action('reopen-claude-session', JSON.stringify(['c', 'run-c', 'session-c']))
  await windows.action('reopen-antigravity-session', JSON.stringify(['d', 'run-a', 'session-a']))
  await windows.action('reopen-codex-session', JSON.stringify(['g', 'run-g', 'session-g']))
  await windows.action('reopen-antigravity-session', JSON.stringify(['h', 'run-h', 'session-h']))
  assert.equal(opens.length, 6)
  await windows.action('reopen-codex-session', JSON.stringify(['a', 'run-a', 'session-a']))
  await windows.action('reopen-claude-session', JSON.stringify(['b', 'run-b', 'session-b']))
  await windows.action('reopen-antigravity-session', JSON.stringify(['d', 'run-d', 'session-d']))
  assert.deepEqual(opens.slice(6), [
    ['project', 'a', 'run-a', 'session-a', true],
    ['project', 'b', 'run-b', 'session-b', true],
    ['project', 'd', 'run-d', 'session-d', true],
  ])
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

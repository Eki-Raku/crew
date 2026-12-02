import test from 'node:test'
import assert from 'node:assert/strict'
import {
  controllerCommand,
  controllerOf,
  teamCommands,
  parseReply,
} from '../src/onboarding.js'

const channel = {
  id: 'local',
  app_id: 'codex',
  enabled: true,
  connection: 'verified',
  models: ['visible'],
}
const workspace = {
  channels: [channel],
  positions: [{ id: 'system', level: 'controller' }],
  employees: [{ id: 'boss', position_id: 'system' }],
}
const role = {
  level: 'coordinator',
  position: '协调',
  name: '员工',
  duty: '协调工作',
  channel_id: 'local',
  model: 'visible',
}
test('explicit model and confirmation precede controller creation', () => {
  const req = controllerCommand(channel, 'visible', '总控')
  assert.equal(req.op, 'controller.create')
  assert.equal(req.data.config.channel_id, 'local')
  assert.equal(req.data.confirmation.kind, 'user')
  assert.throws(() => controllerCommand(channel, 'unknown', '总控'))
  assert.equal(controllerOf(workspace).id, 'boss')
})
test('all three scenes create real project ownership before hiring', () => {
  for (const kind of ['project', 'daily', 'topic']) {
    const reqs = teamCommands(
      {
        kind,
        name: '项目',
        folder: '/example',
        mode: '研发',
        roles: [role, { ...role, level: 'executor' }],
      },
      workspace,
    )
    assert.deepEqual(
      reqs.map((r) => r.op),
      ['project.create', 'employee.hire', 'employee.hire'],
    )
    const p = reqs[0].data
    assert.deepEqual(p.roots, kind === 'project' ? ['/example'] : [])
    assert.equal(p.positions[1].parent_id, p.positions[0].id)
    assert.equal(reqs[2].data.project_id, p.project_id)
    assert.equal(reqs[2].data.position_id, p.positions[1].id)
  }
})
test('only validated native replies become editable recommendations', () => {
  assert.deepEqual(parseReply('请介绍工作模式。'), {
    message: '请介绍工作模式。',
  })
  assert.equal(
    parseReply(
      JSON.stringify({ message: '建议', work_mode: '研发', roles: [role] }),
    ).roles[0].name,
    '员工',
  )
})

test('workspace and explicit user confirmation follow the shared onboarding example', async () => {
  const { readFile } = await import('node:fs/promises')
  const lines = (
    await readFile(
      new URL('../../../contracts/examples/onboarding.jsonl', import.meta.url),
      'utf8',
    )
  )
    .trim()
    .split('\n')
    .map(JSON.parse)
  const before = lines.find(
    (x) => x.request_id === 'choose-model' && x.kind === 'response',
  ).data
  const input = lines.find(
    (x) => x.op === 'controller.create' && x.kind === 'request',
  ).data
  const ch = before.channels.find((c) => c.id === input.config.channel_id)
  const actual = controllerCommand(ch, input.config.model, input.name)
  assert.deepEqual(Object.keys(actual.data).sort(), Object.keys(input).sort())
  assert.deepEqual(
    Object.keys(actual.data.config).sort(),
    Object.keys(input.config).sort(),
  )
  const after = lines.findLast(
    (x) => x.op === 'workspace.read' && x.kind === 'response',
  ).data
  assert.equal(controllerOf(after).config.model, input.config.model)
})

test('shared position is explicit and scoped to a single team', () => {
  const roles = [role, { ...role, level: 'executor' }, { ...role, level: 'executor', samePosition: '1' }, { ...role, level: 'executor' }]
  const scene = { roles, name: '团队', kind: 'daily', mode: '协作' }
  const [project, , first, second, other] = teamCommands(scene, workspace)
  assert.equal(project.data.positions.length, 3)
  assert.equal(first.data.position_id, second.data.position_id)
  assert.notEqual(other.data.position_id, first.data.position_id)
  assert.notEqual(first.data.employee_id, second.data.employee_id)
  assert.notEqual(teamCommands(scene, workspace)[2].data.position_id, first.data.position_id)
})

test('only a new position requires a name, including after clearing the hidden field', () => {
  const developer = { ...role, level: 'executor', position: '开发' }
  const another = { ...developer, name: '第二位员工', position: '', samePosition: '1' }
  const scene = { roles: [role, developer, another], name: '日常', kind: 'daily', mode: '协作' }
  const [project, , first, second] = teamCommands(scene, workspace)
  assert.equal(project.data.positions.length, 2)
  assert.equal(first.data.position_id, second.data.position_id)
  another.samePosition = 'new'
  assert.throws(() => teamCommands(scene, workspace), /请填写新岗位的名称/)
})

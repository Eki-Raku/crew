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

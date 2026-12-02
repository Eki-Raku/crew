import test from 'node:test'
import assert from 'node:assert/strict'
import { createSetupFlow } from '../src/setup-flow.js'

test('only explicit Claude model verification sends a scoped request; failed revalidation preserves previous models', async () => {
  const workspace = { positions: [], employees: [], projects: [], channels: [], settings: { quota_policy: 'wait' } }
  const sent = []
  let failure
  const bridge = {
    ScanApplications: () => [{ id: 'claude', name: 'Claude Code', kind: 'local_cli', status: 'detected' }],
    ReadSetupDraft: () => '{}',
    ClaudeModelCandidates: () => ({ connection: 'logged_in', candidate_scope: 'scope-1', candidates: [{ value: 'sonnet', resolved_model: 'model-exact' }] }),
    CallOrganization: raw => {
      const r = JSON.parse(raw)
      if (r.op === 'workspace.read') return JSON.stringify({ ok: true, data: workspace })
      sent.push(r)
      if (failure) return JSON.stringify({ ok: false, error: { code: 'unavailable', detail: failure } })
      workspace.channels = [{ id: 'channel-claude', app_id: 'claude', models: ['model-exact'], binding_revision: 1, binding_status: 'verified', connection: 'verified', enabled: true }]
      return JSON.stringify({ ok: true, data: {} })
    },
  }
  const flow = createSetupFlow(() => bridge, String, () => {}, () => {})
  await flow.init()
  await flow.action('scan')
  assert.match(flow.setup(), /查看模型验证/)
  await flow.action('claude-list-channel-claude')
  assert.match(flow.claudePanel(), /已验证模型 · 暂无/)
  assert.match(flow.claudePanel(), /可能消耗配额/)
  await flow.submit('claude-model', { model: 'sonnet' })
  assert.equal(sent.length, 0)
  flow.change('claude-model', 'model', 'sonnet')
  await flow.submit('claude-model', { model: 'sonnet' })
  assert.equal(sent[0].op, 'channel.connect')
  assert.equal(sent[0].data.candidate_scope, 'scope-1')
  assert.equal(sent[0].data.model_value, 'sonnet')
  assert.match(flow.settings(), /已验证模型 · model-exact/)
  flow.change('controller', 'channel', 'channel-claude')
  const modelChoices = flow.setup().split('<select required name="model">')[1].split('</select>')[0]
  assert.ok(modelChoices.includes('value="model-exact"'))
  assert.ok(!modelChoices.includes('value="sonnet"'))
  failure = 'rate_limited'
  await flow.submit('claude-model', { model: 'sonnet' })
  assert.equal(sent[1].op, 'channel.reverify')
  assert.equal(sent[1].data.expected_revision, 1)
  assert.match(flow.claudePanel(), /已限流/)
  for (const [code, expected] of [['model_not_found', '服务未提供所选模型'], ['native_source_unknown', '未确认该模型的服务来源'], ['candidate_changed', '重新读取候选']]) {
    failure = code
    await flow.submit('claude-model', { model: 'sonnet' })
    assert.ok(flow.claudePanel().includes(expected))
  }
  const attempts = sent.length
  await flow.submit('claude-model', { model: 'sonnet' })
  assert.equal(sent.length, attempts)
  assert.match(flow.claudePanel(), /已验证模型 · model-exact/)
})

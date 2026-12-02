import test from 'node:test'
import assert from 'node:assert/strict'
import { createSetupFlow } from '../src/setup-flow.js'

test('only explicit Claude model verification sends a scoped request; failed revalidation preserves previous models', async () => {
  const workspace = { positions: [], employees: [], projects: [], channels: [], settings: { quota_policy: 'wait' } }
  const sent = []
  const reads = []
  let failure
  const bridge = {
    ScanApplications: () => [{ id: 'claude', name: 'Claude Code', kind: 'local_cli', status: 'detected' }],
    ReadSetupDraft: () => '{}',
    ClaudeModelCandidates: (...route) => {
      reads.push(route)
      return { connection: 'logged_in', candidate_scope: 'scope-1', candidates: [{ value: 'sonnet', resolved_model: 'model-exact' }] }
    },
    CallOrganization: raw => {
      const r = JSON.parse(raw)
      if (r.op === 'workspace.read') return JSON.stringify({ ok: true, data: workspace })
      sent.push(r)
      if (failure) return JSON.stringify({ ok: false, error: { code: 'unavailable', detail: failure } })
      if (r.op === 'channel.connect') workspace.channels.push({ id: r.data.channel_id, kind: r.data.kind, app_id: 'claude', models: ['model-exact'], binding_revision: 1, binding_status: 'verified', connection: 'verified', enabled: true })
      return JSON.stringify({ ok: true, data: {} })
    },
  }
  const flow = createSetupFlow(() => bridge, String, () => {}, () => {})
  await flow.init()
  await flow.action('scan')
  assert.match(flow.setup(), /添加 Claude 渠道/)
  await flow.action('claude-list-channel-claude')
  assert.match(flow.claudePanel(), /已验证模型 · 暂无/)
  assert.match(flow.claudePanel(), /可能消耗配额/)
  await flow.submit('claude-model', { model: 'sonnet' })
  assert.equal(sent.length, 0)
  flow.change('claude-model', 'model', 'sonnet')
  await flow.submit('claude-model', { model: 'sonnet' })
  assert.deepEqual(reads[0], ['channel-claude', 'subscription', 'os-profile:claude-default'])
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
  for (const [code, expected] of [
    ['claude_verification_timeout', '等待模型回执超时，未确认结果。'],
    ['claude_verification_unavailable', '本次没有获得可核实的回复'],
    ['channel_model_unverified', '服务返回的模型与所选模型不符'],
    ['model_not_found', '服务未提供所选模型'],
    ['native_source_unknown', '未确认该模型的服务来源'],
    ['candidate_changed', '重新读取候选'],
  ]) {
    failure = code
    await flow.submit('claude-model', { model: 'sonnet' })
    assert.ok(flow.claudePanel().includes(expected))
    assert.doesNotMatch(flow.claudePanel(), /所选模型验证成功/)
  }
  const attempts = sent.length
  await flow.submit('claude-model', { model: 'sonnet' })
  assert.equal(sent.length, attempts)
  assert.match(flow.claudePanel(), /已验证模型 · model-exact/)
  await flow.action('claude-reread')
  flow.change('claude-model', 'model', 'sonnet')
  failure = 'claude_route_recheck_unverified'
  await flow.submit('claude-model', { model: 'sonnet' })
  assert.match(flow.claudePanel(), /已收到模型回执，但未能复核本机渠道/)
  assert.doesNotMatch(flow.claudePanel(), /已变化|所选模型验证成功/)
  assert.match(flow.claudePanel(), /已验证模型 · model-exact/)
  await flow.submit('claude-model', { model: 'sonnet' })
  assert.equal(sent.length, attempts + 1)
  failure = undefined
  for (const kind of ['relay', 'api']) {
    const id = 'work-' + kind
    await flow.action(kind === 'relay' ? 'add-claude' : 'add-channel')
    flow.change('named-channel', 'app', 'claude')
    flow.change('named-channel', 'kind', kind)
    const form = kind === 'relay' ? flow.setup() : flow.settings()
    assert.ok(form.includes('value="' + kind + '" selected'))
    assert.doesNotMatch(form, /name="provider"/)
    await flow.submit('named-channel', { name: id, app: 'claude', kind })
    await flow.action('claude-reread')
    const ref = 'claude-profile:' + kind
    assert.deepEqual(reads.at(-1), [id, kind, ref])
    flow.change('claude-model', 'model', 'sonnet')
    await flow.submit('claude-model', { model: 'sonnet' })
    assert.equal(sent.at(-1).op, 'channel.connect')
    assert.equal(sent.at(-1).data.channel_id, id)
    assert.equal(sent.at(-1).data.kind, kind)
    assert.equal(sent.at(-1).data.credential_ref, ref)
    await flow.action('claude-list-' + id)
    assert.deepEqual(reads.at(-1), [id, kind, ref])
    flow.change('claude-model', 'model', 'sonnet')
    await flow.submit('claude-model', { model: 'sonnet' })
    assert.equal(sent.at(-1).op, 'channel.reverify')
    assert.equal(sent.at(-1).data.channel_id, id)
  }
  assert.deepEqual(workspace.channels.map(c => c.kind), ['subscription', 'relay', 'api'])
})

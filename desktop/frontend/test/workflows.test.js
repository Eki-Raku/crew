import test from 'node:test'
import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import {
  objectiveRequest,
  cycleRequest,
  waitRequest,
  planRequest,
  loadProject,
  latestObjectives,
} from '../src/workflow-model.js'
const fixture = async (file) =>
  (
    await readFile(
      new URL(
        '../../../contracts/examples/' + file + '.jsonl',
        import.meta.url,
      ),
      'utf8',
    )
  )
    .trim()
    .split('\n')
    .map(JSON.parse)
test('preserves the literal mission, immutable versions and separate task summary', async () => {
  const original =
    '持续发现并改善我的Tango for Two游戏的使用问题，从用户角度出发优化反直觉的功能和排版'
  const data = objectiveRequest(
    'p',
    'loop',
    original,
    '核对独立证据',
    '只观察当前范围',
  ).data
  const revised = objectiveRequest(
    'p',
    'loop',
    original + '。',
    '复核证据',
    '',
    data.objective,
  ).data
  assert.equal(data.objective.original, original)
  assert.equal(revised.expected_revision, 1)
  assert.equal(revised.objective.id, data.objective.id)
  assert.deepEqual(
    latestObjectives({ objectives: [revised.objective, data.objective] }),
    [revised.objective],
  )
  const example = (await fixture('loop')).find(
    (x) => x.kind === 'request' && x.op === 'loop.record',
  ).data.loop
  const evidence = example.cycles[0].observations[0]
  const first = cycleRequest('p', data.objective, null, {
    stage: '观察导航',
    trigger: '用户反馈',
    evidence,
  }).data.loop
  const req = planRequest(
    { id: 'p', roots: ['/example'] },
    data.objective,
    first.cycles[0],
    'writer',
    '仅观察导航',
    '记录观察',
  ).data.task
  assert.equal(req.instructions, '仅观察导航')
  assert.equal(req.cycle_id, first.cycles[0].id)
  const waiting = waitRequest('p', first, evidence, '下次用户观察').data.loop
  const next = cycleRequest('p', data.objective, waiting, {
    stage: '核对新反馈',
    trigger: '出现新反馈',
    evidence,
  }).data.loop
  assert.equal(waiting.state, 'waiting')
  assert.equal(next.cycles.length, 2)
  assert.notEqual(next.cycles[0].id, next.cycles[1].id)
})
test('returns one snapshot watermark, deduplicates overlap and excludes newer facts', async () => {
  const events = [1, 2, 3, 4].map((seq) => ({ project_id: 'p', seq }))
  const result = await loadProject('p', async (r) =>
    r.op === 'project.read'
      ? { through_seq: 3 }
      : r.data.after_seq === 0
        ? { events: events.slice(0, 2), has_more: true, next_seq: 2 }
        : { events: events.slice(1), has_more: false, next_seq: 4 },
  )
  assert.deepEqual(
    result.events.map((e) => e.seq),
    [1, 2, 3],
  )
  await assert.rejects(
    loadProject('p', async (r) =>
      r.op === 'project.read'
        ? { through_seq: 2 }
        : { events: [events[1]], has_more: false },
    ),
    /不连续/,
  )
})

test('signoff binds each condition to a completed acceptance step under the effective revision', async () => {
  const { signoffChoices, signoffRequest } = await import(
    '../src/workflow-model.js'
  )
  const goal = { id: 'g', revision: 2, acceptance: ['核对正文'] }
  const artifact = { locator: 'result', version: '7' }
  const proof = { id: 'p', outcome: 'passed', summary: '已核对', artifact }
  const step = {
    id: 'a',
    kind: 'acceptance',
    revision: 3,
    state: 'succeeded',
    input: artifact,
    execution_id: 'run',
    evidence: [proof],
  }
  const task = {
    id: 't',
    objective: { id: 'g', revision: 2 },
    state: 'completed',
    acceptance: goal.acceptance,
    steps: [step],
  }
  const old = { ...task, objective: { id: 'g', revision: 1 } }
  const choices = signoffChoices([old, task], goal, '核对正文')
  assert.equal(choices.length, 1)
  const fields = { proof0: JSON.stringify(choices[0].item) }
  assert.deepEqual(signoffRequest('project', goal, [task], fields).data.items, [
    choices[0].item,
  ])
  assert.throws(() => signoffRequest('project', goal, [old], fields))
  assert.equal(
    signoffChoices([{ ...task, state: 'running' }], goal, '核对正文').length,
    0,
  )
})

test('signoff history stays scoped to this project and exact goal revision', async () => {
  const { goalSignoffs } = await import('../src/workflow-model.js')
  const receipt = {
    project_id: 'p',
    objective: { id: 'g', revision: 1 },
    items: [],
  }
  const goal = { id: 'g', revision: 2 }
  const current = { ...receipt, objective: goal }
  const event = { event: 'goal.accepted', project_id: 'p', data: current }
  const data = {
    goal_acceptances: [
      receipt,
      { ...current, project_id: 'other' },
      { ...receipt, objective: { id: 'another', revision: 2 } },
    ],
  }
  assert.deepEqual(goalSignoffs(data, [event], 'p', goal), {
    history: [receipt],
    current: undefined,
  })
  assert.equal(
    goalSignoffs({ goal_acceptances: [receipt, current] }, [], 'p', goal)
      .current,
    current,
  )
  assert.equal(goalSignoffs({}, [event], 'p', goal).current, current)
})

test('stop targets one live local execution and repeats its request identity', async () => {
  const { canStopExecution, stopRequest } = await import(
    '../src/workflow-model.js'
  )
  const run = {
    id: 'run-A',
    project_id: 'p',
    state: 'running',
    initial_config: { harness: 'codex' },
  }
  assert.equal(canStopExecution(run), true)
  assert.deepEqual(stopRequest('p', run), stopRequest('p', run))
  assert.deepEqual(stopRequest('p', run).data, {
    project_id: 'p',
    execution_id: 'run-A',
  })
  assert.notEqual(
    stopRequest('p', run).request_id,
    stopRequest('p', { ...run, id: 'run-B' }).request_id,
  )
  for (const state of ['stop_requested', 'stopped', 'exited', 'failed'])
    assert.equal(canStopExecution({ ...run, state }), false)
  assert.throws(() => stopRequest('another', run))
})

test('reassignment preserves each execution’s employee timeline and the full project history', async () => {
  const { timelineEvents } = await import('../src/workflow-model.js')
  const snap = {
    tasks: [{ id: 'task', employee_id: 'B' }],
    executions: [{ id: 'old', task_id: 'task', employee_id: 'A' }, { id: 'new', task_id: 'task', employee_id: 'B' }],
  }
  const events = [
    { event: 'config.sync', data: { execution_id: 'old' } },
    { event: 'step.recorded', data: { task_id: 'task', step: { execution_id: 'old' } } },
    { event: 'execution.reserved', data: { execution: { task_id: 'task', id: 'new' } } },
    { event: 'config.sync', data: { execution_id: 'new' } },
  ]
  assert.deepEqual(timelineEvents(snap, events, 'A'), events.slice(0, 2))
  assert.deepEqual(timelineEvents(snap, events, 'B'), events.slice(2))
  assert.deepEqual(timelineEvents(snap, events), events)
})

test('Git planning pins project rules, requires a developer and gates merge on both signatures', async () => {
  const { gitPlanRequest } = await import('../src/workflow-model.js')
  const project = { id: 'project', roots: ['/example'], git_delivery: {
    revision: 4, reviewer_id: null, target_branch: 'main', acceptance: ['保留原文'],
  } }
  const workspace = { employees: ['developer', 'coordinator'].map(id => ({
    id, position_id: id, project_id: project.id,
  })), positions: [{ id: 'developer', level: 'executor' }, { id: 'coordinator', level: 'coordinator' }] }
  const objective = { id: 'goal', revision: 1, mode: 'fixed' }
  const values = { root: '/example', employee: 'developer', acceptor: 'coordinator',
    instructions: '更新通知', acceptance: '添加时间', artifact: 'notice.txt' }
  const plan = gitPlanRequest(project, objective, null, values, workspace).data.task
  assert.deepEqual(plan.acceptance, ['保留原文', '添加时间'])
  assert.equal(plan.git_delivery.project_revision, 4)
  assert.equal(plan.git_delivery.reviewer_id, null)
  const [work, accept, review, merge, verify] = plan.steps
  assert.deepEqual(merge.depends_on, [accept.id, review.id])
  assert.deepEqual(verify.depends_on, [merge.id])
  assert.deepEqual(review.depends_on, [work.id])
  assert.throws(() => gitPlanRequest(project, objective, null, { ...values, employee: 'coordinator' }, workspace))
})

test('quota handoffs distinguish reserved and started successors and ignore estimated or unrelated checks', async () => {
  const { quotaHistory } = await import('../src/workflow-model.js')
  const run = { id: 'A', employee_id: 'first', task_id: 'task', state: 'exited', initial_config: { channel_id: 'source' } }
  const reserved = { ...run, id: 'B', previous_execution_id: 'A', employee_id: 'second', state: 'reserved' }
  const snapshot = { executions: [run, reserved], handoffs: [{ from_execution_id: 'A', to_employee_id: 'second' }] }
  const fact = { channel_id: 'source', measure: 'quota', scope: 'remaining', estimated: false, sampled_at: '2026-12-02T11:00:00Z', status: 'exhausted' }
  const events = [{ event: 'execution.state', data: { execution_id: 'A', state: 'waiting_quota' } },
    ...[fact, { ...fact, channel_id: 'other' }, { ...fact, estimated: true }].map(data => ({ event: 'resource.observed', data }))]
  const [view] = quotaHistory(snapshot, events, 'task')
  assert.equal(view.sample, fact)
  assert.equal(view.planned, 'second')
  assert.deepEqual(view.next, [{ run: reserved, started: false }])
  events.push({ event: 'execution.started', data: { execution_id: 'B' } })
  assert.equal(quotaHistory(snapshot, events, 'task')[0].next[0].started, true)
  assert.deepEqual(quotaHistory(snapshot, events, 'unrelated-task'), [])
})

test('a queued assignment supersedes an older finished run for the selected employee', async () => {
  const { employeeActivity } = await import('../src/workflow-model.js')
  const snap = { tasks: [{ id: 'old', employee_id: 'a', state: 'completed' }, { id: 'new', employee_id: 'a', state: 'queued' }, { id: 'other', employee_id: 'b', state: 'running' }],
    executions: [{ id: 'done', task_id: 'old', employee_id: 'a', state: 'exited' }] }
  assert.equal(employeeActivity(snap, [], 'a').task.id, 'new')
  assert.equal(employeeActivity(snap, [], 'b').task.id, 'other')
})

test('handback uses only the receipt of this session, request, epoch and original run', async () => {
  const { handbackProgress } = await import('../src/workflow-model.js')
  const { readFile } = await import('node:fs/promises')
  const events = (await readFile(new URL('../../../contracts/examples/recovery.jsonl', import.meta.url), 'utf8')).trim().split('\n').map(JSON.parse).filter(x => x.kind === 'event')
  const session = { id: 'session-dev', owner_epoch: 3, owner: 'reconciling' }
  const before = events.filter(x => x.seq <= 14)
  assert.deepEqual(handbackProgress(before, session, 'run-work').missing, ['产物'])
  assert.equal(handbackProgress(before, session, 'another-run').confirmed, undefined)
  assert.equal(handbackProgress(events, { ...session, owner: 'automation', owner_epoch: 4 }, 'run-work').complete, true)
})

test('a timeline receipt opens only its recorded product in the same project and execution', async () => {
  const { timelineTarget } = await import('../src/workflow-model.js')
  const task = { id: 't', employee_id: 'owner' }
  const run = { id: 'r', task_id: 't' }
  const product = { project_id: 'p', execution_id: 'r', artifact_id: 'a', locator: 'output', version: '2' }
  const snapshot = { project: { id: 'p' }, tasks: [task], executions: [run], artifacts: [
    { ...product, project_id: 'q' }, { ...product, execution_id: 'other' }, { ...product, version: '1' }, product,
  ] }
  const event = { event: 'step.recorded', project_id: 'p', data: { task_id: 't', step: {
    execution_id: 'r', output: { locator: 'output', version: '2' },
  } } }
  assert.deepEqual(timelineTarget(snapshot, event), { task, run, artifact: product })
  assert.equal(timelineTarget(snapshot, { ...event, project_id: 'q' }), null)
  assert.equal(timelineTarget(snapshot, event, 'reviewer-of-another-task'), null)
  const unrelated = { id: 'other', task_id: 'different-task' }
  const otherTask = { ...event, data: { ...event.data, candidate_execution_id: unrelated.id } }
  assert.equal(timelineTarget({ ...snapshot, executions: [run, unrelated] }, otherTask).artifact, undefined)
  event.data.step.output.version = 'absent'
  assert.equal(timelineTarget(snapshot, event).artifact, undefined)
  const dispatch = { project_id: 'p', event: 'execution.reserved', data: { execution: run } }
  assert.deepEqual(timelineTarget(snapshot, dispatch), { task, run, artifact: undefined })
})

test('coordinators see only their open project, and personal and executor scopes stay separate', async () => {
  const { projectWorkbench } = await import('../src/project-workbench.js')
  const projects = ['p','q'].map(id => ({ id }))
  const reads = []
  const panel = projectWorkbench({
    api: () => ({}), escape: String, redraw() {}, visible: () => false,
    workspace: () => ({ projects: [], employees: [] }),
    call: async req => {
      const id = req.data.project_id
      reads.push(id)
      const task = { id: id + '-task', instructions: id + '-private-work', employee_id: id + '-worker' }
      const run = { id: id + '-run', task_id: task.id, employee_id: task.employee_id }
      const event = { seq: 1, project_id: id, event: 'execution.reserved', source: { kind: 'coordinator' }, data: { execution: run } }
      if (req.op === 'events.read') return { events: [event] }
      return { project: projects.find(p => p.id === id), tasks: [task], executions: [run], objectives: [], through_seq: 1 }
    },
  })
  const manager = { id: 'manager', project_id: 'p' }
  try {
    await panel.open('q')
    await panel.open('p')
    assert.match(panel.managerTimeline(manager), /p-private-work/)
    assert.doesNotMatch(panel.managerTimeline(manager), /q-private-work/)
    panel.action('timeline-scope', JSON.stringify(['manager', 'self']))
    assert.doesNotMatch(panel.managerTimeline(manager), /private-work/)
    assert.match(panel.timeRows('p-worker'), /p-private-work/)
    assert.doesNotMatch(panel.timeRows('q-worker'), /private-work/)
    await panel.open('q')
    assert.doesNotMatch(panel.managerTimeline(manager), /private-work/)
    assert.match(panel.managerTimeline({ id: 'another', project_id: 'q' }), /q-private-work/)
    assert.deepEqual(reads, ['q','q','p','p','q','q'])
  } finally {
    await panel.open('')
  }
})

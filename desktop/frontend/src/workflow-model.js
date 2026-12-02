import { command } from './onboarding.js'

const ref = (o) => ({ id: o.id, revision: o.revision })
const key = (prefix) => prefix + '-' + crypto.randomUUID()
const lines = (s) =>
  s
    .split('\n')
    .map((x) => x.trim())
    .filter(Boolean)

export function objectiveRequest(
  project,
  mode,
  original,
  acceptance,
  constraints,
  prior,
) {
  if (
    !['fixed', 'loop'].includes(mode) ||
    !original.trim() ||
    !lines(acceptance).length
  )
    throw Error('请填写目标原文与验收条件。')
  const objective = {
    id: prior?.id || key('objective'),
    revision: (prior?.revision || 0) + 1,
    mode,
    original,
    acceptance: lines(acceptance),
    constraints: lines(constraints),
    source: { kind: 'user', ref: key('confirmation') },
    recorded_at: new Date().toISOString(),
  }
  return command('goal.record', {
    project_id: project,
    expected_revision: objective.revision - 1,
    objective,
  })
}

export function cycleRequest(
  project,
  mission,
  previous,
  { stage, trigger, evidence, feedback },
) {
  if (!stage.trim() || !trigger.trim() || !evidence)
    throw Error('请填写触发原因、阶段目标并选择观察证据。')
  const cycle = {
    id: key('cycle'),
    revision: 1,
    mission: ref(mission),
    stage: { id: key('stage'), revision: 1 },
    stage_goal: stage,
    state: 'running',
    observations: [evidence],
    feedback: [],
    next_trigger: null,
  }
  const cycles = [...(previous?.cycles || []), cycle]
  const revision = previous?.revision || 0
  return command('loop.record', {
    project_id: project,
    expected_revision: revision,
    loop: {
      mission: ref(mission),
      revision: revision + 1,
      state: 'running',
      cycles,
    },
  })
}

export function waitRequest(project, loop, evidence, condition) {
  if (
    !condition.trim() ||
    !evidence ||
    loop.state !== 'running' ||
    !loop.cycles.length
  )
    throw Error('请填写下次唤醒条件并选择本轮反馈证据。')
  const cycles = loop.cycles.map((c, i) =>
    i === loop.cycles.length - 1
      ? {
          ...c,
          revision: c.revision + 1,
          state: 'completed',
          feedback: [...c.feedback, evidence],
          next_trigger: condition,
        }
      : c,
  )
  return command('loop.record', {
    project_id: project,
    expected_revision: loop.revision,
    loop: { ...loop, revision: loop.revision + 1, state: 'waiting', cycles },
  })
}
export function planRequest(
  project,
  objective,
  cycle,
  employee,
  instructions,
  acceptance,
) {
  if (!employee || !instructions.trim() || !lines(acceptance).length)
    throw Error('请选择执行员工，填写工作说明和验收条件。')
  if (objective.mode === 'loop' && (!cycle || cycle.state !== 'running'))
    throw Error('请先启动本轮周期。')
  const id = key('task')
  const step = {
    id: key('work'),
    revision: 1,
    kind: 'work',
    depends_on: [],
    state: 'pending',
    actor_id: null,
    input: null,
    output: null,
    evidence: [],
    execution_id: null,
    target_before: null,
  }
  return command('task.plan', {
    project_id: project.id,
    task: {
      id,
      project_id: project.id,
      employee_id: employee,
      objective: ref(objective),
      cycle_id: cycle?.id ?? null,
      stage: cycle?.stage ?? null,
      state: 'queued',
      workspace: {
        id: key('workspace'),
        root: project.roots[0],
        branch: null,
        target_branch: null,
      },
      steps: [
        step,
        {
          ...step,
          id: key('acceptance'),
          kind: 'acceptance',
          depends_on: [step.id],
        },
      ],
      instructions,
      acceptance: lines(acceptance),
      inputs: [],
    },
  })
}

export function goalSignoffs(snapshot, events, projectID, goal) {
  const records =
    snapshot.goal_acceptances ??
    events
      .filter(
        (event) =>
          event.event === 'goal.accepted' && event.project_id === projectID,
      )
      .map((event) => event.data)
  const history = records
    .filter(
      (record) =>
        record.project_id === projectID && record.objective.id === goal?.id,
    )
    .sort((a, b) => b.objective.revision - a.objective.revision)
  return {
    history,
    current: history.find(
      (record) => record.objective.revision === goal?.revision,
    ),
  }
}

export function signoffChoices(tasks, goal, condition) {
  const choices = []
  for (const task of tasks) {
    if (
      task.objective.id !== goal.id ||
      task.objective.revision !== goal.revision ||
      task.state !== 'completed' ||
      !task.acceptance.includes(condition)
    )
      continue
    for (const step of task.steps) {
      if (
        step.kind !== 'acceptance' ||
        step.state !== 'succeeded' ||
        !step.execution_id ||
        !step.input
      )
        continue
      for (const proof of step.evidence) {
        if (
          proof.outcome !== 'passed' ||
          proof.artifact.locator !== step.input.locator ||
          proof.artifact.version !== step.input.version
        )
          continue
        choices.push({
          label: proof.summary,
          item: {
            condition,
            task_id: task.id,
            step: ref(step),
            execution_id: step.execution_id,
            artifact: proof.artifact,
            evidence_id: proof.id,
          },
        })
      }
    }
  }
  return choices
}

export function signoffRequest(project, goal, tasks, selected) {
  const items = goal.acceptance.map((condition, i) => {
    const choice = signoffChoices(tasks, goal, condition).find(
      (c) => JSON.stringify(c.item) === selected['proof' + i],
    )
    if (!choice) throw Error('每项条件均需选择当前版本的通过回执。')
    return choice.item
  })
  return command('goal.accept', {
    project_id: project,
    objective: ref(goal),
    source: { kind: 'user', ref: key('signoff') },
    items,
  })
}

export function latestObjectives(snapshot) {
  const result = new Map()
  for (const o of snapshot.objectives) {
    if (!result.has(o.id) || o.revision > result.get(o.id).revision)
      result.set(o.id, o)
  }
  return [...result.values()]
}

export async function loadProject(project, call) {
  const snap = await call(command('project.read', { project_id: project }))
  const events = []
  let cursor = 0
  while (cursor < snap.through_seq) {
    const before = cursor
    const page = await call(
      command('events.read', {
        project_id: project,
        after_seq: cursor,
        limit: 100,
      }),
    )
    for (const event of page.events) {
      if (
        event.project_id !== project ||
        event.seq <= cursor ||
        event.seq > snap.through_seq
      )
        continue
      if (event.seq !== cursor + 1)
        throw Error('项目事件页不连续，请重新读取。')
      events.push(event)
      cursor = event.seq
    }
    if (
      cursor < snap.through_seq &&
      (cursor === before || !page.has_more || page.next_seq !== cursor)
    )
      throw Error('事件水位未对齐，请重新读取。')
  }
  return { snap, events }
}

export function canStopExecution(run) {
  return (
    ['starting', 'running', 'waiting_input', 'waiting_quota'].includes(
      run?.state,
    ) &&
    ['codex', 'antigravity', 'claude'].includes(run.initial_config?.harness)
  )
}

export function stopRequest(project, run) {
  if (run?.project_id !== project || !canStopExecution(run))
    throw Error('此执行当前无法申请停止。')
  return command(
    'execution.stop',
    { project_id: project, execution_id: run.id },
    'stop-' + run.id,
  )
}

export function timelineEvents(snapshot, events, employee) {
  if (!employee) return events
  const owner = new Map(snapshot.executions.map(run => [run.id, run.employee_id]))
  const assigned = new Set(snapshot.tasks.filter(task => task.employee_id === employee).map(task => task.id))
  return events.filter(({data}) => {
    const execution = data.execution_id || data.execution?.id || data.step?.execution_id
    if (execution) return owner.get(execution) === employee
    if (owner.has(data.id)) return owner.get(data.id) === employee
    return assigned.has(data.task_id || data.task?.id || data.id)
  })
}

// Resolve within this project snapshot. A receipt links to an artifact only
// when its own recorded ID or version identifies that exact product.
export function timelineTarget(snapshot, event, employee) {
  if (!snapshot || snapshot.project.id !== event.project_id) return null
  const d = event.data
  const runID = d.execution_id || d.execution?.id || d.step?.execution_id
  const run = snapshot.executions.find(r => r.id === runID)
  const taskID = run?.task_id || d.task_id || (event.event === 'task.planned' && d.id)
  const task = snapshot.tasks.find(t => t.id === taskID)
  if (!task || (employee && task.employee_id !== employee)) return null
  const sourceRun = d.candidate_execution_id
    ? snapshot.executions.find(r => r.id === d.candidate_execution_id && r.task_id === task.id)
    : run
  const products = (snapshot.artifacts || []).filter(a => a.project_id === event.project_id && a.execution_id === sourceRun?.id)
  const refs = [d.step?.output, d.step?.input, ...(d.evidence || []).map(p => p.artifact)].filter(Boolean)
  const artifact = event.event === 'artifact.registered'
    ? products.find(a => a.artifact_id === d.artifact_id && a.locator === d.locator && a.version === d.version)
    : products.find(a => refs.some(ref => ref.locator === a.locator && ref.version === a.version))
  return { task, run, artifact }
}

export function gitPlanRequest(project, objective, cycle, values, workspace) {
  const rule = project.git_delivery || { revision: 0, target_branch: values.target, reviewer_id: null, acceptance: [] }
  const members = workspace.employees.filter(emp => emp.project_id === project.id && !emp.archived)
  const developer = members.find(emp => emp.id === values.employee)
  const position = workspace.positions.find(pos => pos.id === developer?.position_id)
  if (!rule.target_branch) throw Error('请选择本地目标分支。')
  if (position?.level !== 'executor' || !members.some(emp => emp.id === values.acceptor))
    throw Error('请选择项目中的开发员工与验收员工。')
  const artifact = values.artifact?.trim() || ''
  if (!project.roots.includes(values.root)) throw Error('请选择已登记的项目目录。')
  if (artifact.startsWith('-') || /[:\\]/.test(artifact) || artifact.split('/').some(part => !part || part === '.' || part === '..'))
    throw Error('候选文件须为仓库内的相对路径，如 docs/notice.txt。')
  const conditions = [...new Set([...rule.acceptance, ...lines(values.acceptance)])]
  const req = planRequest(project, objective, cycle, developer.id, values.instructions, conditions.join('\n'))
  const task = req.data.task
  task.workspace.root = values.root
  task.workspace.target_branch = rule.target_branch
  task.git_delivery = { project_revision: rule.revision, repository_root: values.root, reviewer_id: rule.reviewer_id,
    acceptor_id: values.acceptor, artifact_path: artifact }
  const [work, accept] = task.steps
  const next = (kind, depends_on) => ({ ...work, kind, id: key(kind), depends_on })
  const review = next('review', [work.id])
  const merge = next('merge', [accept.id, review.id])
  task.steps = [work, accept, review, merge, next('verify_target', [merge.id])]
  return req
}

export function quotaHistory(snapshot, events, taskID) {
  const runs = snapshot.executions.filter(run => run.task_id === taskID)
  const exhausted = new Set(events.filter(event => event.event === 'execution.state' &&
    event.data.state === 'waiting_quota').map(event => event.data.execution_id))
  const started = new Set(events.filter(event => event.event === 'execution.started')
    .map(event => event.data.execution_id))
  const observations = events.filter(event => event.event === 'resource.observed')
    .map(event => event.data).filter(fact => fact.measure === 'quota' && fact.scope === 'remaining' && !fact.estimated)
  return runs.filter(run => run.state === 'waiting_quota' || exhausted.has(run.id)).map(original => {
    const channel = original.initial_config.channel_id
    const sample = observations.filter(fact => fact.channel_id === channel)
      .reduce((latest, fact) => !latest || Date.parse(fact.sampled_at) >= Date.parse(latest.sampled_at) ? fact : latest, null)
    const descendants = new Set([original.id])
    const next = []
    for (const run of runs) {
      if (descendants.has(run.previous_execution_id)) {
        descendants.add(run.id)
        next.push({ run, started: started.has(run.id) })
      }
    }
    const planned = snapshot.handoffs?.filter(h => h.from_execution_id === original.id).at(-1)?.to_employee_id
    return { original, sample, next, planned }
  })
}

export function employeeActivity(snapshot, events, employee) {
  const priorities = [
    ['running', 'starting', 'stop_requested'],
    ['waiting_input', 'waiting_quota', 'waiting', 'awaiting_acceptance', 'blocked'],
    ['reserved', 'queued'],
  ]
  const rank = state => {
    const i = priorities.findIndex(group => group.includes(state))
    return i < 0 ? priorities.length : i
  }
  const latest = new Map()
  for (const event of events) {
    for (const key of [event.data.execution_id, event.data.task_id])
      if (key) latest.set(key, event.seq)
  }
  const activities = []
  for (const task of snapshot.tasks) {
    const add = (state, id) => activities.push({ state, task, seq: latest.get(id) || 0 })
    if (task.employee_id === employee) add(task.state, task.id)
    for (const run of snapshot.executions)
      if (run.employee_id === employee && run.task_id === task.id) add(run.state, run.id)
  }
  return activities.sort((a, b) => rank(a.state) - rank(b.state) || b.seq - a.seq)[0]
}

export function handbackProgress(events, session, run) {
  const epoch = session.owner_epoch - (session.owner === 'automation' ? 1 : 0)
  if (session.owner === 'human') return null
  const request = events.findLast(({ event, data }) => event === 'session.owner' &&
    data.session_id === session.id && data.owner === 'reconciling' && data.owner_epoch === epoch)
  if (!request) return null
  const report = events.findLast(({ event, data, seq }) => seq > request.seq && event === 'execution.reconciled' &&
    data.execution_id === run && data.session_id === session.id && data.request_id === request.data.request_id && data.owner_epoch === epoch)
  const scopes = { messages: '原生消息', workspace: '工作区', artifacts: '产物', task: '任务' }
  const missing = Object.entries(scopes).filter(([key]) => report?.data[key] !== 'verified').map(([, name]) => name)
  const complete = session.owner === 'automation' && ['continue_original', 'already_done'].includes(report?.data.decision) && !missing.length
  return { request: request.data.request_id, complete, missing, confirmed: report?.occurred_at, detail: report?.data.summary }
}

import { command } from './onboarding.js'
import {
  objectiveRequest,
  signoffRequest,
  canStopExecution,
  stopRequest,
  signoffChoices,
  goalSignoffs,
  cycleRequest,
  waitRequest,
  latestObjectives,
  loadProject,
  planRequest,
  timelineEvents,
  timelineTarget,
  gitPlanRequest,
  quotaHistory,
  employeeActivity,
  handbackProgress,
} from './workflow-model.js'

const labels = {
  fixed: '固定目标',
  loop: 'Loop 使命',
  running: '运行中',
  waiting: '等待',
  queued: '已排队',
  reserved: '已登记，等待启动',
  starting: '启动中',
  awaiting_acceptance: '待验收',
  waiting_input: '等待输入',
  waiting_quota: '等待额度',
  planned: '已规划',
  pending: '待执行',
  claimed: '已领取',
  succeeded: '已通过',
  failed: '失败',
  completed: '已完成',
  blocked: '受阻',
  paused: '已暂停',
  stop_requested: '已请求停止，等待执行结束',
  stopped: '已停止',
  exited: '已退出',
  launch_unconfirmed: '启动待确认',
  automation: '自动',
  human: '人工',
  reconciling: '正在对账',
  work: '执行',
  acceptance: '验收',
  review: '审查',
  merge: '合并',
  verify_target: '核验目标',
}
const eventsZh = {
  'observation.changed': '桌面观测已恢复',
  'goal.recorded': '目标已记录',
  'loop.recorded': '周期变更',
  'task.planned': '任务已规划',
  'execution.reserved': '派发已记录',
  'execution.dispatched': '派发已记录',
  'execution.started': '执行已启动',
  'config.sync': '员工配置变更',
  'artifact.registered': '产物已登记',
  'execution.state': '执行进展',
  'step.recorded': '步骤回执',
  'task.state': '任务状态',
  'session.bound': '原生会话已绑定',
  'session.owner': '会话属主变更',
  'goal.accepted': '目标签收',
}
const loc = (t) => (t ? new Date(t).toLocaleString() : '未知')
const title = (s) => labels[s] || s
const person = (ws, id) => ws?.employees.find((e) => e.id === id)?.name || id

export function projectWorkbench({
  api,
  call,
  workspace,
  escape: e,
  redraw,
  visible,
  platform = globalThis.navigator?.platform || '',
}) {
  let projectID = '',
    selected = '',
    data = null,
    error = '',
    pending = false,
    generation = 0,
    timer,
    form = '',
    draft = {},
    gitBranches = [],
    preview = null,
    review = null
  const personalTimelines = new Set()
  let timelineDetail = null
  let cache = new Map(),
    outbox = null
  const current = () =>
    latestObjectives(data?.snap || { objectives: [] }).find(
      (g) => g.id === selected,
    )
  const loop = () =>
    data?.snap.loops
      .filter((l) => l.mission.id === selected)
      .sort((a, b) => b.revision - a.revision)[0]
  const members = () =>
    workspace()?.employees.filter(
      (m) => m.project_id === projectID && !m.archived,
    ) || []
  const button = (a, label, id = '') =>
    `<button type="button" data-proj="${e(a)}" data-id="${e(id)}" ${pending ? 'disabled' : ''}>${e(label)}</button>`
  const field = (name, label, multi = false) =>
    `<label>${e(label)}${multi ? `<textarea name="${name}" rows="3">${e(draft[name] || '')}</textarea>` : `<input name="${name}" value="${e(draft[name] || '')}">`}</label>`
  const option = (k, l, v) =>
    `<option value="${e(k)}" ${v === k ? 'selected' : ''}>${e(l)}</option>`
  const select = (name, label, choices) =>
    `<label>${e(label)}<select name="${name}" required><option value="">请选择</option>${choices.map(([k, v]) => option(k, v, draft[name])).join('')}</select></label>`
  const note = (summary, tag) => {
    if (!summary.trim()) throw Error('请记录实际观察或反馈。')
    const id = crypto.randomUUID()
    return {
      id,
      source: { kind: 'user', ref: 'note:' + id },
      artifact: { locator: 'user-note:' + id, version: '1' },
      outcome: 'observed',
      summary: tag + ' · ' + summary,
      checked_at: new Date().toISOString(),
    }
  }
  const schedule = () => {
    clearTimeout(timer)
    if (projectID || workspace()?.projects?.length)
      timer = setTimeout(async () => {
        if (!pending && !form && visible()) await refresh(false)
        schedule()
      }, 2500)
  }
  async function refresh(force = true) {
    const key = projectID,
      turn = ++generation
    if (!key) {
      try {
        const all = await Promise.all(
          (workspace()?.projects || []).map(async (p) => [
            p.id,
            await loadProject(p.id, call),
          ]),
        )
        if (turn !== generation || projectID) return
        const changed = all.some(
          ([id, v]) => cache.get(id)?.snap.through_seq !== v.snap.through_seq,
        )
        for (const [id, v] of all) cache.set(id, v)
        const hadError = !!error
        error = ''
        if (force || changed || hadError) redraw()
      } catch (err) {
        if (turn === generation) {
          error = String(err.message || err)
          redraw()
        }
      }
      return
    }
    try {
      const result = await loadProject(key, call)
      if (turn !== generation || projectID !== key) return
      const changed =
        !data || data.snap.through_seq !== result.snap.through_seq || error
      data = result
      cache.set(key, result)
      error = ''
      if (!current()) selected = latestObjectives(result.snap)[0]?.id || ''
      if (force || changed) redraw()
    } catch (err) {
      if (turn === generation && projectID === key) {
        error = String(err.message || err)
        redraw()
      }
    }
  }
  async function open(id) {
    timelineDetail = null
    if (projectID !== id) {
      projectID = id
      data = cache.get(id) || null
      selected = ''
      form = ''
      draft = {}
      error = ''
      preview = null
      outbox = null
    }
    await refresh()
    schedule()
  }
  function receipts(tasks) {
    const rows = []
    for (const task of tasks)
      for (const step of task.steps || [])
        for (const proof of step.evidence || [])
          rows.push({ proof, run: step.execution_id, task })
    for (const row of data?.snap.execution_updates || []) {
      const task = tasks.find((t) =>
        data.snap.executions.some(
          (r) => r.task_id === t.id && r.id === row.execution_id,
        ),
      )
      if (task)
        for (const proof of row.evidence || [])
          rows.push({ proof, run: row.execution_id, task })
    }
    return rows.filter(
      (v, i) =>
        rows.findIndex((r) => r.run === v.run && r.proof.id === v.proof.id) ===
        i,
    )
  }
  function loopProofs() {
    return receipts(data.snap.tasks.filter((t) => t.objective.id === selected))
      .map((entry) => entry.proof)
      .filter((p) => ['observed', 'passed'].includes(p.outcome))
  }
  function proofPicker() {
    const choices = loopProofs()
    if (!choices.length) return ''
    return (
      '<label>关联本项目的执行证据<select name="recordedProof"><option value="">使用填写的用户观察</option>' +
      choices
        .map((p) => option(p.id, p.summary, draft.recordedProof))
        .join('') +
      '</select></label>'
    )
  }
  function feedbackProof(values, text, tag) {
    if (!values.recordedProof) return note(text, tag)
    const proof = loopProofs().find((p) => p.id === values.recordedProof)
    if (!proof) throw Error('关联证据已改变，请重新选择。')
    return proof
  }
  function evidences(tasks, employeeID) {
    const taskIDs = new Set(tasks.map((task) => task.id))
    const runs = new Set(
      data.snap.executions
        .filter((run) => taskIDs.has(run.task_id) && (!employeeID || run.employee_id === employeeID))
        .map((run) => run.id),
    )
    const artifacts = (data.snap.artifacts || []).filter(
      (a) => a.project_id === projectID && runs.has(a.execution_id),
    )
    const evidence = receipts(tasks).filter(row => !employeeID || runs.has(row.run)).map(
      ({ proof: p }) =>
        `<div class="card"><strong>${e(p.summary)}</strong><small>${e(p.outcome)} · ${e(p.source.kind)} · ${e(p.artifact.version)}</small></div>`,
    )
    const files = artifacts.map(
      (a) =>
        `<div class="card"><strong>${e(a.locator)}</strong><small>版本 ${e(a.version)}</small>${button('artifact', '查看产物', JSON.stringify([a.execution_id, a.artifact_id]))}</div>`,
    )
    return [...evidence, ...files].join('') || '<p>暂无已记账的产物或证据。</p>'
  }
  function decisionHistory(task) {
    const rows = data.events.filter(
      (event) =>
        event.event === 'step.recorded' &&
        event.data.task_id === task.id &&
        event.data.step.kind === 'acceptance',
    )
    if (!rows.length) return ''
    const decisions = rows.flatMap(({ data: record }) =>
      record.step.evidence
        .filter((proof) => proof.source.kind === 'user')
        .map((proof) => {
          const product = (data.snap.artifacts || []).find(
            (a) =>
              a.project_id === projectID &&
              a.locator === proof.artifact.locator &&
              a.version === proof.artifact.version &&
              data.snap.executions.some(
                (r) => r.id === a.execution_id && r.task_id === task.id,
              ),
          )
          return `<li><strong>${proof.outcome === 'passed' ? '通过' : '退回'} · ${e(loc(proof.checked_at))}</strong><p>${e(proof.summary)}</p><small>目标 v${e(record.objective.revision)} · 验收步骤 v${e(record.step.revision)} · 产物版本 ${e(proof.artifact.version)}</small>${product ? button('artifact', '查看此次候选', JSON.stringify([product.execution_id, product.artifact_id])) : ''}</li>`
        }),
    )
    return decisions.length
      ? '<details><summary>验收决定记录</summary><ol>' +
          decisions.join('') +
          '</ol></details>'
      : ''
  }
  function quotaPanel(task) {
    return quotaHistory(data.snap, data.events, task.id).map(({ original, sample, next, planned }) => {
      const channel = original.initial_config.channel_id
      const samples = { exhausted: '已用尽', available: '可用', unknown: '未知' }
      return `<section class="card"><h4>额度与接手</h4>
        <p>等待渠道 ${e(channel)} · 原员工 ${e(person(workspace(), original.employee_id))}</p>
        <small>${e(original.id)} · ${e(title(original.state))}</small>
        <p>渠道最近检查 · ${sample ? e(loc(sample.sampled_at)) + ' · ' + e(samples[sample.status] || '未知') : '未知'}<br>下次检查 · 未知</p>
        ${next.map(({ run, started }) => `<p>${run.employee_id === original.employee_id ? '原员工续接' : '替补'} · ${e(person(workspace(), run.employee_id))} · ${e(run.initial_config.channel_id)}<small>${e(run.id)} · ${started ? '已实际启动' : '已预留，尚无启动回执'} · ${e(title(run.state))}</small></p>`).join('')}
        ${!next.length && planned ? '<p>计划接手 · ' + e(person(workspace(), planned)) + ' · 尚无执行预留</p>' : ''}
        ${!next.length && !planned ? '<p>尚无后续执行记录。</p>' : ''}
        <button data-page="settings">查看额度策略</button></section>`
    }).join('')
  }
  function gitReceipts(task) {
    if (!task.workspace.target_branch) return ''
    const records = task.steps.filter(s => ['succeeded', 'failed'].includes(s.state))
    const blocked = {
      target_dirty: '目标工作区有未提交的改动',
      target_changed: '目标分支已移动',
      target_conflicted: '目标工作区存在合并冲突',
      target_operation_in_progress: '目标工作区有进行中的 Git 操作',
      target_merge_pending: '目标工作区尚有待完成的合并',
      target_checkout_changed: '目标工作区已切换分支',
      target_checkout_unavailable: '目标工作区不可用',
      non_fast_forward: '无法将目标分支快进到已签收版本',
    }
    const issue = records.find(s => s.kind === 'merge' && s.state === 'failed')?.evidence
      .find(p => p.summary.startsWith('Local Git merge requires attention: '))?.summary
    const material = records.some(step => step.state === 'failed' && step.evidence.some(proof =>
      proof.summary.startsWith('project_material_blocked:') || proof.summary === 'Local Git merge requires attention: project_material_blocked'))
    const reason = issue && (blocked[issue.split(': ').at(-1)] || issue)
    return `<section><h4>Git 交付</h4><p>工作分支 ${e(task.workspace.branch)} · 目标分支 ${e(task.workspace.target_branch)}</p>${material ? '<p role="status">Git 交付受阻。本次候选包含未获上传许可的项目资料。请将资料保留在本地。返回目标，重新规划 Git 交付，仅纳入获准交付的更改。</p>' : reason ? '<p role="status">合入受阻 · ' + e(reason) + '</p>' : ''}${records.map(s => {
      const actor = person(workspace(), s.actor_id)
      return `<details><summary>${e(title(s.kind))} · ${e(title(s.state))}${actor ? ' · ' + e(actor) : ''}</summary>
        ${s.input ? '<p>输入版本 ' + e(s.input.version) + '</p>' : ''}
        ${s.output ? '<p>输出版本 ' + e(s.output.version) + '</p>' : ''}
        ${s.target_before ? '<p>合入前版本 ' + e(s.target_before.version) + '</p>' : ''}
        ${s.evidence.map(p => '<p>' + e(p.summary) + ' · ' + e(loc(p.checked_at)) + '</p>').join('')}
      </details>`
    }).join('')}</section>`
  }
  function observationGaps(run) {
    const gaps = data.snap.observations?.find(o => o.execution_id === run.id)?.gaps || []
    if (!gaps.length) return ''
    const firstRead = data.events.find(event => event.event === 'observation.changed' &&
      event.source.ref === 'desktop-project-first-read' && event.data.execution_id === run.id)
    return gaps.map(g => {
      const first = firstRead && firstRead.data.last_sync_at === g.to
      return `<small><strong>${first ? '首次读回 · 此前无桌面确认记录' : '桌面观测空窗'}</strong></small>
        <small>${first ? '首条独立记录' : '上次确认'} · ${e(loc(g.from))}</small>
        <small>重开读回 · ${e(g.to ? loc(g.to) : '待确认')}</small>
        <small>补取来源 · ${e(g.reason)}</small>`
    }).join('')
  }
  function taskCards(tasks) {
    return (
      tasks
        .map(
          (t) =>
            `<section class="card"><h3>${e(t.instructions)}</h3><p>${e(person(workspace(), t.employee_id))} · ${e(title(t.state))} · 目标 v${e(t.objective.revision)}</p>${t.steps
              .map((s) => {
                const r = data.snap.executions
                  .filter(
                    (x) =>
                      x.task_id === t.id &&
                      x.step?.id === s.id &&
                      x.step.revision === s.revision,
                  )
                  .at(-1)
                const ready =
                  (!t.git_delivery || s.kind === 'work') &&
                  !workspace().employees.find(emp => emp.id === t.employee_id)?.archived &&
                  s.state === 'pending' &&
                  !r &&
                  s.depends_on.every((id) =>
                    t.steps.some(
                      (step) => step.id === id && step.state === 'succeeded',
                    ),
                  )
                const inspect =
                  s.kind === 'acceptance' &&
                  s.state === 'claimed' &&
                  r?.state === 'exited'
                return `<div class="channel-row"><span>${e(title(s.kind))} · ${e(title(s.state))}${r ? `<small>${e(r.id)} · ${e(title(r.state))}</small>${observationGaps(r)}` : ''}</span>${canStopExecution(r) ? button('stop', '停止执行', r.id) : ''}${ready ? button('dispatch', s.kind === 'acceptance' ? '派发验收' : '派发', JSON.stringify([t.id, s.id])) : ''}${inspect ? button('inspect', '核对候选产物', JSON.stringify([t.id, s.id])) : ''}</div>`
              })
              .join('')}${quotaPanel(t)}${gitReceipts(t)}${decisionHistory(t)}</section>`,
        )
        .join('') || '<p>暂无已规划任务。</p>'
    )
  }
  function timelinePage(scope) {
    if (!timelineDetail || timelineDetail.scope !== scope) return ''
    const { target, event, text, failure } = timelineDetail
    const { task, run, artifact } = target
    const lines = artifact
      ? `<h3>产物内容</h3><p class="mono">${e(artifact.locator)}</p><small class="mono">版本 ${e(artifact.version)}</small>
        ${failure ? '<p role="alert">' + e(failure) + '</p>' : text === null ? '<p>正在读取产物。</p>' : '<pre>' + e(text) + '</pre>'}`
      : `<p>${e(person(workspace(), task.employee_id))} · ${e(title(task.state))}</p>
        <h4>验收条件</h4><ul>${task.acceptance.map(v => '<li>' + e(v) + '</li>').join('')}</ul>
        <h4>任务步骤</h4><ul>${task.steps.map(s => '<li>' + e(title(s.kind)) + ' · ' + e(title(s.state)) + '</li>').join('')}</ul>`
    return `${button('timeline-back', '返回时间线')}<section class="card"><h3>${e(task.instructions)}</h3>
      <small>任务 ${e(task.id)}${run ? ' · 执行 ' + e(run.id) : ''}</small>
      <small>${e(eventsZh[event.event] || event.event)} · #${e(event.seq)}</small>${lines}</section>`
  }
  function controllerTimeline() {
    const detail = timelinePage('controller')
    if (detail) return detail
    const projects = workspace()?.projects || []
    const rows = projects.flatMap((p) =>
      (cache.get(p.id)?.events || []).map((x) => ({ x, project: p.name })),
    )
    rows.sort(
      (a, b) =>
        a.x.recorded_at.localeCompare(b.x.recorded_at) || a.x.seq - b.x.seq,
    )
    return (
      (error ? '<p role="alert">' + e(error) + '</p>' : '') +
      (rows.length
        ? '<ol class="timeline">' +
          rows.map(({ x, project }) => eventRow(x, project, 'controller')).join('') +
          '</ol>'
        : '')
    )
  }
  function eventRow(x, project, scope) {
    const viewer = scope.startsWith('employee-') ? scope.slice('employee-'.length) : null
    const target = timelineTarget(cache.get(x.project_id)?.snap, x, viewer)
    const label = target && (target.artifact ? '查看产物' : '查看任务')
    const link = target ? button('timeline-entry', label, JSON.stringify([scope, x.project_id, x.seq])) : ''
    const binding = target ? `<small>${e(person(workspace(), target.run?.employee_id || target.task.employee_id))} · ${e(target.task.instructions)}</small>` : ''
    const stopState =
      x.event === 'execution.state' &&
      ['stop_requested', 'stopped'].includes(x.data.state)
    if (x.event === 'config.sync') {
      const fields = { duty_prompt: '职责', model: '模型', harness: 'CLI', channel_id: '渠道' }
      const statuses = { saved: '已保存', pending: '待应用', submitted: '已提交，待确认', effective: '已应用', failed: '应用失败', next_execution: '下次执行生效' }
      const d = x.data
      const status = d.field === 'duty_prompt' && d.status === 'next_execution'
        ? '已保存，本次未送达，下次新执行使用'
        : statuses[d.status] || d.status
      return `<li><time>${e(loc(x.occurred_at || x.recorded_at))}</time><strong>员工配置变更 · ${e(fields[d.field] || d.field)} · ${e(status)}</strong><small>${project ? e(project) + ' · ' : ''}执行 ${e(d.execution_id)} · 配置 v${e(d.revision)} · #${e(x.seq)}</small><p>${e(d.value)}</p>${binding}${link}</li>`
    }
    const detail = stopState
      ? title(x.data.state) + ' · ' + x.data.execution_id
      : x.data.detail || title(x.data.step?.kind || x.data.state || '')
    return `<li><time>${e(loc(x.occurred_at || x.recorded_at))}</time><strong>${e(eventsZh[x.event] || x.event)}</strong><small>${project ? e(project) + ' · ' : ''}${e(detail)} · ${e(x.source.kind)} · #${x.seq}</small>${binding}${link}</li>`
  }
  function managerTimeline(employee) {
    if (employee.project_id !== data?.snap.project.id) return '<p>正在读取所管项目。</p>'
    const scope = 'manager-' + employee.id
    const detail = timelinePage(scope)
    if (detail) return detail
    const self = personalTimelines.has(employee.id)
    const choices = [['project', '所管项目', !self], ['self', '只看本人', self]]
    const filters = choices.map(([mode, label, active]) =>
      `<button type="button" data-proj="timeline-scope" data-id="${e(JSON.stringify([employee.id, mode]))}" aria-pressed="${active}">${label}</button>`).join('')
    return `<div class="tabs" role="group" aria-label="时间线范围">${filters}</div>` + timeRows(self ? employee.id : null, scope)
  }
  function timeRows(employee, scope = employee ? 'employee-' + employee : 'project') {
    const detail = timelinePage(scope)
    if (detail) return detail
    if (!data)
      return error
        ? '<p role="alert">' + e(error) + '</p>'
        : '<p>正在读取项目。</p>'
    const events = timelineEvents(data.snap, data.events, employee)
    return events.length
      ? `<ol class="timeline">${events.map((x) => eventRow(x, null, scope)).join('')}</ol>`
      : '<p>暂无已记录事件。</p>'
  }
  function employeeStatus(emp) {
    const project = cache.get(emp?.project_id)
    const activity = project && employeeActivity(project.snap, project.events, emp.id)
    return activity ? title(activity.state) + ' · ' + activity.task.instructions : emp?.work_summary || '暂无工作摘要'
  }
  function employeeCLI(emp) {
    const snap = cache.get(emp.project_id)?.snap
    const run = snap?.executions.filter(r => r.employee_id === emp.id).at(-1)
    const observation = snap?.observations.find(o => o.execution_id === run?.id)
    const connection = { connected: '已连接', disconnected: '已断开', reconciling: '核对中' }
    const rows = [
      ['配置模型', emp.config.model],
      ['配置渠道', emp.config.channel_id],
      ['最近执行', run?.id],
      ['执行模型', run?.initial_config.model],
      ['执行渠道', run?.initial_config.channel_id],
      ['执行状态', run && title(run.state)],
      ['最近确认', run?.last_confirmed_at && loc(run.last_confirmed_at)],
      ['观测连接', connection[observation?.connection]],
      ['最近同步', observation?.last_sync_at && loc(observation.last_sync_at)],
      ['思考强度', null],
      ['上下文占用', null],
    ]
    return '<dl>' + rows.map(([label, value]) => `<div><dt>${e(label)}</dt><dd>${e(value || '未知')}</dd></div>`).join('') + '</dl>' + nativeSessionPanel(emp, snap, run)
  }
  function canOpenWindowsNativeSession(run, session) {
    return run?.runner_id === 'local-project-runner' &&
      ['codex', 'claude', 'antigravity'].includes(session?.harness) &&
      /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/.test(session?.native_id)
  }
  function nativeSessionPanel(emp, snap, run) {
    const s = snap?.sessions.find(s => s.id === run?.session_id)
    if (!s?.native_id) return '<p>最近执行尚未确认原生会话。</p>'
    const mac = platform.startsWith('Mac')
    const linux = platform.startsWith('Linux')
    const windows = platform.startsWith('Win')
    if (!(mac || linux || windows) || !['claude', 'codex', 'antigravity'].includes(s.harness) ||
        (windows && !canOpenWindowsNativeSession(run, s)))
      return '<p>当前平台或上游没有可核实的原生会话入口。</p>'
    const terminal = mac ? 'macOS Terminal ' : windows ? 'Windows 控制台' : 'Linux 图形终端'
    const target = JSON.stringify([emp.id, run.id, s.id])
    if (s.harness === 'claude') {
      if (run.state !== 'exited') return '<p>Claude 后台执行尚未确认成功退出，暂不能重开终端会话。</p>'
      return button('reopen-claude-session', `原窗口已关闭，在 ${terminal}重开 Claude Code 会话`, target)
    }
    if (s.harness === 'antigravity') {
      if (run.state !== 'exited') return '<p>Antigravity 后台执行尚未确认成功退出，暂不能重开终端会话。</p>'
      return '<p>重开使用当前本机 Antigravity 配置。</p>' + button('reopen-antigravity-session', `原窗口已关闭，在 ${terminal}重开 Antigravity 会话`, target)
    }
    if (linux || windows) {
      if (run.state !== 'exited') return '<p>Codex 后台执行尚未确认成功退出，暂不能重开终端会话。</p>'
      return '<p>重开使用当前本机 Codex 配置。</p>' + button('reopen-codex-session', `原窗口已关闭，在 ${terminal}重开 Codex 会话`, target)
    }
    return button('open-native-session', '在 ChatGPT 桌面应用中打开 Codex 会话', target)
  }
  function employeePanel(emp, tab) {
    if (!data || (emp?.project_id && emp.project_id !== projectID))
      return '<p>请先选择该员工所属项目。</p>'
    const historical = new Set(data.snap.executions.filter(r => r.employee_id === emp.id).map(r => r.task_id))
    const tasks = data.snap.tasks.filter(t => t.employee_id === emp.id || historical.has(t.id))
    if (tab === '产物') return evidences(tasks, emp.id) + artifactView()
    if (tab === '任务')
      return (form === 'decision' ? bodyForm() : '') + taskCards(tasks)
    return timeRows(emp.id)
  }
  function ownerPanel(emp) {
    if (!data || !emp || emp.project_id !== projectID) return ''
    return data.snap.executions
      .filter((r) => r.employee_id === emp.id && r.session_id)
      .map((r) => {
        const s = data.snap.sessions.find((s) => s.id === r.session_id)
        if (!s) return ''
        const progress = handbackProgress(data.events, s, r.id)
        const handback = progress ? `<p role="status">${progress.complete ? '已交回自动执行' : progress.confirmed ? '已收到对账回执，等待核实' : '已提交交回，等待首次对账'} · 申请 ${e(progress.request)}</p>
          ${progress.missing.length ? '<p>尚待确认 · ' + e(progress.missing.join('、')) + '</p>' : ''}
          <p>最近对账确认 · ${e(loc(progress.confirmed))}</p>${progress.detail ? '<p>' + e(progress.detail) + '</p>' : ''}` : ''
        return `<h3>执行会话</h3><p class="mono">${e(s.native_id)}</p><p>${e(title(s.owner))} · 属主代数 ${e(s.owner_epoch)}</p>${handback}${s.owner === 'automation' ? button('take', '接管', s.id) : s.owner === 'human' ? button('return', '提交交回', s.id) : ''}`
      })
      .join('')
  }
  function artifactView() {
    return preview === null
      ? ''
      : `<section class="card"><h3>产物内容</h3><pre>${e(preview)}</pre>${button('close-artifact', '收起')}</section>`
  }
  function bodyForm() {
    let inputs
    const goal = current()
    if (['fixed', 'loop', 'revise'].includes(form)) {
      inputs =
        field(
          'original',
          form === 'loop' || (form === 'revise' && goal?.mode === 'loop')
            ? '使命原文'
            : '目标原文',
          true,
        ) +
        field('acceptance', '验收条件（每行一项）', true) +
        field('constraints', '约束（每行一项）', true)
    } else if (form === 'git-policy' || form === 'git-plan') {
      const project = data.snap.project
      const staff = members().map(x => [x.id, x.name])
      inputs = select('root', '项目目录', project.roots.map(path => [path, path]))
      const occupied = gitBranches.filter(b => !b.selectable)
      const occupiedNote = occupied.length ? '<p>已被其他工作树检出，无法自动合入：' + occupied.map(b => e(b.name)).join('、') + '</p>' : ''
      if (form === 'git-policy') {
        const available = gitBranches.filter(b => b.selectable)
        inputs += select('target', '目标分支', available.map(b => [b.name, b.name])) +
          occupiedNote + (available.length ? '' : '<p>请选择有可用目标分支的目录。其他工作树占用的分支无法接收此次自动合入。</p>') +
          select('reviewer', '审查安排', [['self', '开发员工自审'], ...staff]) +
          field('acceptance', '工程验收规则（每行一项）', true)
      } else {
        const rule = project.git_delivery
        const developers = members().filter(emp =>
          workspace().positions.some(p => p.id === emp.position_id && p.level === 'executor'))
        inputs += (rule ? `<p>工程约定 v${e(rule.revision)} · 目标分支 ${e(rule.target_branch)} · ${rule.reviewer_id ? '审查员工 ' + e(person(workspace(), rule.reviewer_id)) : '开发员工自审'}</p>` : select('target', '目标分支', gitBranches.filter(b => b.selectable).map(b => [b.name, b.name])) + occupiedNote + '<p>审查安排 · 开发员工自审</p>') +
          select('employee', '开发员工', developers.map(x => [x.id, x.name])) +
          select('acceptor', '验收员工', staff) +
          field('instructions', '本次改动说明', true) + field('artifact', '候选文件（相对项目目录）') +
          field('acceptance', '本次验收条件（每行一项）', true)
      }
    } else if (form === 'plan') {
      inputs =
        select(
          'employee',
          '执行员工',
          members().map((x) => [x.id, x.name]),
        ) +
        field('instructions', '本次工作说明', true) +
        field('acceptance', '本次验收条件（每行一项）', true)
    } else if (form === 'cycle') {
      inputs =
        field('trigger', '本轮触发原因') +
        field('observation', '实际观察', true) +
        field('stage', '本轮阶段目标') +
        proofPicker()
    } else if (form === 'wait') {
      inputs =
        field('feedback', '本轮实际反馈', true) +
        field('condition', '下次唤醒条件') +
        proofPicker()
    } else if (form === 'decision' && review) {
      inputs =
        '<h3>验收候选产物</h3><ul>' +
        review.conditions.map((c) => '<li>' + e(c) + '</li>').join('') +
        '</ul><small>版本 ' +
        e(review.bound.version) +
        '</small><pre>' +
        e(review.content) +
        '</pre>' +
        select('outcome', '验收结论', [
          ['passed', '通过'],
          ['failed', '退回'],
        ]) +
        field('evidence', '实际核对结果', true)
    } else if (form === 'accept') {
      const tasks = data.snap.tasks.filter(
        (t) =>
          t.objective.id === goal.id && t.objective.revision === goal.revision,
      )
      inputs = goal.acceptance
        .map((item, i) =>
          select(
            'proof' + i,
            item,
            signoffChoices(tasks, goal, item).map(
              ({ item: receipt, label }) => [JSON.stringify(receipt), label],
            ),
          ),
        )
        .join('')
    } else return ''
    return `<form class="card project-form" data-project-form="${form}">${inputs}<button class="primary" ${pending ? 'disabled' : ''}>确认保存</button> ${button('cancel', '取消')}</form>`
  }
  function projectView() {
    const notice =
      (error ? `<p role="alert">${e(error)}</p>` : '') +
      (outbox && !pending ? button('retry', '按原请求重试') : '')
    if (!data) return notice + button('refresh', '重新读取')
    const goal = current(),
      l = loop(),
      cycle = l?.cycles.at(-1)
    const tasks = data.snap.tasks.filter((t) => t.objective.id === selected)
    const revisions = data.events
      .filter(
        (x) =>
          x.event === 'goal.recorded' &&
          (x.data.objective || x.data).id === selected,
      )
      .map((x) => x.data.objective || x.data)
    const { history, current: signed } = goalSignoffs(
      data.snap,
      data.events,
      projectID,
      goal,
    )
    const signoffHistory = history
      .map(
        (
          record,
        ) => `<details><summary>v${e(record.objective.revision)} 签收凭据</summary>
      <p>用户确认 · ${e(record.source.ref)}</p><ul>${record.items
        .map(
          (item) => `<li>${e(item.condition)}
      <small>任务 ${e(item.task_id)} · 步骤 ${e(item.step.id)} v${e(item.step.revision)} · 执行 ${e(item.execution_id)}</small>
      <small>产物 ${e(item.artifact.locator)} · 版本 ${e(item.artifact.version)} · 证据 ${e(item.evidence_id)}</small></li>`,
        )
        .join('')}</ul></details>`,
      )
      .join('')
    const objectives = latestObjectives(data.snap)
    return `${notice}<div class="project-actions">${button('fixed', '新建固定目标')}${button('loop', '新建 Loop 使命')}${data.snap.project.kind === 'project' ? button('git-policy', 'Git 工程约定') : ''}${button('refresh', '刷新')}</div>
      ${objectives.length ? `<nav class="objectives" aria-label="目标">${objectives.map((o) => button('select', title(o.mode) + ' · ' + o.original.slice(0, 32), o.id)).join('')}</nav>` : ''}
      ${bodyForm()}${
        goal
          ? `<section class="card"><h2>${e(title(goal.mode))} · v${goal.revision}</h2><h3>当前生效原文</h3><p class="verbatim">${e(goal.original)}</p>
      ${revisions.length > 1 ? '<details><summary>历次确认原文</summary>' + revisions.map((r) => '<p class="verbatim">v' + e(r.revision) + ' · ' + e(r.original) + '</p>').join('') + '</details>' : ''}
      <h3>验收条件</h3><ul>${goal.acceptance.map((a) => `<li>${e(a)}</li>`).join('')}</ul>${goal.constraints.length ? '<h3>约束</h3><p>' + e(goal.constraints.join(' · ')) + '</p>' : ''}
      ${button('revise', '修订目标')}${goal.mode === 'fixed' ? (signed ? '<p>本版本已逐项签收</p>' : '<p>本版本待签收</p>' + button('plan', '规划任务') + button('accept', '逐项签收')) : l?.state === 'stopped' ? '' : !l || l.state === 'waiting' ? button('cycle', l ? '唤醒新周期' : '开始首个周期') : button('plan', '规划本轮任务') + button('wait', '记录反馈并等待')}${data.snap.project.kind === 'project' && !signed && (goal.mode === 'fixed' || l?.state === 'running') ? button('git-plan','规划 Git 交付') : ''}${signoffHistory}</section>`
          : ''
      }
      ${l ? `<section class="card"><h2>Loop · ${e(title(l.state))}</h2>${l.cycles.map((c) => `<h3>${e(c.stage_goal)} · ${e(title(c.state))}</h3>${[...c.observations, ...c.feedback].map((v) => '<p>' + e(v.summary) + ' · ' + e(v.source.kind) + '</p>').join('')}${c.next_trigger ? '<p>唤醒条件 · ' + e(c.next_trigger) + '</p>' : ''}`).join('')}</section>` : ''}
      ${goal ? '<h2>任务与工作摘要</h2>' + taskCards(tasks) + '<h2>证据与产物</h2>' + evidences(tasks) + artifactView() : ''}`
  }
  async function write(req) {
    if (outbox && req !== outbox) throw Error('请先核对或重试上一请求。')
    const hostMethod = req.op === 'task.plan' && req.data.task.git_delivery ? 'PlanProjectGit' : {
      'execution.dispatch': 'DispatchProject',
      'execution.stop': 'StopProject',
    }[req.op]
    if (hostMethod && !api()?.[hostMethod])
      throw Error('独立执行宿主尚未接通。')
    outbox = req
    try {
      if (hostMethod) {
        const response = JSON.parse(
          await api()[hostMethod](JSON.stringify(req)),
        )
        if (!response.ok) {
          outbox = null
          throw Error(response.error?.detail || '执行请求未确认。')
        }
      } else await call(req)
      outbox = null
    } catch (err) {
      if (err.rejected) outbox = null
      throw err
    }
  }
  async function run(fn) {
    if (pending) return
    pending = true
    error = ''
    redraw()
    try {
      await fn()
    } catch (err) {
      error = String(err.message || err)
    } finally {
      pending = false
      redraw()
    }
  }
  function action(key, id) {
    if (key === 'timeline-scope') {
      const [employee, mode] = JSON.parse(id)
      if (mode === 'self') personalTimelines.add(employee)
      else personalTimelines.delete(employee)
      timelineDetail = null
      redraw()
      return
    }
    if (key === 'timeline-back' && timelineDetail) {
      const anchor = timelineDetail.anchor
      timelineDetail = null
      redraw()
      Array.from(document.querySelectorAll('[data-proj="timeline-entry"]')).find(el => el.dataset.id === anchor)?.focus()
      return
    }
    return run(async () => {
      if (key === 'timeline-entry') {
        const [scope, project, seq] = JSON.parse(id)
        const view = cache.get(project)
        const event = view?.events.find(row => row.seq === seq && row.project_id === project)
        const viewer = scope.startsWith('employee-') ? scope.slice('employee-'.length) : null
        const target = event && timelineTarget(view.snap, event, viewer)
        if (!target) throw Error('无法定位这条事件关联的任务。')
        const page = { scope, anchor: id, event, target, text: null, failure: '' }
        timelineDetail = page
        if (target.artifact) {
          const a = target.artifact
          try {
            page.text = await api().ProjectArtifact(project, a.execution_id, a.artifact_id)
          } catch (err) {
            page.failure = String(err.message || err)
          }
        }
        return
      }
      if (key === 'retry' && outbox) {
        const req = outbox
        await write(req)
        if (req.op === 'goal.record') selected = req.data.objective.id
        form = ''
        draft = {}
        await refresh()
        return
      }
      if (key === 'refresh') {
        await refresh()
        return
      }
      if (key === 'cancel') {
        form = ''
        draft = {}
        return
      }
      if (key === 'select') {
        selected = id
        form = ''
        draft = {}
        preview = null
        return
      }
      if (key === 'close-artifact') {
        preview = null
        return
      }
      if (key === 'artifact') {
        const [execution, artifact] = JSON.parse(id)
        preview = await api().ProjectArtifact(projectID, execution, artifact)
        return
      }
      if (['open-native-session', 'reopen-claude-session', 'reopen-codex-session', 'reopen-antigravity-session'].includes(key)) {
        const [employee, execution, session] = JSON.parse(id)
        const latest = data?.snap.executions.filter(r => r.employee_id === employee).at(-1)
        if (!latest || latest.id !== execution || latest.session_id !== session)
          throw Error('员工的最近执行已变化，请刷新后再打开。')
        if (platform.startsWith('Win')) {
          const native = data.snap.sessions.find(s => s.id === session)
          if (!canOpenWindowsNativeSession(latest, native) || latest.state !== 'exited' || key !== `reopen-${native.harness}-session`)
            throw Error('无法打开此 Windows 原生会话，请核对执行及会话状态。')
        }
        await api().OpenProjectNativeSession(projectID, employee, execution, session, key !== 'open-native-session')
        return
      }
      if (key === 'stop') {
        const target = data.snap.executions.find((r) => r.id === id)
        await write(stopRequest(projectID, target))
        await refresh()
        return
      }
      if (['take', 'return'].includes(key)) {
        const session = data.snap.sessions.find((s) => s.id === id)
        await write(
          command(key === 'take' ? 'session.takeover' : 'session.handback', {
            project_id: projectID,
            session_id: id,
            expected_epoch: session.owner_epoch,
          }),
        )
        await refresh()
        return
      }
      if (key === 'inspect') {
        const [taskID, stepID] = JSON.parse(id)
        const t = data.snap.tasks.find((v) => v.id === taskID),
          step = t.steps.find((v) => v.id === stepID)
        const candidate = t.steps.find(
          (v) =>
            step.depends_on.includes(v.id) &&
            v.state === 'succeeded' &&
            v.output,
        )
        const artifact = data.snap.artifacts?.find(
          (v) =>
            v.execution_id === candidate?.execution_id &&
            v.locator === candidate.output.locator &&
            v.version === candidate.output.version,
        )
        if (!artifact) throw Error('候选产物尚未登记。')
        const content = await api().ProjectArtifact(
          projectID,
          artifact.execution_id,
          artifact.artifact_id,
        )
        review = {
          content,
          conditions: t.acceptance,
          bound: {
            project_id: projectID,
            execution_id: step.execution_id,
            objective_id: t.objective.id,
            objective_revision: t.objective.revision,
            step_id: step.id,
            step_revision: step.revision,
            candidate_execution_id: artifact.execution_id,
            artifact_id: artifact.artifact_id,
            locator: artifact.locator,
            version: artifact.version,
          },
        }
        form = 'decision'
        draft = {}
        return
      }
      if (key === 'dispatch') {
        const [taskId, stepId] = JSON.parse(id),
          t = data.snap.tasks.find((x) => x.id === taskId),
          step = t.steps.find((x) => x.id === stepId)
        const emp = members().find((x) => x.id === t.employee_id)
        if (!emp) throw Error('执行员工已不可用。')
        const req = command('execution.dispatch', {
          project_id: projectID,
          execution_id: 'run-' + crypto.randomUUID(),
          task_id: t.id,
          step: { id: step.id, revision: step.revision },
          employee_id: emp.id,
          config_revision: emp.config.revision,
          objective: t.objective,
          previous_execution_id: null,
        })
        await write(req)
        await refresh()
        return
      }
      if (key === 'git-policy' || key === 'git-plan') {
        const project = data.snap.project
        const rule = project.git_delivery
        const root = project.roots[0]
        gitBranches = []
        draft = { root, target: rule?.target_branch || '', reviewer: rule?.reviewer_id || 'self',
          acceptance: [...new Set([...(rule?.acceptance || []), ...(key === 'git-plan' ? current().acceptance : [])])].join('\n') }
        form = key
        gitBranches = (await api().ProjectGitBranches(projectID, root)) || []
        return
      }
      form = key
      draft = {}
      if (key === 'plan') draft.acceptance = current().acceptance.join('\n')
      if (key === 'revise') {
        const g = current()
        draft = {
          original: g.original,
          constraints: g.constraints.join('\n'),
          acceptance: g.acceptance.join('\n'),
        }
      }
    })
  }
  function submit(values) {
    return run(async () => {
      const g = current(),
        l = loop()
      let req
      if (form === 'git-policy') {
        const expected = data.snap.project.git_delivery?.revision || 0
        const acceptance = values.acceptance.split('\n').map(x => x.trim()).filter(Boolean)
        if (!gitBranches.some(b => b.name === values.target && b.selectable) || !acceptance.length) throw Error('请选择本地目标分支并填写工程验收规则。')
        await write(command('project.delivery.configure', {
          project_id: projectID, expected_revision: expected,
          delivery: { revision: expected + 1, target_branch: values.target,
            reviewer_id: values.reviewer === 'self' ? null : values.reviewer, acceptance },
        }))
        form = ''
        await refresh()
        return
      }
      if (form === 'decision' && review) {
        if (
          !values.evidence?.trim() ||
          !['passed', 'failed'].includes(values.outcome)
        )
          throw Error('请选择结论并写明核对结果。')
        const id = crypto.randomUUID()
        const decision = {
          ...review.bound,
          decision_id: id,
          user_ref: 'confirmation:' + id,
          outcome: values.outcome,
          evidence: values.evidence,
          checked_at: new Date().toISOString(),
        }
        if (
          !review.pending ||
          review.pending.outcome !== decision.outcome ||
          review.pending.evidence !== decision.evidence
        )
          review.pending = decision
        await api().RecordProjectAcceptance(review.pending)
        review = null
        form = ''
        draft = {}
        await refresh()
        return
      }
      if (['fixed', 'loop', 'revise'].includes(form))
        req = objectiveRequest(
          projectID,
          form === 'revise' ? g.mode : form,
          values.original,
          values.acceptance,
          values.constraints,
          form === 'revise' ? g : null,
        )
      else if (form === 'cycle')
        req = cycleRequest(projectID, g, l, {
          ...values,
          evidence: feedbackProof(values, values.observation, values.trigger),
        })
      else if (form === 'wait')
        req = waitRequest(
          projectID,
          l,
          feedbackProof(values, values.feedback, '用户反馈'),
          values.condition,
        )
      else if (form === 'git-plan')
        req = gitPlanRequest(data.snap.project, g, l?.cycles.at(-1), values, workspace())
      else if (form === 'plan')
        req = planRequest(
          data.snap.project,
          g,
          l?.cycles.at(-1),
          values.employee,
          values.instructions,
          values.acceptance,
        )
      else if (form === 'accept')
        req = signoffRequest(projectID, g, data.snap.tasks, values)
      else return
      await write(req)
      if (req.op === 'goal.record') selected = req.data.objective.id
      form = ''
      draft = {}
      await refresh()
    })
  }
  return {
    open,
    projectView,
    employeeStatus,
    employeeCLI,
    employeePanel,
    ownerPanel,
    timeRows,
    controllerTimeline,
    managerTimeline,
    action,
    submit,
    change: (k, v) => {
      draft[k] = v
      if (k === 'root' && (form === 'git-plan' || form === 'git-policy')) {
        gitBranches = []
        draft.target = ''
        return run(async () => {
          gitBranches = (await api().ProjectGitBranches(projectID, v)) || []
        })
      }
    },
    name: () => data?.snap.project.name || '项目',
    id: () => projectID,
    error: () => error,
  }
}

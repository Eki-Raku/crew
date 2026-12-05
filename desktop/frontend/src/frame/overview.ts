/**
 * 总览页的数据口径（纯函数）。输入是只读项目投影，不发请求、不写数据。
 * 时间只取对象自身的事件时间（经理回复、员工领取、交付、核验），缺失即省略，不借用其他事件。
 */
import { compareEventOrder, parseEventTime } from '@/app/time'
import type { SnapAssignment, SnapCase, SnapEmployee, SnapExecution, SnapProject, SnapTask } from './chrome'

export type Tone = 'neutral' | 'info' | 'attention' | 'danger' | 'done'

/** 任务书从沟通到核验的四个推进阶段 */
export type Phase = 'talk' | 'dispatch' | 'exec' | 'review'

export const PHASES: { id: Phase; label: string }[] = [
  { id: 'talk', label: '沟通' },
  { id: 'dispatch', label: '派发' },
  { id: 'exec', label: '执行' },
  { id: 'review', label: '核验' },
]

/** 左栏选择的工作范围，决定中栏显示什么 */
export type Scope =
  | { kind: 'overview' }
  | { kind: 'case'; id: string }
  | { kind: 'goals' }
  | { kind: 'team' }
  | { kind: 'materials' }

/** 中栏 / 页眉选中的对象，决定右栏显示什么 */
export type Selection =
  | { kind: 'case'; id: string }
  | { kind: 'task'; id: string }
  | { kind: 'employee'; id: string }
  | { kind: 'channel'; id: string }
  | { kind: 'material'; path: string }
  | { kind: 'start'; what: 'brief' | 'goal' | 'team' | 'project' }

export function scopeKey(scope: Scope): string {
  return scope.kind === 'case' ? `case:${scope.id}` : scope.kind
}

/** 与页眉待办同一套键（case:… / task:…），页眉可据此标出同一对象 */
export function selectionKey(sel?: Selection): string | undefined {
  if (!sel) return undefined
  switch (sel.kind) {
    case 'case':
    case 'task':
    case 'employee':
    case 'channel':
      return `${sel.kind}:${sel.id}`
    case 'material':
      return `material:${sel.path}`
    case 'start':
      return `start:${sel.what}`
  }
}

// ---------------- 对象查找 ----------------

export function latestOf(task: SnapTask): SnapExecution | undefined {
  const runs = task.executions ?? []
  return runs[runs.length - 1]
}

/** 一次执行最近发生的事件时间：核验 > 交付 > 领取 */
export function executionAt(run?: SnapExecution): string | null {
  return run?.review?.at ?? run?.delivery?.at ?? run?.claim?.at ?? null
}

export function laterOf(a?: string | null, b?: string | null): string | null {
  const da = parseEventTime(a)
  const db = parseEventTime(b)
  if (!da) return db ? (b as string) : null
  if (!db) return a as string
  return db.getTime() > da.getTime() ? (b as string) : (a as string)
}

export function employeeOf(project: SnapProject, id?: string | null): SnapEmployee | undefined {
  return id ? project.employees?.find((e) => e.id === id) : undefined
}

export function positionName(project: SnapProject, employee?: SnapEmployee): string | undefined {
  return employee ? project.positions?.find((p) => p.id === employee.positionId)?.name : undefined
}

export function assignmentOf(project: SnapProject, taskId: string): { c: SnapCase; a: SnapAssignment } | undefined {
  for (const c of project.cases) {
    const a = c.plan?.assignments.find((x) => x.taskId === taskId)
    if (a) return { c, a }
  }
  return undefined
}

/** 负责人：最近一次执行的员工；尚未执行则取方案分工 */
export function taskOwner(project: SnapProject, task: SnapTask): string | undefined {
  const run = latestOf(task)
  if (run?.employee) return run.employee
  return employeeOf(project, assignmentOf(project, task.id)?.a.employeeId)?.name ?? undefined
}

export function duplicateTitles(project: SnapProject): Set<string> {
  const seen = new Map<string, number>()
  for (const t of project.tasks) seen.set(t.title, (seen.get(t.title) ?? 0) + 1)
  return new Set([...seen].filter(([, n]) => n > 1).map(([title]) => title))
}

export function taskSource(task: SnapTask): string {
  return task.caseTitle ? `来自「${task.caseTitle}」` : '固定目标'
}

// ---------------- 状态措辞 ----------------

const TASK_STATE: Record<string, { word: string; tone: Tone }> = {
  starting: { word: '启动中', tone: 'info' },
  running: { word: '执行中', tone: 'info' },
  delivered: { word: '已交付', tone: 'info' },
  awaiting_review: { word: '待签收', tone: 'attention' },
  accepted: { word: '已签收', tone: 'done' },
  returned: { word: '已退回', tone: 'attention' },
  failed: { word: '失败', tone: 'danger' },
  stopped: { word: '已停止', tone: 'danger' },
  unknown: { word: '状态未确认', tone: 'danger' },
}

export function taskState(task: SnapTask): { word: string; tone: Tone } {
  if (task.state === 'queued') return { word: task.caseId ? '未派发' : '待指派', tone: 'neutral' }
  return TASK_STATE[task.state] ?? { word: task.state, tone: 'neutral' }
}

export function taskPhase(task: SnapTask): Phase | null {
  switch (task.state) {
    case 'queued':
      return task.caseId ? null : 'dispatch'
    case 'awaiting_review':
      return 'review'
    case 'accepted':
      return null
    default:
      return 'exec'
  }
}

export function caseStage(c: SnapCase, tasks: SnapTask[]): { word: string; tone: Tone } {
  const v = c.planVersion ? ` · 方案 v${c.planVersion}` : ''
  switch (c.state) {
    case 'discussing': {
      const last = c.lastTurn
      if (!last) return { word: '未开始沟通', tone: 'neutral' }
      if (last.failed) return { word: '经理回复失败', tone: 'danger' }
      return last.replied ? { word: '待你回复', tone: 'attention' } : { word: '沟通中', tone: 'info' }
    }
    case 'manager_running':
      return { word: '经理处理中', tone: 'info' }
    case 'ready_to_dispatch':
      return { word: `待派发${v}`, tone: 'attention' }
    case 'dispatched': {
      const mine = tasks.filter((t) => c.assignmentTaskIds.includes(t.id))
      if (mine.length > 0 && mine.every((t) => t.state === 'accepted')) return { word: `已完成${v}`, tone: 'done' }
      return { word: `已派发${v}`, tone: 'info' }
    }
  }
  return { word: c.state, tone: 'neutral' }
}

// ---------------- 中栏：任务书进展 ----------------

export interface WorkRow {
  task: SnapTask
  employee?: string
  state: { word: string; tone: Tone }
  /** 交付版本（第几次执行） */
  version?: number
  at: string | null
}

export function workRow(project: SnapProject, task: SnapTask): WorkRow {
  const run = latestOf(task)
  return { task, employee: taskOwner(project, task), state: taskState(task), version: run?.ordinal, at: executionAt(run) }
}

export interface Lane {
  c: SnapCase
  stage: { word: string; tone: Tone }
  phases: Phase[]
  lastAt: string | null
  rows: WorkRow[]
  turns: number
  failedTurns: number
  /** 这份任务书眼下最需要你关注的一件事；rank 越小越靠前（与页眉待办同序：回复、派发、失败、签收） */
  focus: { word: string; tone: Tone; rank: number }
}

function laneFocus(stage: { word: string; tone: Tone }, rows: WorkRow[]): Lane['focus'] {
  const head = stage.word.split(' · ')[0]
  if (stage.tone === 'attention' || stage.tone === 'danger') return { word: head, tone: stage.tone, rank: 0 }
  if (rows.some((r) => r.state.tone === 'danger')) return { word: '有失败', tone: 'danger', rank: 1 }
  if (rows.some((r) => r.task.state === 'awaiting_review')) return { word: '待签收', tone: 'attention', rank: 2 }
  if (rows.some((r) => r.state.tone === 'info')) return { word: '执行中', tone: 'info', rank: 3 }
  if (stage.tone === 'done') return { word: '已完成', tone: 'done', rank: 5 }
  return { word: head, tone: stage.tone, rank: 4 }
}

/** 需要你推进的在前；同级按最近动静 */
export function orderLanes(lanes: Lane[]): Lane[] {
  return [...lanes].sort((a, b) => a.focus.rank - b.focus.rank)
}

export function triggerText(trigger: string): string {
  if (trigger === 'user_instruction') return '你结束沟通后生成'
  if (trigger === 'requirements_clear') return '经理确认需求明确后生成'
  return trigger
}

export function caseRows(project: SnapProject, c: SnapCase): WorkRow[] {
  const ids = c.plan?.assignments.map((a) => a.taskId) ?? c.assignmentTaskIds
  return ids
    .map((id) => project.tasks.find((t) => t.id === id))
    .filter((t): t is SnapTask => Boolean(t))
    .map((t) => workRow(project, t))
}

export function buildLane(project: SnapProject, c: SnapCase): Lane {
  const rows = caseRows(project, c)
  const phases = new Set<Phase>()
  if (c.state === 'discussing' || c.state === 'manager_running') phases.add('talk')
  if (c.state === 'ready_to_dispatch') phases.add('dispatch')
  if (c.state === 'dispatched') {
    for (const r of rows) {
      const ph = taskPhase(r.task)
      if (ph) phases.add(ph)
    }
  }
  const stage = caseStage(c, project.tasks)
  const turns = c.turns ?? []
  let lastAt: string | null = c.lastTurn?.at ?? null
  for (const t of turns) lastAt = laterOf(lastAt, t.at)
  for (const r of rows) lastAt = laterOf(lastAt, r.at)
  return {
    c,
    stage,
    phases: PHASES.map((p) => p.id).filter((id) => phases.has(id)),
    lastAt,
    rows,
    turns: turns.filter((t) => !t.failed).length,
    failedTurns: turns.filter((t) => t.failed).length,
    focus: laneFocus(stage, rows),
  }
}

/** 最近有动静的任务书在前；没有时间依据的保持原顺序 */
export function buildLanes(project: SnapProject): Lane[] {
  return project.cases
    .map((c) => buildLane(project, c))
    .sort((a, b) => compareEventOrder({ at: b.lastAt }, { at: a.lastAt }))
}

export function goalRows(project: SnapProject): WorkRow[] {
  return project.tasks.filter((t) => !t.caseId).map((t) => workRow(project, t))
}

// ---------------- 右栏：项目动态 ----------------

export interface Activity {
  key: string
  at: string
  seq?: number | null
  text: string
  target: Selection
}

export function buildActivity(project: SnapProject): Activity[] {
  const out: Activity[] = []
  const dup = duplicateTitles(project)
  const named = (t: SnapTask) => (dup.has(t.title) && t.caseTitle ? `「${t.title}」（${t.caseTitle}）` : `「${t.title}」`)
  for (const c of project.cases) {
    for (const turn of c.turns ?? []) {
      if (turn.failed || !turn.at) continue
      const n = turn.questions?.length ?? 0
      const what = turn.action === 'dispatch' ? '按你的指令结束沟通并整理派单' : n > 0 ? `提出 ${n} 个问题` : '回复'
      out.push({ key: `turn:${turn.id}`, at: turn.at, seq: turn.seq, text: `经理${what} · ${c.title}`, target: { kind: 'case', id: c.id } })
    }
  }
  for (const t of project.tasks) {
    for (const run of t.executions ?? []) {
      const who = run.employee ?? '员工'
      const target: Selection = { kind: 'task', id: t.id }
      if (run.claim?.at) {
        const pv = run.claim.planVersion ? ` · 方案 v${run.claim.planVersion}` : ''
        out.push({ key: `claim:${run.id}`, at: run.claim.at, seq: run.claim.seq, text: `${who} 领取 ${named(t)}${pv}`, target })
      }
      if (run.delivery?.at) {
        out.push({ key: `delivery:${run.id}`, at: run.delivery.at, seq: run.delivery.seq, text: `${who} 交付 ${named(t)} v${run.ordinal}`, target })
      }
      if (run.review?.at) {
        const verb = run.review.outcome === 'accepted' ? '签收' : '退回'
        out.push({ key: `review:${run.id}`, at: run.review.at, seq: run.review.seq, text: `${verb} ${named(t)} v${run.ordinal}`, target })
      }
    }
  }
  return out.sort((a, b) => compareEventOrder({ at: b.at, seq: b.seq }, { at: a.at, seq: a.seq }))
}

// ---------------- 项目所处阶段与开工条件 ----------------

export interface ProjectPhase {
  title: string
  /** 缺什么就先做什么；已开工的项目为 null */
  setup: 'team' | 'brief' | null
  active: Phase[]
}

export function projectPhase(project: SnapProject, lanes: Lane[], goals: WorkRow[]): ProjectPhase {
  const employees = (project.employees ?? []).filter((e) => e.enabled)
  if (employees.length === 0) return { title: '尚未配置团队', setup: 'team', active: [] }
  if (project.cases.length === 0 && project.tasks.length === 0) return { title: '团队已就绪，尚未导入任务书', setup: 'brief', active: [] }
  const active = new Set<Phase>()
  for (const lane of lanes) lane.phases.forEach((p) => active.add(p))
  for (const g of goals) {
    const p = taskPhase(g.task)
    if (p) active.add(p)
  }
  const list = PHASES.filter((p) => active.has(p.id))
  return {
    title: list.length > 0 ? `进行中：${list.map((p) => p.label).join('、')}` : '全部工作已签收',
    setup: null,
    active: list.map((p) => p.id),
  }
}

export interface Check {
  label: string
  ok: boolean
  detail: string
}

function managersAndWorkers(project: SnapProject) {
  const employees = (project.employees ?? []).filter((e) => e.enabled)
  const isManager = (e: SnapEmployee) => (positionName(project, e) ?? '').includes('经理')
  return { employees, managers: employees.filter(isManager), workers: employees.filter((e) => !isManager(e)) }
}

/** 任务书沟通需要经理与执行员工，员工需要已启用的订阅渠道 */
export function briefReadiness(project: SnapProject): Check[] {
  const { employees, managers, workers } = managersAndWorkers(project)
  const enabled = project.channels.filter((c) => c.enabled !== false)
  return [
    {
      label: '项目经理',
      ok: employees.length > 0,
      detail:
        managers.length > 0
          ? managers.map((e) => e.name).join('、')
          : employees.length > 0
            ? '导入时从现有员工中指定'
            : '还没有员工',
    },
    {
      label: '执行员工',
      ok: workers.length > 0,
      detail: workers.length > 0 ? workers.map((e) => e.name).join('、') : '还没有负责实际工作的员工',
    },
    {
      label: '订阅渠道',
      ok: enabled.length > 0,
      detail: enabled.length > 0 ? `${enabled.map((c) => c.name).join('、')} 已启用` : '没有已启用的渠道',
    },
  ]
}

export function goalReadiness(project: SnapProject): Check[] {
  const { workers } = managersAndWorkers(project)
  return [
    {
      label: '执行员工',
      ok: workers.length > 0,
      detail: workers.length > 0 ? `派发时从 ${workers.map((e) => e.name).join('、')} 中选择` : '还没有可派发的员工',
    },
  ]
}

// ---------------- 团队与材料 ----------------

export function employeeWork(project: SnapProject, employeeId: string): { open: WorkRow[]; done: WorkRow[] } {
  const name = employeeOf(project, employeeId)?.name
  const rows = project.tasks
    .filter((t) => {
      const run = latestOf(t)
      if (run) return run.employeeId === employeeId || (!run.employeeId && run.employee === name)
      return assignmentOf(project, t.id)?.a.employeeId === employeeId
    })
    .map((t) => workRow(project, t))
  return { open: rows.filter((r) => r.task.state !== 'accepted'), done: rows.filter((r) => r.task.state === 'accepted') }
}

export interface MaterialRef {
  caseId: string
  caseTitle: string
  taskId: string
  title: string
  employee?: string
  /** 派单随附的材料快照版本；早期派单只登记路径，没有快照 */
  version?: string
}

export function materialRefs(project: SnapProject, path: string): MaterialRef[] {
  const out: MaterialRef[] = []
  for (const c of project.cases) {
    for (const a of c.plan?.assignments ?? []) {
      const src = a.sources?.find((s) => s.path === path)
      if (!src && !a.inputFiles?.includes(path)) continue
      out.push({
        caseId: c.id,
        caseTitle: c.title,
        taskId: a.taskId,
        title: a.title,
        employee: employeeOf(project, a.employeeId)?.name,
        version: src?.version,
      })
    }
  }
  return out
}

export function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`
  return `${(bytes / 1024).toFixed(1)} KB`
}

export const START_TITLE = { brief: '导入任务书', goal: '新建固定目标任务', team: '配置团队', project: '新建项目' } as const

/** 选中对象的一行说明，用于窄窗选中条 */
export function selectionLabel(project: SnapProject | undefined, sel: Selection): string {
  if (sel.kind === 'start') return START_TITLE[sel.what]
  if (!project) return ''
  switch (sel.kind) {
    case 'case':
      return `任务书「${project.cases.find((c) => c.id === sel.id)?.title ?? ''}」`
    case 'task': {
      const t = project.tasks.find((x) => x.id === sel.id)
      return t ? `「${t.title}」 · ${taskSource(t)}` : ''
    }
    case 'employee':
      return `员工 ${employeeOf(project, sel.id)?.name ?? ''}`
    case 'channel':
      return `渠道 ${project.channels.find((c) => c.id === sel.id)?.name ?? ''}`
    case 'material':
      return `材料 ${sel.path}`
  }
}

export type PhaseStatus = 'done' | 'active' | 'danger' | 'pending'

/** 任务书在四个阶段上的位置：失败标在执行，签收齐全才算核验完成 */
export function lanePhases(lane: Lane): Record<Phase, PhaseStatus> {
  const s = lane.c.state
  if (s === 'discussing' || s === 'manager_running') {
    return { talk: lane.stage.tone === 'danger' ? 'danger' : 'active', dispatch: 'pending', exec: 'pending', review: 'pending' }
  }
  if (s === 'ready_to_dispatch') return { talk: 'done', dispatch: 'active', exec: 'pending', review: 'pending' }
  const rows = lane.rows
  const failed = rows.some((r) => r.state.tone === 'danger')
  const running = rows.some((r) => taskPhase(r.task) === 'exec')
  const delivered = rows.length > 0 && rows.every((r) => (r.task.executions ?? []).some((x) => x.delivery?.at))
  const reviewing = rows.some((r) => r.task.state === 'awaiting_review')
  const allDone = rows.length > 0 && rows.every((r) => r.task.state === 'accepted')
  return {
    talk: 'done',
    dispatch: 'done',
    exec: failed ? 'danger' : running ? 'active' : delivered ? 'done' : 'pending',
    review: allDone ? 'done' : reviewing ? 'active' : 'pending',
  }
}

import type { SnapCase, SnapEmployee, SnapProject, SnapTask } from '@/frame/chrome'
import { employeeOf, executionAt, latestOf } from '@/frame/overview'

/** 与总览接口一致的任务进度：进行中 / 待签收 / 已完成；无法归类为 null */
export type WorkState = 'active' | 'waiting_review' | 'done' | null

export function taskWorkState(state: string): WorkState {
  if (state === 'accepted') return 'done'
  if (state === 'awaiting_review') return 'waiting_review'
  if (['queued', 'starting', 'running', 'waiting_input', 'waiting_quota', 'stop_requested', 'failed', 'stopped', 'returned', 'exited'].includes(state))
    return 'active'
  return null
}

/** 团队或单人任务（任务书）的进度：沟通中算进行中；派发后看各分工 */
export function caseWorkState(c: SnapCase, tasks: SnapTask[]): WorkState {
  const hasPlan = c.planVersion != null || Boolean(c.plan)
  if ((c.state === 'discussing' || c.state === 'manager_running') && !hasPlan) return 'active'
  if (!['discussing', 'manager_running', 'ready_to_dispatch', 'dispatched'].includes(c.state)) return null
  const states = c.assignmentTaskIds.map(id => tasks.find(t => t.id === id)).filter((t): t is SnapTask => Boolean(t))
    .map(t => taskWorkState(t.state))
  if (states.length === 0) return null
  if (states.includes('active')) return 'active'
  if (states.includes('waiting_review')) return 'waiting_review'
  return states.every(s => s === 'done') ? 'done' : null
}

/** 不属于任何任务书的旧式单条任务 */
export function standaloneTasks(project: SnapProject): SnapTask[] {
  const owned = new Set(project.cases.flatMap(c => c.assignmentTaskIds))
  return project.tasks.filter(t => !t.caseId && !owned.has(t.id))
}

const failedTask = (t: SnapTask) => t.state === 'failed' || t.state === 'stopped'

export interface RunningRow {
  kind: 'case' | 'task'
  id: string
  title: string
  /** 任务书：经理或绑定的员工；单条任务：正在执行的员工 */
  owner?: SnapEmployee
  at: string | null
}

/** 首页的任务读数：任务书（团队 / 单人）与旧式单条任务合计，分工任务不重复计 */
export function homeWork(project: SnapProject) {
  const solo = standaloneTasks(project)
  const cases = project.cases.map(c => ({ c, state: caseWorkState(c, project.tasks) }))
  const runningTasks = solo.filter(t => t.state === 'starting' || t.state === 'running')
  const running: RunningRow[] = [
    ...cases.filter(x => x.state === 'active')
      .sort((a, b) => Date.parse(b.c.createdAt ?? '') - Date.parse(a.c.createdAt ?? '') || 0)
      .map(({ c }): RunningRow => ({ kind: 'case', id: c.id, title: c.title,
        owner: employeeOf(project, c.managerId ?? (c.binding?.kind === 'employee' ? c.binding.employee_id : undefined)),
        at: c.createdAt ?? null })),
    ...runningTasks.map((t): RunningRow => {
      const latest = latestOf(t)
      return { kind: 'task', id: t.id, title: t.title, owner: employeeOf(project, latest?.employeeId), at: executionAt(latest) }
    }),
  ]
  return {
    total: project.cases.length + solo.length,
    running: cases.filter(x => x.state === 'active').length + runningTasks.length,
    completed: cases.filter(x => x.state === 'done').length + solo.filter(t => t.state === 'accepted').length,
    failed: project.cases.filter(c => c.assignmentTaskIds.some(id => {
      const t = project.tasks.find(task => task.id === id)
      return t ? failedTask(t) : false
    })).length + solo.filter(failedTask).length,
    runningRows: running,
  }
}

/** 近 7 天新建的任务书（团队 / 单人任务） */
export function createdCases(project: SnapProject) {
  return project.cases.filter(c => c.createdAt).map(c => ({ title: c.title, at: c.createdAt as string }))
}

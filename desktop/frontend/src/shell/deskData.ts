import { AGENDA_ORDER, buildAgenda, type AgendaItem, type AgendaKind, type SnapProject } from '@/frame/chrome'
import { executionAt, latestOf } from '@/frame/overview'
import { caseStateLabel, taskStateLabel } from './labels'

export const unassigned = ''
export const deskName = (project: SnapProject, id: string) =>
  project.positions?.find(position => position.id === id)?.name ?? '未归属管理岗'
export const kindLabels: Record<AgendaKind, string> = {
  reply: '待回复', dispatch: '待派发', failed: '失败待处理', review: '待签收',
}
export interface WorkRow {
  kind: 'case' | 'task'
  id: string
  title: string
  caseTitle?: string
  state: string
  label: string
  owner: string
  employee: string
  version?: string | null
  at?: string | null
  pending?: AgendaKind
}
export function deskAgenda(project?: SnapProject) {
  const agenda = buildAgenda(project)
  if (!project) return agenda
  const items = agenda.groups.flatMap(group => group.items)
  function include(kind: AgendaKind, targetType: 'case' | 'task', object: { id: string; title: string }) {
    const key = targetType + ':' + object.id
    if (!items.some(item => item.key === key))
      items.push({ key, kind, targetType, targetId: object.id, title: object.title })
  }
  for (const task of project.tasks)
    if (['returned', 'stopped'].includes(task.state)) include('failed', 'task', task)
  for (const c of project.cases) {
    if (c.state === 'discussing' && c.employeeIds?.length) include('reply', 'case', c)
    if (c.state === 'dispatched' && c.assignmentTaskIds.some(id => project.tasks.find(t => t.id === id)?.state === 'queued'))
      include('dispatch', 'case', c)
  }
  const groups = AGENDA_ORDER.map(kind => ({ kind, items: items.filter(i => i.kind === kind) })).filter(g => g.items.length)
  const next: AgendaItem | undefined = groups[0]?.items[0]
  return { groups, total: items.length, next }
}
export function workRows(project: SnapProject): WorkRow[] {
  const agenda = new Map(deskAgenda(project).groups.flatMap(group =>
    group.items.map(item => [item.key, item.kind] as const)))
  const employee = (id?: string) => project.employees?.find(person => person.id === id)
  function owner(manager?: string) {
    const position = employee(manager)?.positionId
    return project.positions?.find(p => p.id === position)?.id ?? unassigned
  }
  return [
    ...project.cases.map((c): WorkRow => ({
      kind: 'case', id: c.id, title: c.title, state: c.state, label: caseStateLabel(c.state),
      owner: owner(c.managerId), employee: employee(c.managerId)?.name ?? '未知',
      version: c.planVersion == null ? null : 'v' + c.planVersion, at: c.lastTurn?.at,
      pending: agenda.get('case:' + c.id),
    })),
    ...project.tasks.map((t): WorkRow => {
      const parents = project.cases.filter(c => c.assignmentTaskIds.includes(t.id))
      const parent = parents.length === 1 ? parents[0] : undefined
      const latest = latestOf(t)
      const assigned = parent?.plan?.assignments.find(a => a.taskId === t.id)
      return { kind: 'task', id: t.id, title: t.title,
        caseTitle: t.caseTitle ?? parent?.title ?? (t.caseId ? project.cases.find(c => c.id === t.caseId)?.title : undefined),
        state: t.state, label: taskStateLabel(t.state),
        owner: owner(parent?.managerId), employee: employee(latest?.employeeId)?.name ?? latest?.employee ??
          t.latest?.employee ?? employee(assigned?.employeeId)?.name ?? '未知',
        version: latest?.ordinal != null ? 'v' + latest.ordinal : t.latest?.ordinal != null ? 'v' + t.latest.ordinal : null,
        at: executionAt(latest) ?? t.latest?.deliveredAt,
        pending: agenda.get('task:' + t.id),
      }
    }),
  ]
}

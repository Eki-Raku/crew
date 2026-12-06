import { afterEach, describe, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import type { SnapCase, SnapProject, SnapTask } from '../src/frame/chrome'
import type { TaskEvent } from '../src/features/types'
import { HomePage } from '../src/shell/HomePage'
import { deskAgenda } from '../src/shell/deskData'
import { eventLegend, snapshotWeeklyEvents, weeklyEvents } from '../src/shell/dashboardData'
import { caseWorkState, createdCases, homeWork, standaloneTasks } from '../src/shell/homeWork'
import { UiProvider } from '../src/ui'

afterEach(cleanup)

const now = new Date('2026-12-05T15:00:00Z') // 12-05 23:00 (+08)
const kase = (id: string, extra: Partial<SnapCase> = {}): SnapCase => ({
  id, title: id, state: 'discussing', lastTurn: null, planVersion: null, assignmentTaskIds: [],
  managerId: 'pm', employeeIds: [], turns: [], createdAt: '2026-12-05T01:00:00Z', updatedAt: '2026-12-05T01:00:00Z', ...extra,
})
const task = (id: string, state: string, caseId?: string, extra: Partial<SnapTask> = {}): SnapTask => ({
  id, title: id, state, latest: null, executions: [], ...(caseId ? { caseId } : {}), ...extra,
})
const dispatched = (id: string, tasks: string[]) =>
  kase(id, { state: 'dispatched', planVersion: 1, assignmentTaskIds: tasks, turns: [{ id: id + '-t', action: 'dispatch', text: '派', failed: false, at: null }],
    lastTurn: { replied: true, failed: false, at: null } })

const project: SnapProject = {
  id: 'p', name: '项目', channels: [{ id: 'codex', name: 'Codex', enabled: true }],
  employees: [
    { id: 'pm', name: '经理甲', positionId: 'pm', channelId: 'codex', enabled: true, group: 'management' },
    { id: 'dev', name: '开发乙', positionId: 'dev', channelId: 'codex', enabled: true, group: 'execution' },
  ],
  cases: [
    kase('新团队任务', { binding: { kind: 'team', team_id: 'team' }, teamId: 'team', createdAt: '2026-12-05T08:00:00Z' }),
    kase('新单人任务', { managerId: 'dev', binding: { kind: 'employee', employee_id: 'dev' }, createdAt: '2026-12-04T08:00:00Z' }),
    dispatched('执行中任务书', ['a-run', 'a-ok']),
    dispatched('已完成任务书', ['b-ok']),
    dispatched('待签收任务书', ['c-wait']),
    dispatched('有失败任务书', ['d-fail']),
  ],
  tasks: [
    task('a-run', 'running', '执行中任务书'), task('a-ok', 'accepted', '执行中任务书'),
    task('b-ok', 'accepted', '已完成任务书'), task('c-wait', 'awaiting_review', '待签收任务书'),
    task('d-fail', 'failed', '有失败任务书'),
    task('旧任务-执行', 'running', undefined, { executions: [{ id: 'x', ordinal: 1, employeeId: 'dev', state: 'running', claim: { state: 'claimed', at: '2026-12-05T09:00:00Z' } }] }),
    task('旧任务-完成', 'accepted'), task('旧任务-停止', 'stopped'),
  ],
}

describe('首页读数计入团队任务与单人任务', () => {
  it('任务书进度与总览一致：沟通中算进行中，派发后看各分工', () => {
    const states = project.cases.map(c => [c.id, caseWorkState(c, project.tasks)])
    expect(states).toEqual([
      ['新团队任务', 'active'], ['新单人任务', 'active'], ['执行中任务书', 'active'],
      ['已完成任务书', 'done'], ['待签收任务书', 'waiting_review'], ['有失败任务书', 'active'],
    ])
    expect(standaloneTasks(project).map(t => t.id)).toEqual(['旧任务-执行', '旧任务-完成', '旧任务-停止'])
  })

  it('任务总数 = 任务书 + 旧式单条任务，分工任务不重复计；进行中、完成、失败同口径', () => {
    const work = homeWork(project)
    expect(work).toMatchObject({ total: 9, running: 5, completed: 2, failed: 2 })
    expect(work.runningRows.map(r => [r.kind, r.id, r.owner?.name ?? null, r.at])).toEqual([
      ['case', '新团队任务', '经理甲', '2026-12-05T08:00:00Z'],
      ['case', '执行中任务书', '经理甲', '2026-12-05T01:00:00Z'],
      ['case', '有失败任务书', '经理甲', '2026-12-05T01:00:00Z'],
      ['case', '新单人任务', '开发乙', '2026-12-04T08:00:00Z'],
      ['task', '旧任务-执行', '开发乙', '2026-12-05T09:00:00Z'],
    ])
  })

  it('待办：沟通中的团队与单人任务都算待回复，新建未沟通的注明「等你发起沟通」', () => {
    const agenda = deskAgenda(project)
    const reply = agenda.groups.find(g => g.kind === 'reply')!.items
    expect(reply.map(i => i.targetId).sort()).toEqual(['新单人任务', '新团队任务'])
    expect(reply.every(i => i.meta === '等你发起沟通' && i.atLabel === '创建于')).toBe(true)
    expect(reply.find(i => i.targetId === '新单人任务')?.at).toBe('2026-12-04T08:00:00Z')
    // 已有回合的单人任务（没有执行名单）同样算待回复
    const talked = { ...project, cases: [kase('聊过的单人', { managerId: 'dev', binding: { kind: 'employee', employee_id: 'dev' },
      turns: [{ id: 't', action: 'discuss', text: '问', failed: false, at: null }], lastTurn: { replied: false, failed: false, at: null } })] }
    const item = deskAgenda(talked).groups.find(g => g.kind === 'reply')?.items[0]
    expect(item?.targetId).toBe('聊过的单人')
    expect(item?.meta).toBeUndefined()
  })

  it('近 7 天任务事件新增「新建任务」序列，按创建日计数，窗口外与未来时间不计', () => {
    expect(eventLegend.map(i => i.label)).toEqual(['交付', '签收通过', '退回', '失败', '新建任务'])
    const created = [
      { title: '今天', at: '2026-12-05T08:00:00Z' }, { title: '今天2', at: '2026-12-05T10:00:00Z' },
      { title: '昨天', at: '2026-12-04T08:00:00Z' }, { title: '太早', at: '2026-11-20T08:00:00Z' },
      { title: '未来', at: '2026-12-05T16:30:00Z' },
    ]
    const delivered: TaskEvent = { type: 'delivered', at: '2026-12-05T09:00:00Z', task_id: 't', task_title: '交付了' } as TaskEvent
    const weekly = weeklyEvents([delivered], now, 'Asia/Taipei', 'complete', created)
    expect(weekly.data.map(d => d.label)).toEqual(['11-29', '11-30', '12-01', '12-02', '12-03', '12-04', '12-05'])
    expect(weekly.data.every(d => d.value.length === 5 && d.color.length === 5)).toBe(true)
    expect(weekly.data[6].value).toEqual([1, 0, 0, 0, 2])
    expect(weekly.data[5].value).toEqual([0, 0, 0, 0, 1])
    expect(weekly.activity.filter(a => a.label === '新建任务').map(a => a.title)).toEqual(['今天2', '今天', '昨天'])
    // 覆盖不完整时，只有新建任务的日子也照常画出
    const partial = weeklyEvents([], now, 'Asia/Taipei', 'partial', created)
    expect(partial.data[5].value).toEqual([0, 0, 0, 0, 1])
    expect(partial.data[0].value).toEqual([])
    const snap = snapshotWeeklyEvents([], now, created)
    expect(snap.data[6].value).toEqual([0, 0, 0, 0, 2])
    expect(snapshotWeeklyEvents([], now, []).data).toEqual([])
    expect(createdCases(project).map(c => c.title)).toEqual(project.cases.map(c => c.title))
  })

  it('首页渲染：待办、任务总数、进行中的任务与近 7 天图表都包含新任务', () => {
    const onPending = vi.fn()
    render(<UiProvider><HomePage tokenHistory={null} now={now} project={project} selection={null} onPending={onPending} /></UiProvider>)
    const card = (label: string) => screen.getByText(label, { selector: '.ui-stat-card *' }).closest('.ui-stat-card') as HTMLElement
    expect(card('任务总数')).toHaveTextContent(/^任务总数9/)
    expect(card('任务总数')).toHaveTextContent('进行中 5 · 完成 2 · 失败 2')
    expect(card('待办')).toHaveTextContent('待回复 2')
    const running = screen.getByRole('table', { name: '进行中的任务' })
    expect(within(running).getByText('负责人')).toBeInTheDocument()
    const rows = within(running).getAllByRole('row').slice(1)
    expect(rows.map(r => r.textContent)).toEqual([
      '新团队任务经经理甲12-05 16:00', '执行中任务书经经理甲12-05 09:00', '有失败任务书经经理甲12-05 09:00',
      '新单人任务开开发乙12-04 16:00', '旧任务-执行开开发乙12-05 17:00',
    ])
    expect(within(running).queryByText('未知')).toBeNull()
    fireEvent.click(rows[3])
    expect(onPending).toHaveBeenCalledWith('case', '新单人任务')
    expect(screen.getByRole('button', { name: '当前进行中 5' })).toBeInTheDocument()
    const chart = screen.getByRole('region', { name: '近 7 天任务事件' })
    expect(within(chart).getByText('新建任务')).toBeInTheDocument()
    const activity = screen.getByText('近 7 天动态').closest('section, .ui-panel') as HTMLElement
    expect(within(activity).getAllByText('新建任务').length).toBeGreaterThan(0)
  })
})

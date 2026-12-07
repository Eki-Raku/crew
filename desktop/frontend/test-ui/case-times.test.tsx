import { describe, expect, it, afterEach } from 'vitest'
import { cleanup, render, screen, within } from '@testing-library/react'
import type { SnapProject } from '../src/frame/chrome'
import type { ProjectSnapshot } from '../src/features/types'
import { adaptCase, adaptProjectSnapshot } from '../src/shell/data'
import { caseUpdatedAt, workRows } from '../src/shell/deskData'
import { ProjectsPage } from '../src/shell/ProjectsPage'
import { UiProvider } from '../src/ui'

afterEach(cleanup)

const created = '2026-12-05T02:00:00Z'
const roster = '2026-12-05T03:00:00Z'
const project = (cases: SnapProject['cases'], tasks: SnapProject['tasks'] = []): SnapProject => ({
  id: 'p', name: '项目', channels: [{ id: 'codex', name: 'Codex', enabled: true }],
  employees: [
    { id: 'pm', name: '经理', positionId: 'pm', channelId: 'codex', enabled: true, group: 'management' },
    { id: 'dev', name: '开发', positionId: 'dev', channelId: 'codex', enabled: true, group: 'execution' },
  ],
  cases, tasks,
})
const fresh = (id: string, extra: Partial<SnapProject['cases'][number]> = {}): SnapProject['cases'][number] => ({
  id, title: id, state: 'discussing', lastTurn: null, planVersion: null, assignmentTaskIds: [],
  managerId: 'pm', employeeIds: [], turns: [], createdAt: created, updatedAt: created, ...extra,
})

describe('任务书更新时间', () => {
  it('项目快照与任务书详情都带上后端的创建 / 更新时间，旧数据为 null', () => {
    const snapshot = {
      project: { id: 'p', name: '项目', directory: '/tmp/p' }, channels: [], employees: [], tasks: [],
      cases: [
        { id: 'a', title: 'a', state: 'discussing', manager_id: 'pm', employee_ids: [], binding: { kind: 'employee', employee_id: 'pm' }, created_at: created, updated_at: roster },
        { id: 'b', title: 'b', state: 'discussing', manager_id: 'pm', employee_ids: [], binding: { kind: 'employee', employee_id: 'pm' }, created_at: null, updated_at: null },
      ],
    } as unknown as ProjectSnapshot
    const cases = adaptProjectSnapshot(snapshot).cases
    expect(cases.map(c => [c.createdAt, c.updatedAt])).toEqual([[created, roster], [null, null]])
    const detail = adaptCase({ id: 'a', title: 'a', state: 'discussing', manager_id: 'pm', employee_ids: [],
      brief: { name: 'a.md', markdown: '# a' }, turns: [], created_at: created, updated_at: roster })
    expect([detail.createdAt, detail.updatedAt]).toEqual([created, roster])
  })

  it('新建、未沟通的任务书以更新时间作为行时间，而不是缺失', () => {
    const p = project([fresh('新任务'), fresh('单人任务', { managerId: 'dev', binding: { kind: 'employee', employee_id: 'dev' }, updatedAt: roster })])
    expect(workRows(p).map(r => [r.id, r.at])).toEqual([['新任务', created], ['单人任务', roster]])
  })

  it('行时间取任务书变更、经理交付、分工执行事件中最晚的一个', () => {
    const turnAt = '2026-12-05T04:00:00Z'
    const claimAt = '2026-12-05T05:00:00Z'
    const c = fresh('团队任务', { updatedAt: roster, lastTurn: { replied: true, failed: false, at: turnAt }, assignmentTaskIds: ['t1', 't2'] })
    const tasks: SnapProject['tasks'] = [
      { id: 't1', caseId: c.id, title: '分工一', state: 'running', latest: null,
        executions: [{ id: 'r1', ordinal: 1, employeeId: 'dev', state: 'running', claim: { state: 'claimed', at: claimAt } }] },
      { id: 't2', caseId: c.id, title: '分工二', state: 'queued', latest: null, executions: [] },
    ]
    const p = project([c], tasks)
    expect(caseUpdatedAt(p, c)).toBe(claimAt)
    expect(caseUpdatedAt(p, { ...c, assignmentTaskIds: [] })).toBe(turnAt)
    expect(caseUpdatedAt(p, { ...c, assignmentTaskIds: [], lastTurn: null })).toBe(roster)
    const rows = workRows(p)
    expect(rows.find(r => r.id === 't1')?.at).toBe(claimAt)
    // 尚未执行的分工用所属任务书的更新时间（派发时刻）
    expect(rows.find(r => r.id === 't2')?.at).toBe(roster)
  })

  it('旧数据没有任何时间时得到 null', () => {
    const p = project([fresh('旧任务', { createdAt: null, updatedAt: null })])
    expect(workRows(p)[0].at).toBeNull()
  })

  it('项目任务列表的「更新时间」显示真实时间，不出现「未知」', () => {
    const p = project([fresh('新任务', { updatedAt: roster }), fresh('旧任务', { createdAt: null, updatedAt: null })])
    render(<UiProvider><ProjectsPage project={p} /></UiProvider>)
    const row = screen.getAllByRole('row').find(r => within(r).queryByText('新任务'))!
    const time = row.querySelector('time')
    expect(time?.getAttribute('datetime')).toBe(roster)
    expect(time?.textContent).not.toBe('未知')
    expect(within(row).queryByText('未知')).toBeNull()
    const legacy = screen.getAllByRole('row').find(r => within(r).queryByText('旧任务'))!
    expect(legacy.querySelector('time')).toBeNull()
    expect(within(legacy).getByTitle('创建于记录更新时间之前，没有可显示的时间').textContent).toBe('—')
    expect(screen.queryAllByText('未知')).toHaveLength(0)
  })
})

describe('单人任务的办理归属', () => {
  const single = { kind: 'employee', employee_id: 'dev' } as const
  it('执行岗可以直接办理单人任务及其分工，经理处理中的状态可读', () => {
    const c = fresh('单人', { binding: single, managerId: 'dev', state: 'manager_running', assignmentTaskIds: ['继承分工'] })
    const task = { id: '继承分工', title: '分工', state: 'queued', latest: null }
    const rows = workRows(project([c], [task, { ...task, id: '直接指派', binding: single }]))
    expect(rows.map(row => row.owner)).toEqual(['dev', 'dev', 'dev'])
    expect(rows[0].label).toBe('负责人处理中')
  })

  it('团队任务的负责人仍须属于管理组', () => {
    const c = fresh('团队', { binding: { kind: 'team', team_id: 'team' }, managerId: 'dev' })
    expect(workRows(project([c]))[0].unassignedReason).toBe('execution_group')
  })
})

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { EmployeesPage } from '../src/shell/EmployeesPage'
import { Inspector } from '../src/shell/Inspector'
import type { EmployeePage } from '../src/features/types'
import type { SnapProject } from '../src/frame/chrome'
import { UiProvider } from '../src/ui'

const directoryFixture: EmployeePage = {
  generated_at: '2026-12-06T05:00:00Z',
  revision: 'rev-1',
  total: 3,
  next_page_cursor: null,
  employees: [
    {
      id: 'emp-coord-1',
      name: '林岚',
      enabled: true,
      project_id: 'p1',
      project_name: '主项目',
      channel_id: 'codex',
      channel_key: 'codex',
      channel_name: 'Codex 订阅',
      position_id: 'pos-coord',
      position_name: '项目经理',
      position_dimension: 'coordination',
      model: 'gpt-5.4',
      quota: { status: 'unknown' },
      activity_state: null,
      last_activity_at: null,
    },
    {
      id: 'emp-exec-1',
      name: '陈实',
      enabled: true,
      project_id: 'p1',
      project_name: '主项目',
      channel_id: 'claude',
      channel_key: 'claude',
      channel_name: 'Claude 订阅',
      position_id: 'pos-exec',
      position_name: '后端开发',
      position_dimension: 'execution',
      model: 'sonnet',
      quota: { status: 'unknown' },
      activity_state: null,
      last_activity_at: null,
    },
    {
      id: 'emp-exec-2',
      name: '许航',
      enabled: false,
      project_id: 'p2',
      project_name: '副项目',
      channel_id: 'codex',
      channel_key: 'codex',
      channel_name: 'Codex 订阅',
      position_id: 'pos-ops',
      position_name: '运维',
      position_dimension: 'execution',
      model: 'gpt-5.4',
      quota: { status: 'unknown' },
      activity_state: null,
      last_activity_at: null,
    },
  ],
}

const projectFixture: SnapProject = {
  id: 'p1',
  name: '主项目',
  channels: [
    { id: 'codex', name: 'Codex 订阅', provider: 'codex', enabled: true },
    { id: 'claude', name: 'Claude 订阅', provider: 'claude', enabled: true },
  ],
  positions: [
    { id: 'pos-coord', name: '项目经理', dimension: 'coordination' },
    { id: 'pos-exec', name: '后端开发', dimension: 'execution' },
  ],
  employees: [
    {
      id: 'emp-coord-1',
      name: '林岚',
      positionId: 'pos-coord',
      channelId: 'codex',
      model: 'gpt-5.4',
      duty: '负责项目沟通',
      enabled: true,
    },
    {
      id: 'emp-exec-1',
      name: '陈实',
      positionId: 'pos-exec',
      channelId: 'claude',
      model: 'sonnet',
      duty: '负责后端实现',
      enabled: false,
    },
  ],
  cases: [
    {
      id: 'case-1',
      title: '安全审计任务书',
      state: 'dispatched',
      managerId: 'emp-coord-1',
      employeeIds: ['emp-exec-1'],
      planVersion: 1,
      lastTurn: null,
      assignmentTaskIds: ['task-1'],
    },
  ],
  tasks: [
    {
      id: 'task-1',
      title: '鉴权审查',
      state: 'running',
      caseId: 'case-1',
      latest: null,
      executions: [
        {
          id: 'exec-1',
          ordinal: 1,
          employeeId: 'emp-exec-1',
          state: 'running',
        },
      ],
    },
  ],
}

describe('EmployeesPage 分组筛选与 Inspector 维度显示（§19.3 / §19.5）', () => {
  let errorSpy: ReturnType<typeof vi.spyOn>

  beforeEach(() => {
    errorSpy = vi.spyOn(console, 'error').mockImplementation(() => {})
  })

  afterEach(() => {
    cleanup()
    errorSpy.mockRestore()
  })

  it('按维度分组固定输出管理协调 → 控制执行，维度筛选与搜索/模型取交集', async () => {
    const user = userEvent.setup()
    render(
      <UiProvider>
        <EmployeesPage directory={directoryFixture} project={projectFixture} onCreateEmployee={() => {}} />
      </UiProvider>,
    )

    expect(screen.getByText('3 / 3')).toBeVisible()
    // 唯一 primary 按钮守卫
    expect(document.querySelectorAll('.ui-button--primary')).toHaveLength(1)

    // GroupBySelect 切「按维度」
    await user.click(screen.getByRole('button', { name: '分组：不分组' }))
    await user.click(screen.getByRole('menuitem', { name: '按维度' }))

    const headers = Array.from(document.querySelectorAll('.ui-grouped-list__group-header'), (h) =>
      Array.from(h.children, (c) => c.textContent),
    )
    expect(headers).toEqual([
      ['管理协调', '1'],
      ['控制执行', '2'],
    ])
    // 按维度分组时行内省略重复维度标签
    expect(document.querySelectorAll('.cw-shell__dimension-badge')).toHaveLength(0)

    // 切回不分组，行内展示维度标签
    await user.click(screen.getByRole('button', { name: '分组：按维度' }))
    await user.click(screen.getByRole('menuitem', { name: '不分组' }))
    expect(document.querySelectorAll('.cw-shell__dimension-badge').length).toBeGreaterThanOrEqual(3)

    // 维度 SegmentedControl（控制执行）∩ 模型 FilterChips（gpt-5.4）∩ 搜索（许）
    const dimFilter = screen.getByRole('radiogroup', { name: '按维度筛选' })
    await user.click(within(dimFilter).getByRole('radio', { name: '控制执行' }))
    expect(screen.getByText('2 / 3')).toBeVisible()

    await user.click(screen.getByRole('button', { name: 'gpt-5.4' }))
    expect(screen.getByText('1 / 3')).toBeVisible()

    fireEvent.change(screen.getByPlaceholderText('按名字搜索'), { target: { value: '许' } })
    expect(screen.getByText('1 / 3')).toBeVisible()
    expect(screen.getByText('许航')).toBeVisible()

    fireEvent.change(screen.getByPlaceholderText('按名字搜索'), { target: { value: '陈' } })
    expect(screen.getByText('0 / 3')).toBeVisible()
    expect(errorSpy).not.toHaveBeenCalled()
  })

  it('EmployeeInspector / TaskInspector / CaseInspector 准确展示维度且事实表行数 <= 6', () => {
    const { rerender } = render(
      <UiProvider>
        <Inspector
          project={projectFixture}
          selection={{ kind: 'employee', id: 'emp-exec-1' }}
          showEmployeeProject={true}
          activePage="employees"
        />
      </UiProvider>,
    )

    let labels = Array.from(document.querySelectorAll('.ui-fact-table__label'), (el) => el.textContent)
    let values = Array.from(document.querySelectorAll('.ui-fact-table__value'), (el) => el.textContent)
    expect(labels.length).toBeLessThanOrEqual(6)
    expect(labels).toEqual([
      '项目',
      '岗位',
      '维度',
      '渠道·模型',
      '职责',
      '最近执行',
    ])
    expect(values[2]).toBe('控制执行')
    expect(screen.getByText('已停用', { selector: '.cw-shell__disabled-badge' })).toBeVisible()

    // TaskInspector
    rerender(
      <UiProvider>
        <Inspector
          project={projectFixture}
          selection={{ kind: 'task', id: 'task-1' }}
          activePage="projects"
        />
      </UiProvider>,
    )
    labels = Array.from(document.querySelectorAll('.ui-fact-table__label'), (el) => el.textContent)
    values = Array.from(document.querySelectorAll('.ui-fact-table__value'), (el) => el.textContent)
    expect(labels.length).toBeLessThanOrEqual(6)
    const taskPosIdx = labels.indexOf('岗位')
    expect(taskPosIdx).toBeGreaterThanOrEqual(0)
    expect(values[taskPosIdx]).toBe('后端开发 · 控制执行')

    // CaseInspector
    rerender(
      <UiProvider>
        <Inspector
          project={projectFixture}
          selection={{ kind: 'case', id: 'case-1' }}
          activePage="projects"
        />
      </UiProvider>,
    )
    labels = Array.from(document.querySelectorAll('.ui-fact-table__label'), (el) => el.textContent)
    values = Array.from(document.querySelectorAll('.ui-fact-table__value'), (el) => el.textContent)
    expect(labels.length).toBeLessThanOrEqual(6)
    const caseMgrIdx = labels.indexOf('项目经理')
    expect(caseMgrIdx).toBeGreaterThanOrEqual(0)
    expect(values[caseMgrIdx]).toBe('林岚 · 项目经理（管理协调）')
    expect(errorSpy).not.toHaveBeenCalled()
  })
})

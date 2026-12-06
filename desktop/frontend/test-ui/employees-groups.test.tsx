import '@testing-library/jest-dom/vitest'
import { cleanup, render, screen, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, describe, expect, it } from 'vitest'
import { UiProvider } from '@/ui'
import { EmployeesPage } from '@/shell/EmployeesPage'
import { Inspector } from '@/shell/Inspector'
import type { SnapProject } from '@/frame/chrome'

afterEach(() => {
  cleanup()
})

const sampleProject: SnapProject = {
  id: 'p1',
  name: '核心项目',
  channels: [
    { id: 'codex', name: 'Codex 订阅', provider: 'codex', enabled: true },
    { id: 'antigravity', name: 'Antigravity 订阅', provider: 'antigravity', enabled: true },
  ],
  positions: [
    { id: 'pos-pm', name: '项目经理', prompt: '负责需求澄清与任务拆解', defaultGroup: 'management' },
    { id: 'pos-arch', name: '架构师', prompt: '负责系统边界与接口契约', defaultGroup: 'execution' },
    { id: 'pos-be', name: '后端开发', prompt: '', defaultGroup: 'execution' },
  ],
  employees: [
    { id: 'e-pm', name: '林岚', positionId: 'pos-pm', group: 'management', channelId: 'codex', model: 'gpt-5.4', duty: '统筹验收', enabled: true },
    { id: 'e-arch', name: '陈实', positionId: 'pos-arch', group: 'execution', channelId: 'codex', model: 'gpt-5.4', enabled: true },
    { id: 'e-be', name: '许航', positionId: 'pos-be', group: 'execution', channelId: 'antigravity', model: 'gemini-4', enabled: true },
  ],
  cases: [
    {
      id: 'c1',
      title: '系统重构任务书',
      state: 'dispatched',
      lastTurn: { replied: true, failed: false },
      planVersion: 1,
      assignmentTaskIds: ['t1'],
      managerId: 'e-pm',
      employeeIds: ['e-arch'],
    },
  ],
  tasks: [
    {
      id: 't1',
      title: '接口契约评审',
      state: 'awaiting_review',
      caseId: 'c1',
      latest: null,
      executions: [
        { id: 'ex1', ordinal: 1, employeeId: 'e-arch', employee: '陈实', channelId: 'codex', model: 'gpt-5.4', state: 'delivered' },
      ],
    },
  ],
}

describe('员工页与右栏 Inspector（§19.5）', () => {
  it('支持按分组（管理组 → 执行组）与按岗位分组，行内展示纯文字岗位 tag', async () => {
    const user = userEvent.setup()
    render(
      <UiProvider>
        <EmployeesPage project={sampleProject} />
      </UiProvider>,
    )

    // 行内展示岗位 tag
    expect(document.querySelectorAll('.cw-shell__tag').length).toBe(3)
    expect(screen.getByText('项目经理')).toBeVisible()
    expect(screen.getByText('架构师')).toBeVisible()
    expect(screen.getByText('后端开发')).toBeVisible()

    // 切「按分组」
    await user.click(screen.getByRole('button', { name: '分组：不分组' }))
    await user.click(screen.getByRole('menuitem', { name: '按分组' }))
    const groupHeaders = Array.from(document.querySelectorAll('.ui-grouped-list__group-header'), (h) =>
      Array.from(h.children, (child) => child.textContent),
    )
    expect(groupHeaders).toEqual([['管理组', '1'], ['执行组', '2']])

    // 切「按岗位」
    await user.click(screen.getByRole('button', { name: '分组：按分组' }))
    await user.click(screen.getByRole('menuitem', { name: '按岗位' }))
    const posHeaders = Array.from(document.querySelectorAll('.ui-grouped-list__group-header'), (h) =>
      Array.from(h.children, (child) => child.textContent),
    )
    expect(posHeaders).toEqual([['项目经理', '1'], ['架构师', '1'], ['后端开发', '1']])
  })

  it('分组 SegmentedControl + 岗位 Select + 名字搜索 + 模型 FilterChips 严格取交集', async () => {
    const user = userEvent.setup()
    render(
      <UiProvider>
        <EmployeesPage project={sampleProject} />
      </UiProvider>,
    )

    expect(screen.getByText('3 / 3')).toBeVisible()

    // 筛执行组 -> 2 人
    const groupFilter = screen.getByRole('radiogroup', { name: '按分组筛选' })
    await user.click(within(groupFilter).getByRole('radio', { name: '执行组' }))
    expect(screen.getByText('2 / 3')).toBeVisible()

    // 筛岗位「架构师」-> 1 人
    await user.click(screen.getByRole('button', { name: '按岗位筛选' }))
    await user.click(await screen.findByRole('option', { name: '架构师' }))
    expect(screen.getByText('1 / 3')).toBeVisible()
    expect(screen.getByText('陈实')).toBeVisible()

    // 叠加上模型筛选不匹配 -> 0 人
    await user.click(screen.getByRole('button', { name: 'gemini-4' }))
    expect(screen.getByText('0 / 3')).toBeVisible()

    // 取消模型筛选，搜索「陈」-> 1 人
    await user.click(screen.getByRole('button', { name: 'gemini-4' }))
    await user.type(screen.getByPlaceholderText('按名字搜索'), '陈')
    expect(screen.getByText('1 / 3')).toBeVisible()
  })

  it('EmployeeInspector 事实表展示分组与岗位（单项目 4 行 / 跨项目 5 行，≤ 6 行）与只读岗位提示词区块', async () => {
    const user = userEvent.setup()
    let editedPositionId = ''
    const { rerender } = render(
      <UiProvider>
        <Inspector
          project={sampleProject}
          selection={{ kind: 'employee', id: 'e-pm' }}
          activePage="employees"
          onEditPosition={(id) => { editedPositionId = id }}
        />
      </UiProvider>,
    )

    const factRowsSingle = document.querySelectorAll('.ui-fact-table__label')
    expect(factRowsSingle).toHaveLength(4)
    expect(screen.getByText('分组')).toBeVisible()
    expect(screen.getByText('管理组')).toBeVisible()
    expect(screen.getByText('岗位')).toBeVisible()
    expect(screen.getByText('岗位提示词')).toBeVisible()
    expect(screen.getByText('负责需求澄清与任务拆解')).toBeVisible()
    expect(screen.queryByRole('textbox')).toBeNull()

    await user.click(screen.getByRole('button', { name: '编辑岗位' }))
    expect(editedPositionId).toBe('pos-pm')

    // 跨项目模式 5 行
    rerender(
      <UiProvider>
        <Inspector
          project={sampleProject}
          selection={{ kind: 'employee', id: 'e-pm' }}
          activePage="employees"
          showEmployeeProject
        />
      </UiProvider>,
    )
    expect(document.querySelectorAll('.ui-fact-table__label')).toHaveLength(5)
  })

  it('TaskInspector 与 CaseInspector 展示员工所属分组且事实表 ≤ 6 行', () => {
    const { rerender } = render(
      <UiProvider>
        <Inspector project={sampleProject} selection={{ kind: 'task', id: 't1' }} activePage="projects" />
      </UiProvider>,
    )
    expect(document.querySelectorAll('.ui-fact-table__label').length).toBeLessThanOrEqual(6)
    expect(screen.getByText('架构师 · 执行组')).toBeVisible()

    rerender(
      <UiProvider>
        <Inspector project={sampleProject} selection={{ kind: 'case', id: 'c1' }} activePage="projects" />
      </UiProvider>,
    )
    expect(document.querySelectorAll('.ui-fact-table__label').length).toBeLessThanOrEqual(6)
    expect(screen.getByText('林岚 · 项目经理（管理组）')).toBeVisible()
  })
})

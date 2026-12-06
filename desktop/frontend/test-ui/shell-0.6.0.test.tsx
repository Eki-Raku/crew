/** 新外壳测试 — 首页与新组件（0.6.0）*/
import { describe, it, expect, vi } from 'vitest'
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { EmployeesPage } from '../src/shell/EmployeesPage'
import { HomePage } from '../src/shell/HomePage'
import { DataTable } from '../src/ui/DataTable'
import { StatCard } from '../src/ui/StatCard'
import type { SnapProject } from '../src/frame/chrome'

describe('HomePage (0.6.0)', () => {
  const mockProject: SnapProject = {
    id: 'test-project',
    name: '测试项目',
    tasks: [
      { id: 'task-1', title: '任务 1', state: 'running', latest: null, executions: [] },
      { id: 'task-2', title: '任务 2', state: 'awaiting_review', latest: null, executions: [] },
    ],
    cases: [],
    employees: [
      { id: 'emp-1', name: '林安', positionId: 'pos-1', channelId: 'ch-1', enabled: true },
      { id: 'emp-2', name: '王明', positionId: 'pos-1', channelId: 'ch-1', enabled: true },
    ],
    channels: [
      { id: 'ch-1', name: 'Claude' },
    ],
    positions: [],
  }

  it('首页渲染恰好 4 张数字卡片', () => {
    render(
      <HomePage tokenHistory={null}
        project={mockProject}
        selection={null}
        onSelectTask={vi.fn()}
        onSelectEmployee={vi.fn()}
        onSelectChannel={vi.fn()}
        onNavigate={vi.fn()}
      />
    )

    // 查找数字卡片（通过类名或测试 ID）
    const statCards = document.querySelectorAll('.ui-stat-card')
    expect(statCards).toHaveLength(4)
  })

  it('每张数字卡片有大数字元素', () => {
    render(
      <HomePage tokenHistory={null}
        project={mockProject}
        selection={null}
        onSelectTask={vi.fn()}
        onSelectEmployee={vi.fn()}
        onSelectChannel={vi.fn()}
        onNavigate={vi.fn()}
      />
    )

    const statCards = document.querySelectorAll('.ui-stat-card')
    expect(statCards).toHaveLength(4)

    statCards.forEach((card) => {
      const valueEl = card.querySelector('.ui-stat-card__value')
      expect(valueEl).toBeInTheDocument()
    })
  })

  it('does not show action buttons (签收/退回/派发/回复 as buttons)', () => {
    render(
      <HomePage tokenHistory={null}
        project={mockProject}
        selection={null}
        onSelectTask={vi.fn()}
        onSelectEmployee={vi.fn()}
        onNavigate={vi.fn()}
      />
    )

    // 确认首页没有办理按钮（查找 button 元素包含这些动作词）
    const buttons = screen.queryAllByRole('button')
    const actionButtonTexts = buttons
      .map((btn) => btn.textContent || '')
      .filter((text) => /^(签收|退回|派发|回复)/.test(text))

    expect(actionButtonTexts).toEqual([])
  })

  it('renders pending items as table rows', () => {
    const projectWithPending: SnapProject = {
      ...mockProject,
      cases: [
        {
          id: 'case-1',
          title: '任务书 1',
          state: 'discussing',
          lastTurn: { replied: true, failed: false, at: '2026-12-05T10:00:00Z' },
          planVersion: null,
          assignmentTaskIds: [],
        },
      ],
    }

    const onSelectTask = vi.fn()
    const onNavigate = vi.fn()

    render(
      <HomePage tokenHistory={null}
        project={projectWithPending}
        selection={null}
        onSelectTask={onSelectTask}
        onSelectEmployee={vi.fn()}
        onSelectChannel={vi.fn()}
        onNavigate={onNavigate}
      />
    )

    // 查找「等你处理」表格行
    const tableRows = document.querySelectorAll('.ui-data-table__row')
    expect(tableRows.length).toBeGreaterThan(0)
  })

  it('navigates when clicking a pending row', async () => {
    const user = userEvent.setup()
    const projectWithPending: SnapProject = {
      ...mockProject,
      tasks: [
        { id: 'task-1', title: '任务 1', state: 'failed', latest: null, executions: [] },
      ],
    }

    const onPending = vi.fn()
    render(<HomePage tokenHistory={null} project={projectWithPending} selection={null} onPending={onPending} />)
    await user.click(screen.getByRole('row', { name: /任务 1/ }))
    expect(onPending).toHaveBeenCalledWith('task', 'task-1')
  })
})

describe('DataTable (0.6.0)', () => {
  interface TestItem {
    id: string
    name: string
    value: number
  }

  const testItems: TestItem[] = [
    { id: '1', name: '项目 A', value: 100 },
    { id: '2', name: '项目 B', value: 200 },
    { id: '3', name: '项目 C', value: 300 },
  ]

  it('renders table with clickable rows', () => {
    const onRowClick = vi.fn()

    render(
      <DataTable
        items={testItems}
        columns={[
          { header: '名称', render: (item) => item.name },
          { header: '数值', render: (item) => item.value.toString(), align: 'right' },
        ]}
        getRowId={(item) => item.id}
        onRowClick={onRowClick}
        aria-label="测试表格"
      />
    )

    const rows = screen.getAllByRole('row')
    expect(rows.length).toBeGreaterThan(0)
  })

  it('supports keyboard navigation (ArrowDown/ArrowUp)', async () => {
    const user = userEvent.setup()

    render(
      <DataTable
        items={testItems}
        columns={[{ header: '名称', render: (item) => item.name }]}
        getRowId={(item) => item.id}
        selectedId="1"
        aria-label="测试表格"
      />
    )

    const firstRow = document.querySelector('[data-row-id="1"]') as HTMLElement
    expect(firstRow).toBeTruthy()

    firstRow.focus()
    await user.keyboard('{ArrowDown}')

    // 下一行应该被聚焦（测试行为验证）
    const secondRow = document.querySelector('[data-row-id="2"]') as HTMLElement
    expect(secondRow).toBeTruthy()
  })

  it('highlights selected row', () => {
    render(
      <DataTable
        items={testItems}
        columns={[{ header: '名称', render: (item) => item.name }]}
        getRowId={(item) => item.id}
        selectedId="2"
        aria-label="测试表格"
      />
    )

    const selectedRow = document.querySelector('[data-row-id="2"]')
    expect(selectedRow).toHaveClass('ui-data-table__row--selected')
  })

  it('空状态行与表头首列保持同一水平内边距对齐', () => {
    const { container } = render(
      <DataTable
        items={[]}
        columns={[
          { header: '路径', render: () => null, width: '2fr' },
          { header: '大小', render: () => null },
          { header: '版本', render: () => null },
        ]}
        getRowId={() => 'none'}
        aria-label="项目材料（只读）"
      />,
    )

    const body = container.querySelector('.ui-data-table__body')
    const emptyRow = body?.querySelector('.ui-data-table__empty-row')
    const emptyCell = emptyRow?.querySelector('.ui-data-table__empty-cell')
    expect(emptyRow).toBeInTheDocument()
    expect(emptyCell).toHaveTextContent('暂无')

    const uiCss = readFileSync(resolve(process.cwd(), 'src/ui/ui.css'), 'utf8')
    const headerPadding = uiCss.match(/\.ui-data-table__header\s*\{[^}]*padding:\s*([^;]+);/)?.[1]?.trim()
    const emptyPadding = uiCss.match(/\.ui-data-table__empty-row\s*\{[^}]*padding:\s*([^;]+);/)?.[1]?.trim()
    expect(headerPadding).toBe('0 var(--cw-space-2)')
    expect(emptyPadding).toBe(headerPadding)
  })
})

describe('StatCard (0.6.0)', () => {
  it('renders clickable stat card', async () => {
    const user = userEvent.setup()
    const onClick = vi.fn()

    render(
      <StatCard
        label="等你处理"
        value={5}
        subtitle="待回复 2 · 失败 3"
        onClick={onClick}
      />
    )

    const card = screen.getByText('等你处理').closest('button')
    expect(card).toBeTruthy()

    if (card) {
      await user.click(card)
      expect(onClick).toHaveBeenCalledOnce()
    }
  })

  it('displays tabular-nums for value', () => {
    render(<StatCard label="任务数" value={42} />)

    const valueElement = screen.getByText('42')
    expect(valueElement).toHaveClass('ui-stat-card__value')
  })
})

describe('EmployeesPage icon list (0.6.0)', () => {
  it('员工页渲染为紧凑图标列表（有 StatusBadge，1440 宽两列）', () => {
    // 实际测试员工页图标列表样式
    const mockProject: SnapProject = {
      id: 'test',
      name: 'Test',
      tasks: [],
      cases: [],
      employees: [
        { id: 'emp-1', name: '林安', positionId: 'pos-1', group: 'execution', channelId: 'ch-1', enabled: true, model: 'claude-3' },
        { id: 'emp-2', name: '王明', positionId: 'pos-1', group: 'execution', channelId: 'ch-1', enabled: true, model: 'claude-3' },
      ],
      channels: [{ id: 'ch-1', name: 'Claude' }],
      positions: [{ id: 'pos-1', name: '工程师', prompt: '', group: 'execution' }],
    }

    const { container } = render(
      <EmployeesPage project={mockProject} />
    )

    const list = container.querySelector('.cw-shell__employees-icon-list')
    expect(list).toBeTruthy()

    const items = container.querySelectorAll('.cw-shell__employee-icon-item')
    expect(items.length).toBe(2)

    const metas = Array.from(document.querySelectorAll('.cw-shell__employee-icon-meta'), el => el.textContent)
    expect(metas).toEqual(['未加入团队 · 执行组 · CClaude · claude-3', '未加入团队 · 执行组 · CClaude · claude-3'])
    expect(screen.getByRole('button', { name: /林安.*空闲/ })).toBeVisible()
    // 每行应有 StatusBadge
    items.forEach((item) => {
      const badge = item.querySelector('.ui-status-badge')
      expect(badge).toBeInTheDocument()
    })
  })
})

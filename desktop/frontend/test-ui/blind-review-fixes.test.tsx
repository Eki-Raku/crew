import { fireEvent, render, screen, within } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { Readout, UiProvider } from '@/ui'
import { ShellApp } from '@/shell/ShellApp'
import { LeftNav } from '@/shell/LeftNav'
import { PINS_STORAGE_KEY, reloadPins } from '@/shell/pins'
import { Inspector } from '@/shell/Inspector'
import { ActionBar } from '@/shell/ActionBar'
import { useShortcuts } from '@/shell/useShortcuts'
import { createDemoBridge } from '@/shell/dev/demoBridge'
import { createMVPClient } from '@/features/bridge'
import { adaptCase, adaptProjectSnapshot } from '@/shell/data'
import type { SnapProject } from '@/frame/chrome'

const sampleProject: SnapProject = {
  id: 'p1',
  name: '测试项目',
  channels: [{ id: 'ch1', name: 'Claude', enabled: true }],
  positions: [
    { id: 'pos-mgr', name: '项目经理' },
    { id: 'pos-dev', name: '工程师' },
  ],
  employees: [
    { id: 'mgr-1', name: '周宁', positionId: 'pos-mgr', channelId: 'ch1', model: 'opus', enabled: true },
    { id: 'dev-1', name: '林安', positionId: 'pos-dev', channelId: 'ch1', model: 'sonnet', enabled: true },
  ],
  cases: [
    {
      id: 'case-1',
      title: '审查任务书',
      state: 'awaiting_reply',
      managerId: 'mgr-1',
      lastTurn: null,
      planVersion: null,
      assignmentTaskIds: [],
      turns: [{ id: 'turn-1', action: 'clarify', text: '请确认范围', reply: '请确认范围', questions: ['是否包含移动端？'], failed: false }],
    },
  ],
  tasks: [
    {
      id: 'task-1',
      caseId: 'case-1',
      title: '签收项目说明',
      state: 'awaiting_review',
      latest: { id: 'ex-1', ordinal: 1, employee: '林安', state: 'awaiting_review' },
      executions: [{ id: 'ex-1', ordinal: 1, employeeId: 'dev-1', state: 'awaiting_review' }],
    },
  ],
}

describe('盲审控件与布局修复回归测试', () => {
  beforeEach(() => {
    localStorage.clear()
    reloadPins()
    window.history.replaceState({}, '', '?data=snapshot')
  })

  afterEach(() => {
    vi.restoreAllMocks()
  })

  it('1. Readout 无操作时渲染为 span 而非 button，有 details 时渲染为 button', () => {
    const { container } = render(
      <UiProvider>
        <Readout text="运行中 2" />
        <Readout text="同步正常" details={<div>详情内容</div>} />
      </UiProvider>
    )
    expect(screen.queryByRole('button', { name: '运行中 2' })).toBeNull()
    const plain = screen.getByText('运行中 2').closest('.ui-readout')
    expect(plain?.tagName).toBe('SPAN')
    const interactive = screen.getByRole('button', { name: '同步正常' })
    expect(interactive.tagName).toBe('BUTTON')
    expect(container.querySelectorAll('button.ui-readout')).toHaveLength(1)
  })

  it('2. Home 近 7 天任务事件头部按钮为 type="button"', async () => {
    render(
      <UiProvider>
        <ShellApp />
      </UiProvider>
    )
    const runningBtn = await screen.findByRole('button', { name: /^当前进行中/ })
    const failedBtn = screen.getByRole('button', { name: /^当前失败/ })
    expect(runningBtn).toHaveAttribute('type', 'button')
    expect(failedBtn).toHaveAttribute('type', 'button')
  })

  it('3. 顶栏以可点击面包屑替代项目下拉切换器，支持在 L1 项目矩阵与 L2 工作区间切换', async () => {
    render(
      <UiProvider>
        <ShellApp />
      </UiProvider>
    )
    expect(document.querySelector('.cw-shell__project-btn')).toBeNull()
    fireEvent.click(await screen.findByText('项目空间', { selector: '.cw-shell__nav-label' }))
    fireEvent.click(await screen.findByLabelText(/进入项目 白鹭审计验收/))
    const nav = await screen.findByRole('navigation', { name: '当前位置' })
    expect(nav).toHaveTextContent('项目空间')
    expect(nav).toHaveTextContent('白鹭审计验收')
  })

  it('4. 取消常驻右栏与抽屉，常规页面按需打开居中详情弹窗（默认关闭、主动触发才弹出）', async () => {
    Object.defineProperty(window, 'innerWidth', { configurable: true, writable: true, value: 1280 })
    render(
      <UiProvider>
        <ShellApp />
      </UiProvider>
    )
    await screen.findByRole('table', { name: '待办' })
    expect(document.querySelector('.cw-shell')).toHaveAttribute('data-inspector-collapsed', 'true')
    expect(document.querySelector('.cw-shell__inspector-scrim')).toBeNull()

    fireEvent.click(screen.getByRole('button', { name: '打开详情弹窗 ⌘⌥I' }))
    expect(document.querySelector('.cw-shell')).toHaveAttribute('data-inspector-collapsed', 'false')
    expect(document.querySelector('.cw-shell__inspector-scrim')).not.toBeNull()
    expect(screen.getByRole('dialog', { name: '详情' })).toBeVisible()
  })

  it('5. 更多菜单隐藏未实现占位页并清理已置顶的占位页', async () => {
    localStorage.setItem(
      PINS_STORAGE_KEY,
      JSON.stringify([
        { kind: 'page', id: 'delivery', label: '交付' },
        { kind: 'page', id: 'settings', label: '设置' },
        { kind: 'page', id: 'usage', label: '用量' },
      ])
    )
    reloadPins()

    render(
      <UiProvider>
        <LeftNav activePage="home" onPageChange={() => {}} project={sampleProject} />
      </UiProvider>
    )

    expect(JSON.parse(localStorage.getItem(PINS_STORAGE_KEY) || '[]')).toEqual([
      { kind: 'page', id: 'settings', label: '设置' },
      { kind: 'page', id: 'usage', label: '用量' },
    ])

    fireEvent.pointerDown(screen.getByRole('button', { name: '更多功能' }), {
      button: 0,
      ctrlKey: false,
      pointerType: 'mouse',
    })
    expect(await screen.findByRole('menuitem', { name: '用量' })).toBeVisible()
    expect(screen.getByRole('menuitem', { name: '设置' })).toBeVisible()
    expect(screen.queryByRole('menuitem', { name: '对话' })).toBeNull()
    expect(screen.queryByRole('menuitem', { name: '交付' })).toBeNull()
    expect(screen.queryByRole('menuitem', { name: '渠道与额度' })).toBeNull()
  })

  it('6. 经理工作台有「← 团队」返回按钮、列表容器与卡片下边距，且右栏空状态按场景区分', async () => {
    render(
      <UiProvider>
        <ShellApp />
      </UiProvider>
    )
    const homeTable = await screen.findByRole('table', { name: '待办' })
    fireEvent.click(within(homeTable).getAllByRole('row')[1])

    const backBtn = await screen.findByRole('button', { name: '← 团队' })
    expect(document.querySelector('.cw-shell__list-container')).not.toBeNull()
    expect(document.querySelector('.cw-shell__desk-stats')).not.toBeNull()

    fireEvent.click(backBtn)
    expect(await screen.findByRole('heading', { name: '团队' })).toBeVisible()

    const { rerender } = render(
      <UiProvider>
        <Inspector project={sampleProject} selection={null} activePage="team" inDesk />
      </UiProvider>
    )
    expect(screen.getByText('选中一项待办查看详情')).toBeVisible()

    rerender(
      <UiProvider>
        <Inspector project={sampleProject} selection={null} activePage="projects" projectViewMode="matrix" />
      </UiProvider>
    )
    expect(screen.getByText('点击任意项目卡片进入工作区')).toBeVisible()
  })

  it('7. 左栏核心导航项为原生 button 元素', () => {
    render(
      <UiProvider>
        <LeftNav activePage="home" onPageChange={() => {}} project={sampleProject} />
      </UiProvider>
    )
    const homeBtn = screen.getByRole('button', { name: '首页' })
    const empBtn = screen.getByRole('button', { name: '员工' })
    const teamBtn = screen.getByRole('button', { name: '团队' })
    const projBtn = screen.getByRole('button', { name: /项目空间/ })
    expect(homeBtn.tagName).toBe('BUTTON')
    expect(empBtn.tagName).toBe('BUTTON')
    expect(teamBtn.tagName).toBe('BUTTON')
    expect(projBtn.tagName).toBe('BUTTON')
  })

  it('8. 团队页按管理组与执行组展示成员且渠道模型标签保留', async () => {
    const { bridge } = createDemoBridge()
    window.history.replaceState({}, '', '/')
    window.go = { main: { Desktop: { CallMVP: (raw: string) => bridge.CallMVP!(raw) } } }
    render(
      <UiProvider>
        <ShellApp />
      </UiProvider>
    )
    fireEvent.click(await screen.findByRole('button', { name: '团队' }))
    const mgmtSection = await screen.findByRole('region', { name: '管理组' })
    expect(within(mgmtSection).getByText('周宁')).toBeVisible()
    expect(document.querySelectorAll('.cw-shell__team-member-channel').length).toBeGreaterThanOrEqual(3)
    delete window.go
  })

  it('9 & 13. 项目空间 L2 统一任务列表无空阶段列，标题保留省略号与 title 属性', async () => {
    render(
      <UiProvider>
        <ShellApp />
      </UiProvider>
    )
    fireEvent.click(await screen.findByRole('button', { name: /项目空间/ }))
    fireEvent.click(await screen.findByLabelText(/进入项目 白鹭审计验收/))
    const taskTable = within(await screen.findByRole('table', { name: '项目任务列表' }))
    expect(taskTable.queryByRole('columnheader', { name: '阶段' })).toBeNull()

    const rows = taskTable.getAllByRole('row')
    const firstDataRow = rows[1]
    const cells = within(firstDataRow).getAllByRole('cell')
    expect(cells[0].querySelector('.cw-proj-task-title')).toHaveAttribute('title')
  })

  it('10. 首页待办表移除冗余状态列并给对象列设置最小宽度', async () => {
    render(
      <UiProvider>
        <ShellApp />
      </UiProvider>
    )
    const homeTable = within(await screen.findByRole('table', { name: '待办' }))
    expect(homeTable.queryByRole('columnheader', { name: '状态' })).toBeNull()
    const rows = homeTable.getAllByRole('row')
    expect(rows[0].style.gridTemplateColumns).toBe('minmax(120px, 1fr) 56px 64px 72px 64px')
  })

  it('11. 回复弹窗不重复显示标题，且经理提问带说话人标签与引用块', async () => {
    const { bridge } = createDemoBridge()
    const client = createMVPClient(() => bridge)
    const raw = await client.readProject('demo')
    const project = adaptProjectSnapshot(raw)
    project.cases = [adaptCase(await client.readCase('demo', 'brief'))]

    render(
      <UiProvider>
        <ActionBar
          project={project}
          raw={raw}
          client={client}
          snapshot={false}
          refresh={async () => {}}
          selection={{ kind: 'case', id: 'brief' }}
        />
      </UiProvider>
    )

    fireEvent.click(screen.getByRole('button', { name: '回复' }))
    const dialog = await screen.findByRole('dialog')
    const heading = within(dialog).getByRole('heading', { name: '回复 · 审查任务书' })
    expect(heading).toBeVisible()
    expect(within(dialog).queryByText('审查任务书')).toBeNull()

    const quote = dialog.querySelector('blockquote.cw-shell__dialog-quote')
    expect(quote).not.toBeNull()
    expect(within(quote as HTMLElement).getByText('周宁')).toBeVisible()
    expect(within(quote as HTMLElement).getByText('是否使用 Markdown？')).toBeVisible()
  })

  it('12. 快捷键 ⌘⌥I 通过 e.code === "KeyI" 响应 macOS Option+I', () => {
    const onToggleInspector = vi.fn()
    function Probe() {
      useShortcuts({
        onBack: () => {},
        onForward: () => {},
        onToggleNav: () => {},
        onToggleInspector,
      })
      return null
    }
    render(<Probe />)

    fireEvent.keyDown(window, { key: 'ˆ', code: 'KeyI', metaKey: true, ctrlKey: true, altKey: true })
    expect(onToggleInspector).toHaveBeenCalledTimes(1)
  })
})

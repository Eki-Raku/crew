import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { cleanup, render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { ShellApp } from '../src/shell/ShellApp'
import { createFixtureBridge } from '../src/shell/dev/fixtureBridge'
import { UiProvider } from '../src/ui'

function setupTeamApp(seed: Parameters<typeof createFixtureBridge>[0]) {
  const fixture = createFixtureBridge(seed)
  window.history.replaceState({}, '', '/')
  window.go = { main: { Desktop: fixture.bridge as never } }
  render(
    <UiProvider>
      <ShellApp />
    </UiProvider>,
  )
  return fixture
}

describe('TeamPage 双维度分组（§19.3 / §19.5）', () => {
  let errorSpy: ReturnType<typeof vi.spyOn>

  beforeEach(() => {
    errorSpy = vi.spyOn(console, 'error').mockImplementation(() => {})
  })

  afterEach(() => {
    cleanup()
    delete window.go
    errorSpy.mockRestore()
  })

  it('按固定顺序渲染「管理协调 / 控制执行」分区、精确计数、仅管理协调岗有待办入口', async () => {
    const user = userEvent.setup()
    setupTeamApp({
      projects: [{ id: 'p1', name: '双维度项目', directory: '/Users/test/dim' }],
      channelsByProject: {
        p1: [
          { id: 'codex', name: 'Codex 订阅', provider: 'codex', enabled: true },
          { id: 'antigravity', name: 'Antigravity 订阅', provider: 'antigravity', enabled: true },
        ],
      },
      positionsByProject: {
        p1: [
          { id: 'pos-exec-pm', name: '项目经理（执行误标测试）', dimension: 'execution' },
          { id: 'pos-coord', name: '统筹办公室', dimension: 'coordination' },
        ],
      },
      employeesByProject: {
        p1: [
          {
            id: 'emp-coord',
            position_id: 'pos-coord',
            name: '周明',
            channel_id: 'antigravity',
            model: 'sonnet',
            effort: 'medium',
            instructions: '',
            enabled: true,
          },
          {
            id: 'emp-exec-1',
            position_id: 'pos-exec-pm',
            name: '陈实',
            channel_id: 'codex',
            model: 'gpt-5.4',
            effort: 'high',
            instructions: '',
            enabled: true,
          },
          {
            id: 'emp-exec-2',
            position_id: 'pos-exec-pm',
            name: '许航',
            channel_id: 'codex',
            model: 'gpt-5.4',
            effort: 'high',
            instructions: '',
            enabled: false,
          },
        ],
      },
      tasksByProject: { p1: [] },
      casesByProject: {
        p1: [
          {
            id: 'case-1',
            title: '安全审查',
            manager_id: 'emp-coord',
            employee_ids: ['emp-exec-1'],
            brief: { name: 'brief.md', markdown: '# 审查' },
            state: 'discussing',
            turns: [],
          },
        ],
      },
    })

    await user.click(await screen.findByRole('button', { name: /团队/ }))

    const sections = Array.from(document.querySelectorAll('.cw-shell__dimension-section'))
    expect(sections).toHaveLength(2)
    expect(sections[0]).toHaveAttribute('data-dimension', 'coordination')
    expect(sections[1]).toHaveAttribute('data-dimension', 'execution')

    const coordSection = within(sections[0] as HTMLElement)
    const execSection = within(sections[1] as HTMLElement)

    expect(coordSection.getByText('管理协调')).toBeVisible()
    expect(coordSection.getByText('1 个岗位 · 1 人')).toBeVisible()
    expect(coordSection.getByRole('button', { name: '待办 1' })).toBeVisible()

    // 即使岗位名称含「项目经理」，只要 dimension === 'execution' 就不渲染待办入口
    expect(execSection.getByText('控制执行')).toBeVisible()
    expect(execSection.getByText('1 个岗位 · 2 人')).toBeVisible()
    expect(execSection.queryByRole('button', { name: /待办/ })).toBeNull()

    // 渠道使用 ChannelIcon + 短名
    expect(document.querySelector('[data-channel-icon="antigravity"]')).not.toBeNull()
    expect(document.querySelector('[data-channel-icon="codex"]')).not.toBeNull()
    expect(coordSection.getByText(/Antigravity/)).toBeVisible()
    expect(execSection.getAllByText(/Codex/)).toHaveLength(2)

    // 唯一 primary 按钮守卫
    expect(document.querySelectorAll('.ui-button--primary')).toHaveLength(1)

    // 进入管理协调岗 ManagerDesk，页头带「管理协调」中性标签
    await user.click(coordSection.getByRole('button', { name: '待办 1' }))
    expect(await screen.findByRole('heading', { name: '统筹办公室 · 办理' })).toBeVisible()
    expect(screen.getByText('管理协调', { selector: '.cw-shell__dimension-badge' })).toBeVisible()
    expect(errorSpy).not.toHaveBeenCalled()
  })

  it('单侧维度为空时显示单侧空态与预选维度的「新建岗位」入口（双向）', async () => {
    const user = userEvent.setup()
    setupTeamApp({
      projects: [{ id: 'p1', name: '单侧空态项目', directory: '/Users/test/empty-side' }],
      channelsByProject: { p1: [{ id: 'codex', name: 'Codex', provider: 'codex', enabled: true }] },
      positionsByProject: {
        p1: [{ id: 'pos-exec', name: '后端开发', dimension: 'execution' }],
      },
      employeesByProject: { p1: [] },
      tasksByProject: { p1: [] },
      casesByProject: { p1: [] },
    })

    await user.click(await screen.findByRole('button', { name: /团队/ }))

    expect(await screen.findByText('还没有管理协调岗位（如项目经理、PMO）')).toBeVisible()
    const emptyBox = document.querySelector('.cw-shell__dimension-empty') as HTMLElement
    const createCoordBtn = within(emptyBox).getByRole('button', { name: '新建管理协调岗位' })
    // 双按钮（分区头 ghost 与空态 ghost）均预选 coordination，这里点空态按钮
    await user.click(createCoordBtn)

    const dialog = await screen.findByRole('dialog', { name: '新建岗位' })
    const radiogroup = within(dialog).getByRole('radiogroup', { name: '所属维度' })
    expect(within(radiogroup).getByRole('radio', { name: '管理协调' })).toHaveAttribute('aria-checked', 'true')
    await user.click(within(dialog).getByRole('button', { name: '取消' }))
    await waitFor(() => expect(screen.queryByRole('dialog', { name: '新建岗位' })).not.toBeInTheDocument())
    expect(errorSpy).not.toHaveBeenCalled()
  })

  it('控制执行维度为空时显示单侧空态并预选 execution', async () => {
    const user = userEvent.setup()
    setupTeamApp({
      projects: [{ id: 'p1', name: '反向空态项目', directory: '/Users/test/empty-exec' }],
      channelsByProject: { p1: [{ id: 'codex', name: 'Codex', provider: 'codex', enabled: true }] },
      positionsByProject: {
        p1: [{ id: 'pos-coord', name: '项目经理', dimension: 'coordination' }],
      },
      employeesByProject: { p1: [] },
      tasksByProject: { p1: [] },
      casesByProject: { p1: [] },
    })

    await user.click(await screen.findByRole('button', { name: /团队/ }))

    expect(await screen.findByText('还没有控制执行岗位（如后端开发、架构师、运维）')).toBeVisible()
    const emptyBox = document.querySelector('.cw-shell__dimension-empty') as HTMLElement
    await user.click(within(emptyBox).getByRole('button', { name: '新建控制执行岗位' }))

    const dialog = await screen.findByRole('dialog', { name: '新建岗位' })
    const radiogroup = within(dialog).getByRole('radiogroup', { name: '所属维度' })
    expect(within(radiogroup).getByRole('radio', { name: '控制执行' })).toHaveAttribute('aria-checked', 'true')
    expect(errorSpy).not.toHaveBeenCalled()
  })

  it('原 managerId 对应岗位为控制执行时，待办自动归入「未归属管理岗」并可进入办理', async () => {
    const user = userEvent.setup()
    setupTeamApp({
      projects: [{ id: 'p1', name: '孤立待办项目', directory: '/Users/test/orphan' }],
      channelsByProject: { p1: [{ id: 'codex', name: 'Codex', provider: 'codex', enabled: true }] },
      positionsByProject: {
        p1: [{ id: 'pos-exec', name: '后端开发', dimension: 'execution' }],
      },
      employeesByProject: {
        p1: [
          {
            id: 'emp-exec',
            position_id: 'pos-exec',
            name: '陈实',
            channel_id: 'codex',
            model: 'gpt-5.4',
            effort: 'high',
            instructions: '',
            enabled: true,
          },
        ],
      },
      tasksByProject: { p1: [] },
      casesByProject: {
        p1: [
          {
            id: 'case-orphan',
            title: '跨维度待办任务书',
            manager_id: 'emp-exec',
            employee_ids: ['emp-exec'],
            brief: { name: 'brief.md', markdown: '# 审查' },
            state: 'discussing',
            turns: [],
          },
        ],
      },
    })

    await user.click(await screen.findByRole('button', { name: /团队/ }))

    expect(await screen.findByText('未归属管理岗')).toBeVisible()
    expect(screen.getByText('负责人员所在岗位属于控制执行维度')).toBeVisible()
    const pageContent = document.querySelector('.cw-shell__page-content') as HTMLElement
    const todoBtn = within(pageContent).getByRole('button', { name: '待办 1' })
    await user.click(todoBtn)

    expect(await screen.findByRole('heading', { name: '未归属管理岗 · 办理' })).toBeVisible()
    expect(screen.getByText('负责人员所在岗位属于控制执行维度')).toBeVisible()
    expect(screen.getByText('跨维度待办任务书')).toBeVisible()
    expect(errorSpy).not.toHaveBeenCalled()
  })
})

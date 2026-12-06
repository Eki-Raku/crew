import '@testing-library/jest-dom/vitest'
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, describe, expect, it } from 'vitest'
import { UiProvider } from '@/ui'
import { ShellApp } from '@/shell/ShellApp'
import { TeamPage } from '@/shell/TeamPage'
import { createFixtureBridge } from '@/shell/dev/fixtureBridge'
import type { SnapProject } from '@/frame/chrome'
import { workRows } from '@/shell/deskData'

afterEach(() => {
  cleanup()
  delete window.go
  window.history.replaceState({}, '', '/')
})

function setupTeamApp(seed: Parameters<typeof createFixtureBridge>[0]) {
  const fixture = createFixtureBridge(seed)
  window.go = {
    main: {
      Desktop: {
        CallMVP: (raw: string) => fixture.bridge.CallMVP!(raw),
      },
    },
  }
  render(
    <UiProvider>
      <ShellApp />
    </UiProvider>,
  )
  return fixture
}

describe('团队页双分组与岗位库（§19.5）', () => {
  it('固定渲染管理组与执行组两分区，不按岗位拆分子分组，行内展示岗位 tag、ChannelIcon 与待办入口', () => {
    const project: SnapProject = {
      id: 'p1',
      name: '核心项目',
      channels: [
        { id: 'codex', name: 'Codex 订阅', provider: 'codex', enabled: true },
        { id: 'antigravity', name: 'Antigravity 订阅', provider: 'antigravity', enabled: true },
      ],
      positions: [
        { id: 'pos-pm', name: '项目经理', prompt: '负责需求澄清与验收', defaultGroup: 'management' },
        { id: 'pos-arch', name: '架构师', prompt: '负责系统边界与接口契约', defaultGroup: 'execution' },
      ],
      employees: [
        { id: 'e-pm', name: '林岚', positionId: 'pos-pm', group: 'management', channelId: 'codex', model: 'gpt-5.4', enabled: true },
        { id: 'e-arch', name: '陈实', positionId: 'pos-arch', group: 'execution', channelId: 'antigravity', model: 'gemini-4', enabled: true },
      ],
      cases: [
        {
          id: 'c1',
          title: '架构评审',
          state: 'discussing',
          lastTurn: { replied: true, failed: false },
          planVersion: 1,
          assignmentTaskIds: [],
          managerId: 'e-pm',
          employeeIds: ['e-arch'],
        },
      ],
      tasks: [],
    }

    const { container } = render(
      <UiProvider>
        <TeamPage
          project={project}
          rows={workRows(project)}
          onCreateEmployee={() => {}}
          onCreateEmployeeInGroup={() => {}}
          onCreatePosition={() => {}}
          onEditPosition={() => {}}
          onArchivePosition={() => {}}
          onEditEmployee={() => {}}
          onChangeEmployeeGroup={() => {}}
          onToggleEmployeeEnabled={() => {}}
          onDesk={() => {}}
        />
      </UiProvider>,
    )

    const sections = Array.from(container.querySelectorAll<HTMLElement>('.cw-shell__group-section'))
    expect(sections.map((s) => s.dataset.group)).toEqual(['management', 'execution'])
    expect(container.querySelectorAll('.cw-shell__position .cw-shell__member')).toHaveLength(0)

    const mgmtSection = sections[0]
    const execSection = sections[1]
    expect(within(mgmtSection).getByText('管理组')).toBeVisible()
    expect(within(mgmtSection).getByText('林岚')).toBeVisible()
    expect(within(mgmtSection).getByText('项目经理')).toBeVisible()
    expect(within(mgmtSection).getByRole('button', { name: '待办 1' })).toBeVisible()

    expect(within(execSection).getByText('执行组')).toBeVisible()
    expect(within(execSection).getByText('陈实')).toBeVisible()
    expect(within(execSection).getByText('架构师')).toBeVisible()
    expect(within(execSection).queryByRole('button', { name: /待办/ })).toBeNull()

    expect(container.querySelectorAll('[data-channel-icon]').length).toBeGreaterThanOrEqual(2)

    // 全页唯一 primary 按钮
    const primaries = Array.from(container.querySelectorAll<HTMLButtonElement>('button.ui-button--primary')).filter(
      (b) => !b.disabled,
    )
    expect(primaries).toHaveLength(1)
    expect(primaries[0]).toHaveTextContent('新建员工')
  })

  it('单侧或双侧 0 成员时保留两分区空态并渲染添加员工，点击预选对应 group', async () => {
    const user = userEvent.setup()
    setupTeamApp({
      projects: [{ id: 'p1', name: '空团队项目', directory: '/Users/test/empty' }],
      channelsByProject: { p1: [{ id: 'codex', name: 'Codex 订阅', provider: 'codex', enabled: true }] },
      positionsByProject: { p1: [] },
      employeesByProject: { p1: [] },
      tasksByProject: { p1: [] },
      casesByProject: { p1: [] },
    })

    await user.click(await screen.findByRole('button', { name: /团队/ }))
    expect(await screen.findByText('管理组暂无成员')).toBeVisible()
    expect(screen.getByText('执行组暂无成员')).toBeVisible()
    expect(screen.getByText('还没有岗位，点击新建岗位或在新建员工时就地创建')).toBeVisible()

    await user.click(screen.getByRole('button', { name: '向管理组添加员工' }))
    const dialog = await screen.findByRole('dialog', { name: '新建员工' })
    const mgmtRadio = within(dialog).getByRole('radio', { name: '管理组' })
    expect(mgmtRadio).toHaveAttribute('aria-checked', 'true')
  })

  it('管理组成员名下待办在改组为 execution 后归入未归属管理组且可办理', async () => {
    const user = userEvent.setup()
    setupTeamApp({
      projects: [{ id: 'p1', name: '演示项目', directory: '/Users/test/demo' }],
      channelsByProject: { p1: [{ id: 'codex', name: 'Codex 订阅', provider: 'codex', enabled: true }] },
      positionsByProject: {
        p1: [{ id: 'pos-pm', name: '项目经理', prompt: '统筹需求与验收', default_group: 'management' }],
      },
      employeesByProject: {
        p1: [
          {
            id: 'e-pm',
            position_id: 'pos-pm',
            group: 'management',
            name: '林岚',
            channel_id: 'codex',
            model: 'gpt-5.4',
            effort: '',
            instructions: '',
            enabled: true,
          },
        ],
      },
      tasksByProject: {
        p1: [
          {
            id: 't1',
            title: '验收报告',
            objective: '核对交付物',
            acceptance: ['通过'],
            state: 'awaiting_review',
            executions: [
              { id: 'ex1', employee_id: 'e-pm', channel_id: 'codex', state: 'delivered', artifact: { id: 'a1', version: 'v1' } },
            ],
          },
        ],
      },
      casesByProject: { p1: [] },
    })

    await user.click(await screen.findByRole('button', { name: /团队/ }))
    expect(await screen.findByText('林岚')).toBeVisible()

    const memberMenu = screen.getByRole('button', { name: '林岚 成员操作' })
    fireEvent.pointerDown(memberMenu, { button: 0, ctrlKey: false, pointerType: 'mouse' })
    await user.click(await screen.findByRole('menuitem', { name: '移至执行组' }))

    await waitFor(() => {
      const execSection = document.querySelector('[data-group="execution"]') as HTMLElement
      expect(within(execSection).getByText('林岚')).toBeVisible()
    })
    const unassignedSection = screen.getByText('未归属管理组').closest('section') as HTMLElement
    expect(unassignedSection).toBeVisible()
    expect(within(unassignedSection).getByText('数据里没有负责的管理组成员')).toBeVisible()
    await user.click(within(unassignedSection).getByRole('button', { name: '待办 1' }))
    expect(await screen.findByRole('heading', { name: /未归属管理组 · 办理/ })).toBeVisible()
  })

  it('页底岗位库支持新建、编辑与归档保护（有启用员工禁用确认按钮）', async () => {
    const user = userEvent.setup()
    setupTeamApp({
      projects: [{ id: 'p1', name: '演示项目', directory: '/Users/test/demo' }],
      channelsByProject: { p1: [{ id: 'codex', name: 'Codex 订阅', provider: 'codex', enabled: true }] },
      positionsByProject: {
        p1: [{ id: 'pos-arch', name: '架构师', prompt: '负责系统边界', default_group: 'execution' }],
      },
      employeesByProject: {
        p1: [
          {
            id: 'e1',
            position_id: 'pos-arch',
            group: 'execution',
            name: '陈实',
            channel_id: 'codex',
            model: 'gpt-5.4',
            effort: '',
            instructions: '',
            enabled: true,
          },
        ],
      },
      tasksByProject: { p1: [] },
      casesByProject: { p1: [] },
    })

    await user.click(await screen.findByRole('button', { name: /团队/ }))
    const lib = document.getElementById('position-library') as HTMLElement
    expect(within(lib).getByText('岗位库 · 1 个岗位')).toBeVisible()

    // 新建岗位
    await user.click(within(lib).getByRole('button', { name: '新建岗位' }))
    const createDialog = await screen.findByRole('dialog', { name: '新建岗位' })
    await user.type(within(createDialog).getByLabelText(/岗位名称/), '运维')
    await user.type(within(createDialog).getByLabelText(/岗位提示词/), '负责部署与监控')
    await user.click(within(createDialog).getByRole('button', { name: '创建岗位' }))
    await waitFor(() => expect(screen.queryByRole('dialog', { name: '新建岗位' })).not.toBeInTheDocument())
    expect(within(lib).getByText('岗位库 · 2 个岗位')).toBeVisible()

    // 有启用员工的岗位归档被禁用并显示精确人数
    const archMenu = within(lib).getByRole('button', { name: '架构师 岗位操作' })
    fireEvent.pointerDown(archMenu, { button: 0, ctrlKey: false, pointerType: 'mouse' })
    await user.click(await screen.findByRole('menuitem', { name: '归档岗位' }))
    const archiveBlockedDialog = await screen.findByRole('dialog', { name: '归档岗位「架构师」' })
    expect(within(archiveBlockedDialog).getByText('该岗位仍关联 1 位启用中的员工，请先为这些员工更换岗位或停用后再归档。')).toBeVisible()
    expect(within(archiveBlockedDialog).getByRole('button', { name: '归档岗位' })).toBeDisabled()
    await user.click(within(archiveBlockedDialog).getByRole('button', { name: '取消' }))

    // 0 员工岗位可归档
    const opsMenu = within(lib).getByRole('button', { name: '运维 岗位操作' })
    fireEvent.pointerDown(opsMenu, { button: 0, ctrlKey: false, pointerType: 'mouse' })
    await user.click(await screen.findByRole('menuitem', { name: '归档岗位' }))
    const archiveOkDialog = await screen.findByRole('dialog', { name: '归档岗位「运维」' })
    expect(within(archiveOkDialog).getByRole('button', { name: '归档岗位' })).toBeEnabled()
    await user.click(within(archiveOkDialog).getByRole('button', { name: '归档岗位' }))
    await waitFor(() => expect(within(lib).getByText('岗位库 · 1 个岗位')).toBeVisible())
  })

  it('组织模块 CSS 不含左侧装饰色条（border-left）', () => {
    const shellCss = readFileSync(resolve(__dirname, '../src/shell/shell.css'), 'utf8')
    const orgSection = shellCss.slice(shellCss.indexOf('组织模型：管理组'))
    expect(orgSection).not.toMatch(/border-left/)
  })
})

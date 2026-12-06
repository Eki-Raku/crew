import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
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

describe('PositionPanel & 关联表单维度选择器（§19.3 / §19.5）', () => {
  let errorSpy: ReturnType<typeof vi.spyOn>

  beforeEach(() => {
    errorSpy = vi.spyOn(console, 'error').mockImplementation(() => {})
  })

  afterEach(() => {
    cleanup()
    delete window.go
    errorSpy.mockRestore()
  })

  it('页头新建默认选中 execution，管理协调分区新建预选 coordination，支持键盘 ←/→ 切换并同步说明与保存 payload', async () => {
    const user = userEvent.setup()
    const fixture = setupTeamApp({
      projects: [{ id: 'p1', name: '演示项目', directory: '/Users/test/demo' }],
      channelsByProject: { p1: [{ id: 'codex', name: 'Codex', provider: 'codex', enabled: true }] },
      positionsByProject: {
        p1: [{ id: 'pos-exec', name: '后端开发', dimension: 'execution' }],
      },
      employeesByProject: { p1: [] },
      tasksByProject: { p1: [] },
      casesByProject: { p1: [] },
    })

    await user.click(await screen.findByRole('button', { name: /团队/ }))

    // 1. 页头「新建岗位」默认选中 execution
    const pageHeader = document.querySelector('.cw-shell__page-header-row') as HTMLElement
    await user.click(within(pageHeader).getByRole('button', { name: '新建岗位' }))

    let dialog = await screen.findByRole('dialog', { name: '新建岗位' })
    let radiogroup = within(dialog).getByRole('radiogroup', { name: '所属维度' })
    expect(radiogroup).toHaveAttribute('aria-required', 'true')
    const execRadio = within(radiogroup).getByRole('radio', { name: '控制执行' })
    const coordRadio = within(radiogroup).getByRole('radio', { name: '管理协调' })
    expect(execRadio).toHaveAttribute('aria-checked', 'true')
    expect(within(dialog).getByText('负责领取任务、独立执行与交付产物（如后端开发、架构师、运维）')).toBeVisible()

    // 键盘 ← 切换至管理协调并更新动态说明
    execRadio.focus()
    fireEvent.keyDown(execRadio, { key: 'ArrowLeft' })
    expect(coordRadio).toHaveAttribute('aria-checked', 'true')
    expect(within(dialog).getByText('负责沟通需求、派发任务、签收与退回（如项目经理、PMO）')).toBeVisible()

    // 键盘 → 切回控制执行
    fireEvent.keyDown(coordRadio, { key: 'ArrowRight' })
    expect(execRadio).toHaveAttribute('aria-checked', 'true')

    await user.click(within(dialog).getByRole('button', { name: '取消' }))
    await waitFor(() => expect(screen.queryByRole('dialog', { name: '新建岗位' })).not.toBeInTheDocument())

    // 2. 管理协调分区头「新建岗位」预选 coordination，提交携带 dimension
    const coordHeader = document.querySelector('[data-dimension="coordination"] .cw-shell__dimension-header') as HTMLElement
    await user.click(within(coordHeader).getByRole('button', { name: '新建管理协调岗位' }))
    dialog = await screen.findByRole('dialog', { name: '新建岗位' })
    radiogroup = within(dialog).getByRole('radiogroup', { name: '所属维度' })
    expect(within(radiogroup).getByRole('radio', { name: '管理协调' })).toHaveAttribute('aria-checked', 'true')

    await user.type(within(dialog).getByLabelText(/岗位名称/), 'PMO 办公室')
    await user.click(within(dialog).getByRole('button', { name: '创建岗位' }))

    await waitFor(() => expect(screen.queryByRole('dialog', { name: '新建岗位' })).not.toBeInTheDocument())
    const createCall = fixture.state.dispatchCalls.find((c) => c.op === 'position.create')
    expect(createCall?.data).toEqual({
      project_id: 'p1',
      name: 'PMO 办公室',
      dimension: 'coordination',
    })
    expect(await screen.findByText('PMO 办公室 · 0 人')).toBeVisible()
    expect(errorSpy).not.toHaveBeenCalled()
  })

  it('编辑态仅改维度可保存并跨分区即时移动，带待办管理岗切至 execution 显示非阻断提醒', async () => {
    const user = userEvent.setup()
    const fixture = setupTeamApp({
      projects: [{ id: 'p1', name: '演示项目', directory: '/Users/test/demo' }],
      channelsByProject: { p1: [{ id: 'codex', name: 'Codex', provider: 'codex', enabled: true }] },
      positionsByProject: {
        p1: [
          { id: 'pos-coord', name: '项目经理', dimension: 'coordination' },
          { id: 'pos-exec', name: '后端开发', dimension: 'execution' },
        ],
      },
      employeesByProject: {
        p1: [
          {
            id: 'emp-mgr',
            position_id: 'pos-coord',
            name: '林岚',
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
            id: 'case-1',
            title: '审计任务书',
            manager_id: 'emp-mgr',
            employee_ids: ['emp-mgr'],
            brief: { name: 'b.md', markdown: '# b' },
            state: 'discussing',
            turns: [],
          },
        ],
      },
    })

    await user.click(await screen.findByRole('button', { name: /团队/ }))

    const coordSection = document.querySelector('[data-dimension="coordination"]') as HTMLElement
    expect(within(coordSection).getByText('1 个岗位 · 1 人')).toBeVisible()

    const posMenuBtn = screen.getByRole('button', { name: '项目经理 岗位操作' })
    fireEvent.pointerDown(posMenuBtn, { button: 0, ctrlKey: false, pointerType: 'mouse' })
    await user.click(await screen.findByRole('menuitem', { name: '编辑岗位' }))

    const dialog = await screen.findByRole('dialog', { name: '编辑岗位' })
    const saveBtn = within(dialog).getByRole('button', { name: '尚未修改内容' })
    expect(saveBtn).toBeDisabled()

    // 仅修改维度为 控制执行
    const radiogroup = within(dialog).getByRole('radiogroup', { name: '所属维度' })
    await user.click(within(radiogroup).getByRole('radio', { name: '控制执行' }))

    // 显示非阻断提醒（无左色条），保存按钮可用
    expect(
      within(dialog).getByText('该岗位下有 1 项待办；改为控制执行后，已有待办将转入「未归属管理岗」，历史记录保留。'),
    ).toBeVisible()
    expect(within(dialog).getByRole('button', { name: '保存' })).toBeEnabled()

    // 检查打开面板时可用 primary 按钮数量（仅抽屉页脚 1 个）
    expect(within(dialog).getAllByRole('button').filter((b) => b.classList.contains('ui-button--primary'))).toHaveLength(1)

    await user.click(within(dialog).getByRole('button', { name: '保存' }))
    await waitFor(() => expect(screen.queryByRole('dialog', { name: '编辑岗位' })).not.toBeInTheDocument())

    const updateCall = fixture.state.dispatchCalls.find((c) => c.op === 'position.update')
    expect(updateCall?.data).toEqual({
      project_id: 'p1',
      position_id: 'pos-coord',
      name: '项目经理',
      dimension: 'execution',
    })

    // 即时跨分区刷新：管理协调变 0 个岗位 · 0 人，控制执行变 2 个岗位 · 1 人
    const nextCoordSection = document.querySelector('[data-dimension="coordination"]') as HTMLElement
    const nextExecSection = document.querySelector('[data-dimension="execution"]') as HTMLElement
    expect(within(nextCoordSection).getByText('0 个岗位 · 0 人')).toBeVisible()
    expect(within(nextExecSection).getByText('2 个岗位 · 1 人')).toBeVisible()
    expect(errorSpy).not.toHaveBeenCalled()
  })

  it('EmployeePanel 岗位下拉带维度标注，0 岗位快捷新建带维度选择并提交 dimension', async () => {
    const user = userEvent.setup()
    const fixture = setupTeamApp({
      projects: [{ id: 'p1', name: '演示项目', directory: '/Users/test/demo' }],
      channelsByProject: { p1: [{ id: 'codex', name: 'Codex', provider: 'codex', enabled: true }] },
      positionsByProject: { p1: [] },
      employeesByProject: { p1: [] },
      tasksByProject: { p1: [] },
      casesByProject: { p1: [] },
    })

    await user.click(await screen.findByText('员工', { selector: '.cw-shell__nav-label' }))
    await user.click(await screen.findByRole('button', { name: '新建员工' }))

    const dialog = await screen.findByRole('dialog', { name: '新建员工' })
    const quickDimGroup = within(dialog).getByRole('radiogroup', { name: '新岗位所属维度' })
    expect(within(quickDimGroup).getByRole('radio', { name: '控制执行' })).toHaveAttribute('aria-checked', 'true')
    await user.click(within(quickDimGroup).getByRole('radio', { name: '管理协调' }))
    await user.type(within(dialog).getByLabelText('新岗位名称'), '项目统筹')
    await user.click(within(dialog).getByRole('button', { name: '创建' }))

    await waitFor(() => {
      const createCall = fixture.state.dispatchCalls.find((c) => c.op === 'position.create')
      expect(createCall?.data).toEqual({
        project_id: 'p1',
        name: '项目统筹',
        dimension: 'coordination',
      })
    })

    // 岗位下拉内带维度标注
    await user.click(within(dialog).getByRole('button', { name: '岗位' }))
    const option = await screen.findByRole('option', { name: /项目统筹/ })
    expect(option).toHaveTextContent('管理协调')
    expect(errorSpy).not.toHaveBeenCalled()
  })
})

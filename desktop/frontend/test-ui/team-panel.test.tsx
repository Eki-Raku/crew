import '@testing-library/jest-dom/vitest'
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, describe, expect, it } from 'vitest'
import { UiProvider } from '@/ui'
import { ShellApp } from '@/shell/ShellApp'
import { createFixtureBridge } from '@/shell/dev/fixtureBridge'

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

describe('团队（岗位）新建、编辑、归档与移岗（§18.5.3 / §18.7 / §18.9）', () => {
  it('新建岗位后立即渲染分组并显示 0 人，支持改名与重名校验', async () => {
    const user = userEvent.setup()
    const fixture = setupTeamApp({
      projects: [{ id: 'p1', name: '演示项目', directory: '/Users/test/demo' }],
      channelsByProject: { p1: [{ id: 'codex', name: 'Codex', provider: 'codex', enabled: true }] },
      positionsByProject: { p1: [] },
      employeesByProject: { p1: [] },
      tasksByProject: { p1: [] },
      casesByProject: { p1: [] },
    })

    await user.click(await screen.findByRole('button', { name: /团队/ }))
    expect(await screen.findByText('这个项目还没有岗位')).toBeInTheDocument()

    await user.click(screen.getAllByRole('button', { name: '新建岗位' })[0])
    const dialog = await screen.findByRole('dialog', { name: '新建岗位' })

    // 空名校验
    await user.click(within(dialog).getByRole('button', { name: '创建岗位' }))
    expect(await within(dialog).findByText('请输入岗位名称')).toBeInTheDocument()

    await user.type(within(dialog).getByLabelText(/岗位名称/), '安全审计')
    await user.click(within(dialog).getByRole('button', { name: '创建岗位' }))
    await waitFor(() => expect(screen.queryByRole('dialog', { name: '新建岗位' })).not.toBeInTheDocument())

    expect(fixture.state.dispatchCalls.some((c) => c.op === 'position.create')).toBe(true)
    expect(await screen.findByText('安全审计 · 0 人')).toBeInTheDocument()
    expect(screen.getByText('该岗位暂无员工')).toBeInTheDocument()

    // 改名
    const posMenuBtn = screen.getByRole('button', { name: '安全审计 岗位操作' })
    fireEvent.pointerDown(posMenuBtn, { button: 0, ctrlKey: false, pointerType: 'mouse' })
    await user.click(await screen.findByRole('menuitem', { name: '编辑岗位' }))

    const editDialog = await screen.findByRole('dialog', { name: '编辑岗位' })
    const posInput = within(editDialog).getByLabelText(/岗位名称/)
    await user.clear(posInput)
    await user.type(posInput, '安全与合规')
    await user.click(within(editDialog).getByRole('button', { name: '保存' }))
    await waitFor(() => expect(screen.queryByRole('dialog', { name: '编辑岗位' })).not.toBeInTheDocument())

    expect(await screen.findByText('安全与合规 · 0 人')).toBeInTheDocument()
  })

  it('0 岗位项目直接新建员工时可在面板内快捷新建岗位并保留员工名', async () => {
    const user = userEvent.setup()
    setupTeamApp({
      projects: [{ id: 'p1', name: '演示项目', directory: '/Users/test/demo' }],
      channelsByProject: { p1: [{ id: 'codex', name: 'Codex', provider: 'codex', enabled: true }] },
      positionsByProject: { p1: [] },
      employeesByProject: { p1: [] },
      tasksByProject: { p1: [] },
      casesByProject: { p1: [] },
    })

    await user.click(await screen.findByRole('button', { name: /员工/ }))
    await user.click(await screen.findByRole('button', { name: '新建员工' }))

    const dialog = await screen.findByRole('dialog', { name: '新建员工' })
    await user.type(within(dialog).getByLabelText(/员工名字/), '全栈工程师')
    await user.type(within(dialog).getByLabelText('新岗位名称'), '全栈研发')
    await user.click(within(dialog).getByRole('button', { name: '创建' }))

    await waitFor(() => {
      expect(within(dialog).getByRole('button', { name: '岗位' })).toHaveTextContent('全栈研发')
    })
    expect(within(dialog).getByLabelText(/员工名字/)).toHaveValue('全栈工程师')

    await user.click(within(dialog).getByRole('button', { name: '创建员工' }))
    await waitFor(() => expect(screen.queryByRole('dialog', { name: '新建员工' })).not.toBeInTheDocument())
    const matches = await screen.findAllByText('全栈工程师')
    expect(matches.length).toBeGreaterThanOrEqual(2)
  })

  it('支持员工移岗与归档岗位保护（有成员时阻止归档，移空后归档成功）', async () => {
    const user = userEvent.setup()
    const fixture = setupTeamApp({
      projects: [{ id: 'p1', name: '演示项目', directory: '/Users/test/demo' }],
      channelsByProject: { p1: [{ id: 'codex', name: 'Codex', provider: 'codex', enabled: true }] },
      positionsByProject: {
        p1: [
          { id: 'pos-a', name: '前端组', dimension: 'execution' },
          { id: 'pos-b', name: '后端组', dimension: 'execution' },
        ],
      },
      employeesByProject: {
        p1: [
          {
            id: 'emp-1',
            position_id: 'pos-a',
            name: '林岚',
            channel_id: 'codex',
            model: 'gpt-5.4',
            effort: 'high',
            instructions: '写前端',
            enabled: true,
          },
        ],
      },
      tasksByProject: { p1: [] },
      casesByProject: { p1: [] },
    })

    await user.click(await screen.findByRole('button', { name: /团队/ }))
    expect(await screen.findByText('前端组 · 1 人')).toBeInTheDocument()
    expect(screen.getByText('后端组 · 0 人')).toBeInTheDocument()

    // 尝试归档仍有成员的岗位 -> 提示影响人数且禁用归档按钮
    const posMenuBtn = screen.getByRole('button', { name: '前端组 岗位操作' })
    fireEvent.pointerDown(posMenuBtn, { button: 0, ctrlKey: false, pointerType: 'mouse' })
    await user.click(await screen.findByRole('menuitem', { name: '归档岗位' }))

    const warnDialog = await screen.findByRole('dialog', { name: '归档岗位「前端组」' })
    expect(within(warnDialog).getByText(/该岗位下仍有 1 位启用中的员工，请先移岗或停用/)).toBeInTheDocument()
    expect(within(warnDialog).getByRole('button', { name: '归档岗位' })).toBeDisabled()
    await user.click(within(warnDialog).getByRole('button', { name: '取消' }))

    // 通过成员行菜单移至后端组
    const memberMenuBtn = screen.getByRole('button', { name: '林岚 成员操作' })
    fireEvent.pointerDown(memberMenuBtn, { button: 0, ctrlKey: false, pointerType: 'mouse' })
    await user.click(await screen.findByRole('menuitem', { name: '移至其他岗位' }))

    const moveDialog = await screen.findByRole('dialog', { name: '移至其他岗位' })
    await user.click(within(moveDialog).getByRole('button', { name: '目标岗位' }))
    await user.click(await screen.findByRole('option', { name: /后端组/ }))
    await user.click(within(moveDialog).getByRole('button', { name: '确认移岗' }))

    await waitFor(() => expect(screen.queryByRole('dialog', { name: '移至其他岗位' })).not.toBeInTheDocument())
    expect(await screen.findByText('前端组 · 0 人')).toBeInTheDocument()
    expect(screen.getByText('后端组 · 1 人')).toBeInTheDocument()

    const moveCall = fixture.state.dispatchCalls.find((c) => c.op === 'employee.save')
    expect(moveCall?.data).toEqual({
      project_id: 'p1',
      employee_id: 'emp-1',
      position_id: 'pos-b',
      name: '林岚',
      channel_id: 'codex',
      model: 'gpt-5.4',
      effort: 'high',
      instructions: '写前端',
      enabled: true,
    })

    // 移空后归档前端组成功
    const posMenuBtn2 = screen.getByRole('button', { name: '前端组 岗位操作' })
    fireEvent.pointerDown(posMenuBtn2, { button: 0, ctrlKey: false, pointerType: 'mouse' })
    await user.click(await screen.findByRole('menuitem', { name: '归档岗位' }))

    const archiveDialog = await screen.findByRole('dialog', { name: '归档岗位「前端组」' })
    const confirmBtn = within(archiveDialog).getByRole('button', { name: '归档岗位' })
    expect(confirmBtn).toBeEnabled()
    await user.click(confirmBtn)

    await waitFor(() => expect(screen.queryByText('前端组 · 0 人')).not.toBeInTheDocument())
    expect(screen.getAllByRole('status').at(-1)).toHaveTextContent('已归档岗位「前端组」')
  })

  it('团队页列出已停用员工（排在启用员工后、带已停用标签）、支持行菜单启用与 Inspector 查看编辑', async () => {
    const user = userEvent.setup()
    const fixture = setupTeamApp({
      projects: [{ id: 'p1', name: '演示项目', directory: '/Users/test/demo' }],
      channelsByProject: { p1: [{ id: 'codex', name: 'Codex', provider: 'codex', enabled: true }] },
      positionsByProject: { p1: [{ id: 'pos-a', name: '前端组', dimension: 'execution' }] },
      employeesByProject: {
        p1: [
          {
            id: 'emp-disabled',
            position_id: 'pos-a',
            name: '陈默',
            channel_id: 'codex',
            model: 'gpt-5.4',
            effort: 'high',
            instructions: '已停用成员',
            enabled: false,
          },
          {
            id: 'emp-enabled',
            position_id: 'pos-a',
            name: '林岚',
            channel_id: 'codex',
            model: 'gpt-5.4',
            effort: 'high',
            instructions: '在岗成员',
            enabled: true,
          },
        ],
      },
      tasksByProject: { p1: [] },
      casesByProject: { p1: [] },
    })

    await user.click(await screen.findByRole('button', { name: /团队/ }))
    expect(await screen.findByText('前端组 · 1 人 · 1 已停用')).toBeInTheDocument()

    // 启用员工排在停用员工之前
    const memberRows = Array.from(document.querySelectorAll('.cw-shell__member-row'))
    expect(memberRows).toHaveLength(2)
    expect(memberRows[0]).toHaveTextContent('林岚')
    expect(memberRows[0]).not.toHaveAttribute('data-disabled')
    expect(memberRows[1]).toHaveTextContent('陈默')
    expect(memberRows[1]).toHaveAttribute('data-disabled', 'true')
    expect(within(memberRows[1] as HTMLElement).getByText('已停用')).toBeInTheDocument()

    // 点击停用员工，Inspector 显示「已停用」徽标并保留编辑入口
    await user.click(within(memberRows[1] as HTMLElement).getByRole('button', { name: /陈默.*已停用/ }))
    const inspector = within(document.querySelector('.cw-shell__inspector-empty') as HTMLElement)
    expect(inspector.getByText('陈默')).toBeVisible()
    expect(inspector.getByText('已停用')).toBeVisible()
    expect(inspector.getByRole('button', { name: '编辑' })).toBeEnabled()

    // 行菜单「启用」可恢复员工
    const memberMenuBtn = screen.getByRole('button', { name: '陈默 成员操作' })
    fireEvent.pointerDown(memberMenuBtn, { button: 0, ctrlKey: false, pointerType: 'mouse' })
    await user.click(await screen.findByRole('menuitem', { name: '启用' }))

    expect(await screen.findByText('前端组 · 2 人')).toBeInTheDocument()
    const enableCall = fixture.state.dispatchCalls.find((c) => c.op === 'employee.save')
    expect(enableCall?.data).toMatchObject({ employee_id: 'emp-disabled', enabled: true })
  })

  it('归档岗位：有启用员工时拦截，仅剩停用员工时允许归档并提示隐藏', async () => {
    const user = userEvent.setup()
    setupTeamApp({
      projects: [{ id: 'p1', name: '演示项目', directory: '/Users/test/demo' }],
      channelsByProject: { p1: [{ id: 'codex', name: 'Codex', provider: 'codex', enabled: true }] },
      positionsByProject: {
        p1: [
          { id: 'pos-mixed', name: '混合组', dimension: 'execution' },
          { id: 'pos-disabled-only', name: '待撤组', dimension: 'execution' },
        ],
      },
      employeesByProject: {
        p1: [
          {
            id: 'emp-1',
            position_id: 'pos-mixed',
            name: '林岚',
            channel_id: 'codex',
            model: 'gpt-5.4',
            effort: 'high',
            instructions: '在岗',
            enabled: true,
          },
          {
            id: 'emp-2',
            position_id: 'pos-mixed',
            name: '陈默',
            channel_id: 'codex',
            model: 'gpt-5.4',
            effort: 'high',
            instructions: '停用',
            enabled: false,
          },
          {
            id: 'emp-3',
            position_id: 'pos-disabled-only',
            name: '周舟',
            channel_id: 'codex',
            model: 'gpt-5.4',
            effort: 'high',
            instructions: '停用',
            enabled: false,
          },
        ],
      },
      tasksByProject: { p1: [] },
      casesByProject: { p1: [] },
    })

    await user.click(await screen.findByRole('button', { name: /团队/ }))
    expect(await screen.findByText('混合组 · 1 人 · 1 已停用')).toBeInTheDocument()
    expect(screen.getByText('待撤组 · 0 人 · 1 已停用')).toBeInTheDocument()

    // 混合组只统计启用员工（1 位），阻止归档
    const mixedMenuBtn = screen.getByRole('button', { name: '混合组 岗位操作' })
    fireEvent.pointerDown(mixedMenuBtn, { button: 0, ctrlKey: false, pointerType: 'mouse' })
    await user.click(await screen.findByRole('menuitem', { name: '归档岗位' }))

    const blockedDialog = await screen.findByRole('dialog', { name: '归档岗位「混合组」' })
    expect(within(blockedDialog).getByText(/该岗位下仍有 1 位启用中的员工，请先移岗或停用/)).toBeInTheDocument()
    expect(within(blockedDialog).getByRole('button', { name: '归档岗位' })).toBeDisabled()
    await user.click(within(blockedDialog).getByRole('button', { name: '取消' }))

    // 仅剩停用员工的待撤组允许归档，并注明隐藏停用员工
    const disabledOnlyMenuBtn = screen.getByRole('button', { name: '待撤组 岗位操作' })
    fireEvent.pointerDown(disabledOnlyMenuBtn, { button: 0, ctrlKey: false, pointerType: 'mouse' })
    await user.click(await screen.findByRole('menuitem', { name: '归档岗位' }))

    const allowedDialog = await screen.findByRole('dialog', { name: '归档岗位「待撤组」' })
    expect(within(allowedDialog).getByText(/岗位内 1 位已停用员工会随岗位一并隐藏/)).toBeInTheDocument()
    const confirmBtn = within(allowedDialog).getByRole('button', { name: '归档岗位' })
    expect(confirmBtn).toBeEnabled()
    await user.click(confirmBtn)

    await waitFor(() => expect(screen.queryByText('待撤组 · 0 人 · 1 已停用')).not.toBeInTheDocument())
    expect(screen.getAllByRole('status').at(-1)).toHaveTextContent('已归档岗位「待撤组」')
  })

  it('规范合规：新增 CSS 不含左侧装饰色条 border-left', () => {
    const uiCss = readFileSync(resolve(process.cwd(), 'src/ui/ui.css'), 'utf8')
    const shellCss = readFileSync(resolve(process.cwd(), 'src/shell/shell.css'), 'utf8')
    const uiTail = uiCss.split('0.7.3 增量样式与表单抽屉组件')[1] ?? ''
    const shellTail = shellCss.split('0.7.3 新建与编辑面板样式')[1] ?? ''

    // 仅允许 SidePanel 左边界使用 1px solid var(--cw-border)
    const uiBorderLefts = uiTail.match(/border-left:[^;]+;/g) ?? []
    expect(uiBorderLefts).toEqual(['border-left: 1px solid var(--cw-border);'])
    expect(shellTail.match(/border-left:[^;]+;/g) ?? []).toEqual([])
  })
})

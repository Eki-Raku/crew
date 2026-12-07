import '@testing-library/jest-dom/vitest'
import { cleanup, render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, describe, expect, it } from 'vitest'
import { UiProvider } from '@/ui'
import { ShellApp } from '@/shell/ShellApp'
import { createDemoBridge } from '@/shell/dev/demoBridge'
import { PRESET_AGILE_POSITIONS, createFixtureBridge, createPresetAgileTeam } from '@/shell/dev/fixtureBridge'

afterEach(() => {
  cleanup()
  delete window.go
  window.history.replaceState({}, '', '/')
})

describe('项目空间 L1/L2 与新建任务面板（UX-WHITEPAPER §7.2）', () => {
  it('从 L1 项目矩阵点击卡片进入 L2 工作区，展示四分区与单人/团队任务；TaskCreatePanel 切换模式保留标题与说明', async () => {
    const user = userEvent.setup()
    const { bridge, state } = createDemoBridge()
    window.go = { main: { Desktop: { CallMVP: (raw) => bridge.CallMVP!(raw) } } }
    render(
      <UiProvider>
        <ShellApp />
      </UiProvider>,
    )

    await user.click(await screen.findByText('项目空间', { selector: '.cw-shell__nav-label' }))
    // L1 项目矩阵进入演示项目
    await user.click(await screen.findByLabelText(/进入项目 演示项目/))

    // L2 三分区均渲染（统计含可点击「活跃任务」联动筛选、全部任务、文档与资产）
    expect(await screen.findByRole('heading', { name: '演示项目', level: 1 })).toBeVisible()
    expect(screen.getAllByText('活跃任务').length).toBeGreaterThan(0)
    expect(screen.getAllByText('全部任务').length).toBeGreaterThan(0)
    expect(screen.getAllByText('文档与资产').length).toBeGreaterThan(0)
    expect(screen.getAllByText('敏捷软件开发团队')[0]).toBeVisible()
    expect(screen.getAllByText('陈实 · 架构师')[0]).toBeVisible()

    // 打开新建任务面板
    const main = document.querySelector('.cw-shell__main') as HTMLElement
    await user.click(within(main).getByRole('button', { name: '新建任务' }))
    const dialog = await screen.findByRole('dialog', { name: '新建任务' })

    // 团队模式：填写标题与任务说明
    await user.type(within(dialog).getByLabelText('任务标题'), '鉴权中间件重构')
    await user.type(within(dialog).getByLabelText('任务书 / 任务说明'), '补齐 JWT 校验与单元测试')

    // 切换至绑定单个员工，标题与说明不丢失，且可选执行组员工（陈实）直接对话
    await user.click(within(dialog).getByRole('radio', { name: '绑定单个员工' }))
    expect(within(dialog).getByLabelText('任务标题')).toHaveValue('鉴权中间件重构')
    expect(within(dialog).getByLabelText('任务书 / 任务说明')).toHaveValue('补齐 JWT 校验与单元测试')

    await user.click(within(dialog).getByRole('combobox', { name: '选择员工' }))
    await user.click(await screen.findByRole('option', { name: /陈实/ }))
    await user.click(within(dialog).getByRole('button', { name: '创建并开始对话' }))

    await waitFor(() => expect(screen.queryByRole('dialog', { name: '新建任务' })).not.toBeInTheDocument())
    const createCall = state.dispatchCalls.find((c) => c.op === 'case.create')
    expect(createCall?.data).toMatchObject({
      title: '鉴权中间件重构',
      employee_id: 'architect-emp',
    })
  })

  it('团队管理组 0 启用成员时阻断提交并提示去团队页补齐', async () => {
    const user = userEvent.setup()
    const emptyTeam = createPresetAgileTeam()
    const { bridge } = createFixtureBridge({
      projects: [{ id: 'p1', name: '项目甲', directory: '/tmp/p1' }],
      positions: PRESET_AGILE_POSITIONS.map((p) => ({ ...p })),
      employees: [
        {
          id: 'e-arch',
          name: '陈实',
          position_id: 'pos-arch',
          channel_id: 'codex',
          model: 'gpt-5.4',
          effort: '',
          instructions: '',
          enabled: true,
        },
      ],
      teams: [
        {
          ...emptyTeam,
          members: [{ employee_id: 'e-arch', group: 'execution' }],
        },
      ],
    })
    window.go = { main: { Desktop: { CallMVP: (raw) => bridge.CallMVP!(raw) } } }
    render(
      <UiProvider>
        <ShellApp />
      </UiProvider>,
    )

    await user.click(await screen.findByText('项目空间', { selector: '.cw-shell__nav-label' }))
    await user.click(await screen.findByLabelText(/进入项目 项目甲/))
    const main = document.querySelector('.cw-shell__main') as HTMLElement
    await user.click(await within(main).findByRole('button', { name: '新建任务' }))
    const dialog = await screen.findByRole('dialog', { name: '新建任务' })
    expect(within(dialog).getByText('该团队管理组暂无启用成员，无法指定负责人')).toBeVisible()
    expect(within(dialog).getByRole('button', { name: '创建并开始对话' })).toBeDisabled()
  })
})

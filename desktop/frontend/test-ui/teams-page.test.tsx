import '@testing-library/jest-dom/vitest'
import { cleanup, render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, describe, expect, it } from 'vitest'
import { UiProvider } from '@/ui'
import { ShellApp } from '@/shell/ShellApp'
import { PRESET_AGILE_POSITIONS, createFixtureBridge, createPresetAgileTeam } from '@/shell/dev/fixtureBridge'

afterEach(() => {
  cleanup()
  delete window.go
  window.history.replaceState({}, '', '/')
})

describe('全局团队页与 TeamPanel（§19.5 #5）', () => {
  it('支持多团队切换、空缺槽位一键创建员工并加入、选已有员工加入以及 TeamPanel 闭环', async () => {
    const user = userEvent.setup()
    const agile = createPresetAgileTeam()
    const { bridge } = createFixtureBridge({
      positions: PRESET_AGILE_POSITIONS.map((p) => ({ ...p })),
      employees: [
        {
          id: 'e-arch-free',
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
        agile,
        {
          id: 'team-2',
          name: '平台基础设施团队',
          description: '底座维护',
          roles: [{ position_id: 'pos-ops', group: 'execution' }],
          members: [],
        },
      ],
    })
    window.go = { main: { Desktop: { CallMVP: (raw) => bridge.CallMVP!(raw) } } }
    render(
      <UiProvider>
        <ShellApp />
      </UiProvider>,
    )

    await user.click(await screen.findByText('团队', { selector: '.cw-shell__nav-label' }))
    expect(await screen.findByText('全部团队')).toBeVisible()

    // 存在未入队同岗员工「陈实」时显示「选已有员工」
    expect(screen.getByRole('button', { name: '选已有员工' })).toBeVisible()

    // 空缺槽位一键「创建员工并加入」预填岗位、默认员工名字等于岗位名，且勾选当前团队
    await user.click(screen.getByRole('button', { name: /用「产品负责人」岗位创建员工并加入「敏捷软件开发团队」/ }))
    const empDialog = await screen.findByRole('dialog', { name: '新建员工' })
    expect(within(empDialog).getByRole('combobox', { name: '岗位' })).toHaveValue('产品负责人')
    const empNameInput = within(empDialog).getByLabelText('员工名字')
    expect(empNameInput).toHaveValue('产品负责人')
    expect(within(empDialog).getByText('所属分组：管理组（由岗位决定）')).toBeVisible()
    await user.clear(empNameInput)
    await user.type(empNameInput, '王总')
    await user.click(within(empDialog).getByRole('button', { name: '创建员工' }))
    await waitFor(() => expect(screen.queryByRole('dialog', { name: '新建员工' })).not.toBeInTheDocument())

    const mgmtSection = screen.getByRole('region', { name: '管理组' })
    expect(await within(mgmtSection).findByText('王总')).toBeVisible()

    // 切换团队
    await user.click(screen.getByText('平台基础设施团队'))
    expect(screen.getByRole('heading', { name: '平台基础设施团队' })).toBeVisible()

    // 新建团队
    await user.click(screen.getByRole('button', { name: '新建团队' }))
    const teamDialog = await screen.findByRole('dialog', { name: '新建团队' })
    await user.type(within(teamDialog).getByLabelText('团队名称'), '财务合规团队')
    await user.click(within(teamDialog).getByRole('button', { name: '创建团队' }))
    await waitFor(() => expect(screen.queryByRole('dialog', { name: '新建团队' })).not.toBeInTheDocument())
    expect(await screen.findByRole('heading', { name: '财务合规团队' })).toBeVisible()
  })
})

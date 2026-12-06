import '@testing-library/jest-dom/vitest'
import { cleanup, render, screen, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { UiProvider } from '@/ui'
import { ShellApp } from '@/shell/ShellApp'
import { SettingsPage } from '@/shell/SettingsPage'
import { EmployeePanel } from '@/shell/panels/EmployeePanel'
import {
  PRESET_AGILE_POSITIONS,
  createFirstRunFixture,
  createFixtureBridge,
} from '@/shell/dev/fixtureBridge'

function setDesktopBridge(bridge: unknown) {
  ;(window as unknown as { go?: { main?: { Desktop?: unknown } } }).go = bridge
    ? { main: { Desktop: bridge } }
    : undefined
}

afterEach(() => {
  cleanup()
  setDesktopBridge(undefined)
})

describe('订阅渠道连接与上手引导闭环（0.8.0）', () => {
  it('零渠道 → 去绑定渠道聚焦订阅渠道 → 连接 Codex → 引导第①步完成且员工面板可选 Codex；停用后同步回退', async () => {
    const user = userEvent.setup()
    const { bridge, state } = createFirstRunFixture()
    setDesktopBridge(bridge)

    render(
      <UiProvider>
        <ShellApp />
      </UiProvider>,
    )

    const banner = await screen.findByTestId('onboarding-banner')
    expect(within(banner).getByText('完成 0 / 3')).toBeVisible()
    expect(within(banner).getByText('需先启用至少 1 个本机订阅渠道')).toBeVisible()

    // 点击「去绑定渠道」跳到设置页并聚焦「订阅渠道」分区
    await user.click(within(banner).getByRole('button', { name: '去绑定渠道' }))
    expect(await screen.findByRole('heading', { name: '设置' })).toBeVisible()

    const channelsSection = document.getElementById('settings-channels') as HTMLElement
    expect(channelsSection).toBeInTheDocument()
    expect(channelsSection).toHaveFocus()
    expect(within(channelsSection).queryByText(/Claude/i)).toBeNull()

    const codexRow = screen.getByTestId('channel-catalog-row-codex')
    const agyRow = screen.getByTestId('channel-catalog-row-antigravity')
    expect(within(codexRow).getByText('Codex')).toBeVisible()
    expect(within(codexRow).getByText('未连接')).toBeVisible()
    expect(within(agyRow).getByText('Antigravity')).toBeVisible()
    expect(within(agyRow).getByText('未连接')).toBeVisible()

    const connectBtn = within(codexRow).getByRole('button', { name: '连接' })
    expect(connectBtn).toHaveClass('ui-button--secondary')
    await user.click(connectBtn)

    // 校验 channel.add 请求与状态刷新
    expect(
      state.dispatchCalls.some(
        (c) => c.op === 'channel.add' && c.data.app_id === 'codex',
      ),
    ).toBe(true)
    expect(await within(codexRow).findByText('已启用')).toBeVisible()
    const codexSwitch = within(codexRow).getByRole('switch', { name: 'Codex 启用' })
    expect(codexSwitch).toHaveAttribute('aria-checked', 'true')

    // 切回首页，引导第①步变为完成
    await user.click(screen.getByText('首页', { selector: '.cw-shell__nav-label' }))
    const updatedBanner = await screen.findByTestId('onboarding-banner')
    expect(within(updatedBanner).getByText('完成 1 / 3')).toBeVisible()
    expect(within(updatedBanner).getByText('已启用 1 个渠道')).toBeVisible()

    // 打开新建员工抽屉，订阅渠道可选 Codex
    await user.click(within(updatedBanner).getByRole('button', { name: '新建员工' }))
    const dialog = await screen.findByRole('dialog', { name: '新建员工' })
    const channelSelect = within(dialog).getByRole('button', { name: '订阅渠道' })
    expect(channelSelect).toHaveTextContent('Codex')
    await user.click(within(dialog).getByRole('button', { name: '取消' }))

    // 返回设置页停用 Codex，状态与 onboarding 同步回退
    await user.click(screen.getByRole('button', { name: '更多功能' }))
    await user.click(await screen.findByRole('menuitem', { name: '设置' }))
    const codexRowAgain = await screen.findByTestId('channel-catalog-row-codex')
    await user.click(within(codexRowAgain).getByRole('switch', { name: 'Codex 启用' }))

    expect(
      state.dispatchCalls.some(
        (c) => c.op === 'channel.enable' && c.data.channel_id === 'codex' && c.data.enabled === false,
      ),
    ).toBe(true)
    expect(await within(codexRowAgain).findByText('已停用')).toBeVisible()

    await user.click(screen.getByText('首页', { selector: '.cw-shell__nav-label' }))
    const revertedBanner = await screen.findByTestId('onboarding-banner')
    expect(within(revertedBanner).getByText('完成 0 / 3')).toBeVisible()
    expect(within(revertedBanner).getByText('需先启用至少 1 个本机订阅渠道')).toBeVisible()
  })

  it('cli_found=false 时逐字显示命令未找到灰字提示，连接按钮仍可点且失败时行内报错', async () => {
    const user = userEvent.setup()
    const { bridge } = createFirstRunFixture({
      cliFoundByApp: { codex: false, antigravity: false },
    })
    setDesktopBridge(bridge)

    render(
      <UiProvider>
        <ShellApp />
      </UiProvider>,
    )

    await user.click(await screen.findByRole('button', { name: '更多功能' }))
    await user.click(await screen.findByRole('menuitem', { name: '设置' }))

    const codexRow = await screen.findByTestId('channel-catalog-row-codex')
    const agyRow = screen.getByTestId('channel-catalog-row-antigravity')

    expect(
      within(codexRow).getByText('本机未找到 codex 命令，请先安装并登录 Codex CLI'),
    ).toBeVisible()
    expect(
      within(agyRow).getByText('本机未找到 agy 命令，请先安装并登录 Antigravity'),
    ).toBeVisible()

    const connectBtn = within(codexRow).getByRole('button', { name: '连接' })
    expect(connectBtn).toBeEnabled()
    await user.click(connectBtn)

    const alert = await within(codexRow).findByRole('alert')
    expect(alert).toHaveTextContent('本机未找到 codex 命令，请先安装并登录 Codex CLI')
  })

  it('channel_catalog 缺失时（旧宿主/夹具）状态显示「未知」，不猜测 cli_found 提示', async () => {
    const user = userEvent.setup()
    const { bridge } = createFixtureBridge({
      omitChannelCatalog: true,
    })
    setDesktopBridge(bridge)

    render(
      <UiProvider>
        <ShellApp />
      </UiProvider>,
    )

    await user.click(await screen.findByRole('button', { name: '更多功能' }))
    await user.click(await screen.findByRole('menuitem', { name: '设置' }))

    const codexRow = await screen.findByTestId('channel-catalog-row-codex')
    const agyRow = screen.getByTestId('channel-catalog-row-antigravity')
    expect(within(codexRow).getByText('未知')).toBeVisible()
    expect(within(agyRow).getByText('未知')).toBeVisible()
    expect(screen.queryByText(/本机未找到/)).toBeNull()
  })

  it('SettingsPage 将「订阅渠道」置于「本机工具额度采集」之上且不包含 Claude', () => {
    render(
      <UiProvider>
        <SettingsPage
          channels={[]}
          channelCatalog={[
            { app_id: 'codex', name: 'Codex', connected: false, enabled: null, cli_found: true },
            { app_id: 'antigravity', name: 'Antigravity', connected: true, enabled: true, cli_found: true },
          ]}
          quotaByChannel={{}}
          onUpdateQuotaSettings={async () => {
            throw new Error('unused')
          }}
          onRefreshQuota={async () => null}
          machineQuotaTools={[
            {
              channel_id: 'codex',
              detected: true,
              detection: 'cli',
              settings: { web_read_enabled: true, disabled_reason: null },
              readings: [],
              channel_sample_state: [],
            },
          ]}
        />
      </UiProvider>,
    )

    const headings = Array.from(document.querySelectorAll('.ui-settings-group__title')).map(
      (el) => el.textContent,
    )
    expect(headings).toEqual(['订阅渠道', '本机工具额度采集'])
    const section = document.getElementById('settings-channels') as HTMLElement
    expect(within(section).queryByText(/Claude/i)).toBeNull()
  })

  it('EmployeePanel 在没有可用渠道时显示提示与「去绑定渠道」次要入口', async () => {
    const user = userEvent.setup()
    const onOpenChange = vi.fn()
    const onGoChannels = vi.fn()

    render(
      <UiProvider>
        <EmployeePanel
          open
          onOpenChange={onOpenChange}
          mode="create"
          positions={PRESET_AGILE_POSITIONS}
          teams={[]}
          channels={[]}
          onGoChannels={onGoChannels}
          onRefreshWorkspace={async () => {}}
          onAfterWrite={async () => {}}
        />
      </UiProvider>,
    )

    expect(screen.getByText('暂无可用订阅渠道，请先前往设置连接并启用')).toBeVisible()
    const goBtn = screen.getByRole('button', { name: '去绑定渠道' })
    expect(goBtn).toHaveClass('ui-button--secondary')
    await user.click(goBtn)
    expect(onOpenChange).toHaveBeenCalledWith(false)
    expect(onGoChannels).toHaveBeenCalledTimes(1)
  })
})

import { describe, expect, it, vi } from 'vitest'
import { render, screen, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { UiProvider } from '../src/ui'
import { createMVPClient } from '../src/features/bridge'
import { createFixtureBridge } from '../src/shell/dev/fixtureBridge'
import { SettingsPage } from '../src/shell/SettingsPage'
import { UsagePage } from '../src/shell/UsagePage'
import { FootBar } from '../src/shell/FootBar'
import type { MachineQuotaTool } from '../src/features/types'

const sampleTools: MachineQuotaTool[] = [
  {
    channel_id: 'codex',
    detected: true,
    detection: 'cli',
    settings: { web_read_enabled: true, disabled_reason: null },
    readings: [
      {
        channel_id: 'codex',
        source: 'web',
        window: 'five_hour',
        label: 'five_hour',
        remaining_fraction: 0.68,
        sampled_at: '2026-12-06T10:00:00Z',
        reset_time: '2026-12-06T14:00:00Z',
      },
    ],
    channel_sample_state: [
      {
        source: 'web',
        latest_attempt_at: '2026-12-06T10:00:00Z',
        last_success_at: '2026-12-06T10:00:00Z',
        last_error_code: null,
        last_error_at: null,
      },
    ],
  },
  {
    channel_id: 'claude',
    detected: true,
    detection: 'credential_file',
    settings: { web_read_enabled: true, disabled_reason: null },
    readings: [],
    channel_sample_state: [
      {
        source: 'web',
        latest_attempt_at: '2026-12-06T10:00:00Z',
        last_success_at: null,
        last_error_code: 'keychain_denied',
        last_error_at: '2026-12-06T10:00:00Z',
      },
    ],
  },
  {
    channel_id: 'antigravity',
    detected: false,
    detection: 'none',
    settings: { web_read_enabled: true, disabled_reason: null },
    readings: [],
    channel_sample_state: [],
  },
]

describe('Machine-level quota bridge & UI', () => {
  it('bridge supports quota.machine.read and machine-level refresh/settings/history omitting project_id', async () => {
    const { bridge } = createFixtureBridge({
      machineQuotaTools: structuredClone(sampleTools),
      quotaHistoryByChannel: {
        claude: [
          {
            channel_id: 'claude',
            source: 'web',
            window: 'five_hour',
            label: 'Five hours',
            remaining_fraction: 0.75,
            sampled_at: '2026-12-06T09:00:00Z',
            reset_time: null,
          },
        ],
      },
    })
    const client = createMVPClient(() => bridge)

    const machine = await client.readMachineQuota()
    expect(machine?.tools).toHaveLength(3)
    expect(machine?.tools[0].channel_id).toBe('codex')

    const updated = await client.updateQuotaSettings(undefined, 'codex', false)
    expect(updated.settings.web_read_enabled).toBe(false)

    const refreshed = await client.refreshQuota(undefined, 'codex')
    expect(refreshed?.channel_id).toBe('codex')

    const hist = await client.readQuotaHistory(undefined, 'claude', {
      from: '2026-12-06T00:00:00Z',
      to: '2026-12-06T12:00:00Z',
    })
    expect(hist?.readings).toHaveLength(1)
  })

  it('SettingsPage renders detected machine tools, undetected note, Claude keychain note, and isolates machine vs project switches', async () => {
    const user = userEvent.setup()
    const onUpdateMachine = vi.fn(async (channelId: string, webReadEnabled: boolean) => ({
      channel_id: channelId,
      settings: { web_read_enabled: webReadEnabled, disabled_reason: null },
      readings: [],
      channel_sample_state: [],
    }))
    const onRefreshMachine = vi.fn(async () => null)
    const onUpdateProject = vi.fn(async (channelId: string, webReadEnabled: boolean) => ({
      channel_id: channelId,
      settings: { web_read_enabled: webReadEnabled, disabled_reason: null },
      readings: [],
      channel_sample_state: [],
    }))
    const onRefreshProject = vi.fn(async () => null)

    render(
      <UiProvider>
        <SettingsPage
          projectId="p1"
          channels={[{ id: 'codex', name: 'Codex 订阅', provider: 'codex' }]}
          quotaByChannel={{}}
          onUpdateQuotaSettings={onUpdateProject}
          onRefreshQuota={onRefreshProject}
          machineQuotaTools={sampleTools}
          onUpdateMachineQuotaSettings={onUpdateMachine}
          onRefreshMachineQuota={onRefreshMachine}
        />
      </UiProvider>,
    )

    expect(screen.getByText('本机工具额度采集')).toBeVisible()
    expect(screen.getByText('项目渠道额度采集')).toBeVisible()
    expect(screen.getByText('未检测到：Antigravity')).toBeVisible()
    expect(
      screen.getByText('首次读取时 macOS 会弹出钥匙串授权，需要点「允许」，Crew 只在读取时使用、不保存。'),
    ).toBeVisible()
    expect(screen.getByText('最近错误：钥匙串访问被拒绝，可在系统弹窗中重新允许')).toBeVisible()

    // Toggle machine Codex switch -> calls onUpdateMachine, NOT onUpdateProject
    const codexSwitches = screen.getAllByRole('switch', { name: 'Codex 网页读取' })
    expect(codexSwitches).toHaveLength(2)
    await user.click(codexSwitches[0])
    expect(onUpdateMachine).toHaveBeenCalledWith('codex', false)
    expect(onUpdateProject).not.toHaveBeenCalled()

    // Refresh machine Codex -> calls onRefreshMachine and disables button for 30s cooldown
    const refreshButtons = screen.getAllByRole('button', { name: '立即刷新' })
    await user.click(refreshButtons[0])
    expect(onRefreshMachine).toHaveBeenCalledWith('codex')
    expect(refreshButtons[0]).toBeDisabled()
    expect(refreshButtons[2]).not.toBeDisabled()
  })

  it('UsagePage includes claude in machine-level quota curve selector and FootBar reads detected machine tools', async () => {
    const user = userEvent.setup()
    const onSelect = vi.fn()

    const { container } = render(
      <UiProvider>
        <UsagePage
          history={null}
          channels={[{ id: 'codex', name: 'Codex 订阅', provider: 'codex' }]}
          machineQuotaTools={sampleTools}
          quotaHistoryByChannel={{
            codex: { channel_id: 'codex', readings: [] },
            claude: {
              channel_id: 'claude',
              readings: [
                {
                  channel_id: 'claude',
                  source: 'web',
                  window: 'five_hour',
                  label: 'Five hours',
                  remaining_fraction: 0.75,
                  sampled_at: '2026-12-06T10:00:00Z',
                  reset_time: null,
                },
              ],
            },
          }}
          onSelectQuotaChannel={onSelect}
        />
        <FootBar
          machineQuotaTools={sampleTools}
          readings={[{ id: 'quota', short: '', title: '额度', details: [], tone: 'neutral' }]}
        />
      </UiProvider>,
    )

    const selectorGroup = screen.getByRole('group', { name: '额度历史渠道选择' })
    const claudeBtn = within(selectorGroup).getByRole('button', { name: 'Claude' })
    expect(claudeBtn).toBeVisible()
    await user.click(claudeBtn)
    expect(onSelect).toHaveBeenCalledWith('claude')

    // FootBar shows detected tools only (codex 68%, claude 未采样), not undetected antigravity
    const footBar = container.querySelector('.cw-shell__foot') as HTMLElement
    expect(within(footBar).getByText('Codex 68%')).toBeVisible()
    expect(within(footBar).getByText('Claude 未采样')).toBeVisible()
    expect(within(footBar).queryByText(/Antigravity/)).toBeNull()
  })
})

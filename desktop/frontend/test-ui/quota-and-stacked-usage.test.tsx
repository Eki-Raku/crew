import { afterEach, describe, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import fixture from './fixtures/token-usage-history.json'
import quotaStatusFixture from '../../../contracts/testdata/mvp-monitor/quota-status.response.json'
import snapshot from '../src/frame/snapshot.json'
import { UiProvider } from '../src/ui'
import { UsageOverview } from '../src/ui/usage/UsageOverview'
import { createMVPClient } from '../src/features/bridge'
import { buildQuotaHistorySeries } from '../src/features/quota'
import type { QuotaReading, QuotaStatusResult, TokenUsageHistory } from '../src/features/types'
import { HomePage } from '../src/shell/HomePage'
import { UsagePage } from '../src/shell/UsagePage'
import { SettingsPage } from '../src/shell/SettingsPage'

afterEach(() => {
  cleanup()
  vi.useRealTimers()
})

describe('A. Stacked token chart & legend', () => {
  const channels = [
    { id: 'antigravity', name: 'Antigravity 订阅', provider: 'antigravity' },
    { id: 'codex', name: 'Codex 订阅', provider: 'codex' },
  ]

  it('renders stacked segments in fixed order (codex then antigravity) with exact tooltip arithmetic and legend, and updates on chip deselect', async () => {
    const user = userEvent.setup()
    const { container } = render(
      <UiProvider>
        <UsageOverview history={fixture as TokenUsageHistory} channels={channels} variant="page" />
      </UiProvider>,
    )

    // Legend follows fixed order: Codex first, Antigravity second
    const legendItems = Array.from(container.querySelectorAll('.ui-chart-legend__item'), (el) => el.textContent)
    expect(legendItems).toEqual(['Codex', 'Antigravity'])

    // 12-03: codex = 5000+3000+1000+2000 = 11000 (11K), antigravity = 3000+2000+1500 = 6500 (6,500), total = 17500 (17.5K)
    // 12-04: estimated only -> excluded (no rects)
    // 12-05: codex = (10000+6000+3000+5000)+(12000+7000+4000+6000) = 24000+29000 = 53000 (53K)
    //        antigravity = (5000+6000+3000)+(6000+3500+2500) = 14000+12000 = 26000 (26K)
    //        total = 79000 (79K)
    const rectTitles = Array.from(container.querySelectorAll('.ui-usage-overview__chart rect title'), (el) => el.textContent)
    expect(rectTitles).toEqual([
      '12-03 · Codex: 11K · Antigravity: 6,500 · 总计: 17.5K',
      '12-03 · Codex: 11K · Antigravity: 6,500 · 总计: 17.5K',
      '12-05 · Codex: 53K · Antigravity: 26K · 总计: 79K',
      '12-05 · Codex: 53K · Antigravity: 26K · 总计: 79K',
    ])

    // Deselect Antigravity chip -> legend & segments update to Codex only
    await user.click(screen.getByRole('button', { name: 'Antigravity 订阅' }))
    const updatedLegend = Array.from(container.querySelectorAll('.ui-chart-legend__item'), (el) => el.textContent)
    expect(updatedLegend).toEqual(['Codex'])
    const updatedTitles = Array.from(container.querySelectorAll('.ui-usage-overview__chart rect title'), (el) => el.textContent)
    expect(updatedTitles).toEqual([
      '12-03 · Codex: 11K · 总计: 11K',
      '12-05 · Codex: 53K · 总计: 53K',
    ])

    // Switch to 当天 hourly view: 18:00 (10:00Z -> 24K + 14K = 38K), 19:00 (11:00Z -> 0 + 12K = 12K -> codex only = excluded), 20:00 (12:00Z -> 29K)
    await user.click(screen.getByRole('radio', { name: '当天' }))
    const hourlyTitles = Array.from(container.querySelectorAll('.ui-usage-overview__chart rect title'), (el) => el.textContent)
    expect(hourlyTitles).toEqual([
      '18:00 · Codex: 24K · 总计: 24K',
      '20:00 · Codex: 29K · 总计: 29K',
    ])
  })
})

describe('C. Quota bridge, Home panel, and History curve breaks', () => {
  it('bridge quota ops return null on unknown_op / invalid_request', async () => {
    const client = createMVPClient(() => ({
      async CallMVP() {
        return JSON.stringify({ ok: false, error: { code: 'invalid_request', message: '未知操作' } })
      },
    }))

    expect(await client.readQuotaStatus('p1', 'p1:codex')).toBeNull()
    expect(await client.refreshQuota('p1', 'p1:codex')).toBeNull()
    expect(await client.readQuotaHistory('p1', 'p1:codex', { from: '2026-12-01T00:00:00Z', to: '2026-12-06T00:00:00Z' })).toBeNull()
  })

  it('Home quota panel selects lowest window, shows stale label (>30 min), source badge, and 未采样', () => {
    const project = snapshot.projects[0]
    const now = new Date('2026-12-05T16:00:00Z')
    const quotaByChannel: Record<string, QuotaStatusResult | null> = {
      codex: {
        channel_id: `${project.id}:codex`,
        settings: { web_read_enabled: true, disabled_reason: null },
        readings: [
          {
            channel_id: `${project.id}:codex`,
            source: 'cli',
            window: 'seven_day',
            label: 'seven_day',
            remaining_fraction: 0.85,
            sampled_at: '2026-12-05T15:15:00Z',
            reset_time: '2026-12-10T00:00:00Z',
          },
          {
            channel_id: `${project.id}:codex`,
            source: 'cli',
            window: 'five_hour',
            label: 'five_hour',
            remaining_fraction: 0.25,
            sampled_at: '2026-12-05T15:15:00Z', // 45 mins ago -> stale
            reset_time: null,
          },
        ],
        channel_sample_state: [],
      },
      antigravity: {
        channel_id: `${project.id}:antigravity`,
        settings: { web_read_enabled: true, disabled_reason: null },
        readings: [],
        channel_sample_state: [],
      },
    }

    const { container } = render(
      <UiProvider>
        <HomePage project={project} tokenHistory={null} quotaByChannel={quotaByChannel} selection={null} now={now} />
      </UiProvider>,
    )

    const rows = Array.from(container.querySelectorAll('.cw-shell__quota-row'))
    expect(rows.length).toBe(2)
    expect(rows[0].querySelector('.ui-progress-bar__label')?.textContent).toBe('Codex')
    expect(rows[0].querySelector('.ui-progress-bar__value')?.textContent).toBe('25%')
    expect(rows[0].textContent).toContain('5 小时 · 重置 未知 · cli · 采样于 45 分钟前')

    expect(rows[1].querySelector('.ui-progress-bar__label')?.textContent).toBe('Antigravity')
    expect(rows[1].querySelector('.ui-progress-bar__empty-label')?.textContent).toBe('未采样')
    expect(rows[1].textContent).toContain('采样时间 未知')
  })

  it('buildQuotaHistorySeries breaks lines on reset_time change, >=20 point jump, and >2h gap', () => {
    const readings: QuotaReading[] = [
      // Segment 1: 10:00 (90%) -> 11:00 (70%)
      { channel_id: 'c1', source: 'web', window: 'five_hour', label: 'five_hour', remaining_fraction: 0.9, sampled_at: '2026-12-05T10:00:00Z', reset_time: '2026-12-05T13:00:00Z' },
      { channel_id: 'c1', source: 'web', window: 'five_hour', label: 'five_hour', remaining_fraction: 0.7, sampled_at: '2026-12-05T11:00:00Z', reset_time: '2026-12-05T13:00:00Z' },
      // Reset_time changed -> Segment 2: 12:00 (50%) -> 12:30 (75%, +25pt jump -> breaks!)
      { channel_id: 'c1', source: 'web', window: 'five_hour', label: 'five_hour', remaining_fraction: 0.5, sampled_at: '2026-12-05T12:00:00Z', reset_time: '2026-12-05T17:00:00Z' },
      { channel_id: 'c1', source: 'web', window: 'five_hour', label: 'five_hour', remaining_fraction: 0.75, sampled_at: '2026-12-05T12:30:00Z', reset_time: '2026-12-05T17:00:00Z' },
      // Gap > 2h (12:30 -> 15:00 = 2.5h) -> Segment 4: 15:00 (60%)
      { channel_id: 'c1', source: 'web', window: 'five_hour', label: 'five_hour', remaining_fraction: 0.6, sampled_at: '2026-12-05T15:00:00Z', reset_time: '2026-12-05T17:00:00Z' },
    ]

    const series = buildQuotaHistorySeries(readings)
    expect(series.length).toBe(1)
    expect(series[0].windowLabel).toBe('5 小时')
    expect(series[0].segments.map((seg) => seg.map((p) => p.y))).toEqual([
      [90, 70],
      [50],
      [75],
      [60],
    ])
  })

  it('UsagePage shows 额度历史暂不可用 when readQuotaHistory returned null', () => {
    render(
      <UiProvider>
        <UsagePage
          history={null}
          channels={[{ id: 'codex', name: 'Codex 订阅', provider: 'codex' }]}
          quotaHistoryByChannel={{ codex: null }}
        />
      </UiProvider>,
    )

    expect(screen.getByText('额度历史暂不可用')).toBeVisible()
  })
})

describe('D. Settings page quota controls', () => {
  it('toggle calls updateQuotaSettings with exact params, tos_blocked shows 重新开启, and refresh disables for 30s', async () => {
    vi.useFakeTimers()
    const tosStatus = quotaStatusFixture.response.data as QuotaStatusResult
    const onUpdateQuotaSettings = vi.fn(async (channelId: string, webReadEnabled: boolean): Promise<QuotaStatusResult> => ({
      ...tosStatus,
      channel_id: channelId,
      settings: { web_read_enabled: webReadEnabled, disabled_reason: null },
    }))
    const onRefreshQuota = vi.fn(async (channelId: string): Promise<QuotaStatusResult> => ({
      ...tosStatus,
      channel_id: channelId,
    }))

    render(
      <UiProvider>
        <SettingsPage
          projectId="p1"
          channels={[{ id: 'codex', name: 'Codex 订阅', provider: 'codex' }]}
          quotaByChannel={{ 'p1:codex': tosStatus }}
          onUpdateQuotaSettings={onUpdateQuotaSettings}
          onRefreshQuota={onRefreshQuota}
        />
      </UiProvider>,
    )

    expect(screen.getByText('每 15 分钟自动采集 · 手动刷新间隔不少于 30 秒')).toBeVisible()
    expect(screen.getByText('最近错误：厂商拒绝·已自动关闭')).toBeVisible()
    const reopenBtn = screen.getByRole('button', { name: '重新开启' })
    expect(reopenBtn).toBeVisible()

    // Click 重新开启 -> calls updateQuotaSettings('p1:codex', true)
    fireEvent.click(reopenBtn)
    expect(onUpdateQuotaSettings).toHaveBeenCalledWith('p1:codex', true)

    // Toggle switch -> calls updateQuotaSettings('p1:codex', false)
    const toggle = screen.getByRole('switch', { name: 'Codex 网页读取' })
    fireEvent.click(toggle)
    expect(onUpdateQuotaSettings).toHaveBeenCalledWith('p1:codex', false)

    // Click 立即刷新 -> calls onRefreshQuota and disables for 30s
    const refreshBtn = screen.getByRole('button', { name: '立即刷新' })
    fireEvent.click(refreshBtn)
    expect(onRefreshQuota).toHaveBeenCalledWith('p1:codex')
    expect(refreshBtn).toBeDisabled()

    await vi.advanceTimersByTimeAsync(29_999)
    expect(refreshBtn).toBeDisabled()

    await vi.advanceTimersByTimeAsync(1)
    expect(refreshBtn).not.toBeDisabled()
  })
})

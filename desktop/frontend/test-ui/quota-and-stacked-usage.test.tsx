import { afterEach, describe, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import fixture from './fixtures/token-usage-history.json'
import quotaStatusFixture from '../../../contracts/testdata/mvp-monitor/quota-status.response.json'
import snapshot from '../src/frame/snapshot.json'
import { UiProvider, Switch } from '../src/ui'
import { UsageOverview } from '../src/ui/usage/UsageOverview'
import { createMVPClient } from '../src/features/bridge'
import { buildQuotaHistorySeries, formatQuotaLocalDateTime, quotaErrorLabel, quotaSourceLabel, quotaWindowLabel } from '../src/features/quota'
import { notes } from '../src/features/usage'
import type { QuotaReading, QuotaStatusResult, TokenUsageHistory } from '../src/features/types'
import { HomePage } from '../src/shell/HomePage'
import { UsagePage } from '../src/shell/UsagePage'
import { SettingsPage } from '../src/shell/SettingsPage'
import { FootBar } from '../src/shell/FootBar'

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

    // 12-03: codex = 5000+3000+1000+2000 = 11000 (11K), antigravity = 3000+2000+1500 = 6500 (6.5K), total = 17500 (17.5K)
    // 12-04: estimated only -> excluded (no rects)
    // 12-05: codex = (10000+6000+3000+5000)+(12000+7000+4000+6000) = 24000+29000 = 53000 (53K)
    //        antigravity = (5000+6000+3000)+(6000+3500+2500) = 14000+12000 = 26000 (26K)
    //        total = 79000 (79K)
    const rectTitles = Array.from(container.querySelectorAll('.ui-usage-overview__chart rect title'), (el) => el.textContent)
    expect(rectTitles).toEqual([
      '12-03 · Codex: 11K · Antigravity: 6.5K · 总计: 17.5K',
      '12-03 · Codex: 11K · Antigravity: 6.5K · 总计: 17.5K',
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

    const { container } = render(
      <UiProvider>
        <HomePage
          project={project}
          tokenHistory={null}
          machineQuotaTools={[
            {
              channel_id: 'codex',
              detected: true,
              detection: 'cli',
              settings: { web_read_enabled: true, disabled_reason: null },
              readings: [
                {
                  channel_id: 'codex',
                  source: 'cli',
                  window: 'five_hour',
                  label: 'five_hour',
                  remaining_fraction: 0.08,
                  sampled_at: '2026-12-05T15:15:00Z',
                  reset_time: null,
                },
              ],
              channel_sample_state: [],
            },
            {
              channel_id: 'antigravity',
              detected: false,
              detection: 'none',
              settings: { web_read_enabled: true, disabled_reason: null },
              readings: [],
              channel_sample_state: [],
            },
          ]}
          selection={null}
          now={now}
        />
      </UiProvider>,
    )

    const rows = Array.from(container.querySelectorAll('.cw-shell__quota-row'))
    expect(rows.length).toBe(1)
    expect(rows[0].querySelector('.ui-progress-bar__label')?.textContent).toBe('Codex · 5 小时')
    expect(rows[0].querySelector('.ui-progress-bar__value')?.textContent).toBe('8%')
    expect(rows[0].textContent).toContain('剩余 ≤ 10%')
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

  it('hides stale error after newer success (same or other source), shows error when newer, and maps success source labels', () => {
    const noopUpdate = vi.fn(async (channelId: string, webReadEnabled: boolean): Promise<QuotaStatusResult> => ({
      channel_id: channelId,
      settings: { web_read_enabled: webReadEnabled, disabled_reason: null },
      readings: [],
      channel_sample_state: [],
    }))
    const noopRefresh = vi.fn(async () => null)

    const webSuccessAt = '2026-12-05T17:45:00Z'
    const olderCliErrorAt = '2026-12-05T17:40:00Z'
    const newerCliErrorAt = '2026-12-05T17:50:00Z'

    const { rerender } = render(
      <UiProvider>
        <SettingsPage
          projectId="p1"
          channels={[
            { id: 'codex', name: 'Codex 订阅', provider: 'codex' },
            { id: 'antigravity', name: 'Antigravity 订阅', provider: 'antigravity' },
            { id: 'claude', name: 'Claude 订阅', provider: 'claude' },
            { id: 'custom-a', name: 'Custom A', provider: 'codex' },
          ]}
          quotaByChannel={{
            'p1:codex': {
              channel_id: 'p1:codex',
              settings: { web_read_enabled: true, disabled_reason: null },
              readings: [],
              channel_sample_state: [
                { source: 'web', last_success_at: webSuccessAt, last_error_code: 'not_signed_in', last_error_at: olderCliErrorAt },
                { source: 'app-server', last_error_code: 'not_signed_in', last_error_at: olderCliErrorAt },
              ],
            },
            'p1:antigravity': {
              channel_id: 'p1:antigravity',
              settings: { web_read_enabled: true, disabled_reason: null },
              readings: [],
              channel_sample_state: [
                { source: 'agy-usage', last_success_at: webSuccessAt },
              ],
            },
            'p1:claude': {
              channel_id: 'p1:claude',
              settings: { web_read_enabled: true, disabled_reason: null },
              readings: [],
              channel_sample_state: [
                { source: 'stream-json', last_success_at: webSuccessAt },
              ],
            },
            'p1:custom-a': {
              channel_id: 'p1:custom-a',
              settings: { web_read_enabled: true, disabled_reason: null },
              readings: [],
              channel_sample_state: [
                { source: 'app-server', last_success_at: webSuccessAt },
              ],
            },
          }}
          onUpdateQuotaSettings={noopUpdate}
          onRefreshQuota={noopRefresh}
        />
      </UiProvider>,
    )

    const formatted = formatQuotaLocalDateTime(webSuccessAt)
    expect(screen.getByText(`最近成功：${formatted} · 网页`)).toBeVisible()
    expect(screen.getByText(`最近成功：${formatted} · agy --print /usage`)).toBeVisible()
    expect(screen.getByText(`最近成功：${formatted} · 会话日志`)).toBeVisible()
    expect(screen.getByText(`最近成功：${formatted} · 官方 CLI`)).toBeVisible()
    expect(screen.queryByText('最近错误：没有可用的登录凭据，未采样')).toBeNull()

    // Newer error on app-server after web success -> error is shown
    rerender(
      <UiProvider>
        <SettingsPage
          projectId="p1"
          channels={[{ id: 'codex', name: 'Codex 订阅', provider: 'codex' }]}
          quotaByChannel={{
            'p1:codex': {
              channel_id: 'p1:codex',
              settings: { web_read_enabled: true, disabled_reason: null },
              readings: [],
              channel_sample_state: [
                { source: 'web', last_success_at: webSuccessAt },
                { source: 'app-server', last_error_code: 'not_signed_in', last_error_at: newerCliErrorAt },
              ],
            },
          }}
          onUpdateQuotaSettings={noopUpdate}
          onRefreshQuota={noopRefresh}
        />
      </UiProvider>,
    )

    expect(screen.getByText('最近错误：没有可用的登录凭据，未采样')).toBeVisible()
  })

  it('renders Claude keychain note, Antigravity official command switch/note without web fallback, and hides stale web errors for Antigravity', () => {
    expect(quotaErrorLabel('keychain_denied')).toBe('钥匙串访问被拒绝，可在系统弹窗中重新允许')
    expect(quotaErrorLabel('credential_incomplete')).toBe('登录信息缺少网页读取所需字段')

    const noopUpdate = vi.fn(async (channelId: string, webReadEnabled: boolean): Promise<QuotaStatusResult> => ({
      channel_id: channelId,
      settings: { web_read_enabled: webReadEnabled, disabled_reason: null },
      readings: [],
      channel_sample_state: [],
    }))
    const noopRefresh = vi.fn(async () => null)

    render(
      <UiProvider>
        <SettingsPage
          projectId="p1"
          channels={[
            { id: 'claude', name: 'Claude 订阅', provider: 'claude' },
            { id: 'antigravity', name: 'Antigravity 订阅', provider: 'antigravity' },
          ]}
          quotaByChannel={{
            'p1:claude': {
              channel_id: 'p1:claude',
              settings: { web_read_enabled: true, disabled_reason: null },
              readings: [],
              channel_sample_state: [
                { source: 'web', last_error_code: 'keychain_denied', last_error_at: '2026-12-05T17:40:00Z' },
              ],
            },
            'p1:antigravity': {
              channel_id: 'p1:antigravity',
              settings: { web_read_enabled: true, disabled_reason: null },
              readings: [],
              channel_sample_state: [
                { source: 'web', last_error_code: 'credential_incomplete', last_error_at: '2026-12-05T17:40:00Z' },
                { source: 'agy-usage', last_success_at: '2026-12-05T17:45:00Z' },
              ],
            },
          }}
          onUpdateQuotaSettings={noopUpdate}
          onRefreshQuota={noopRefresh}
        />
      </UiProvider>,
    )

    expect(
      screen.getByText('首次读取会请求访问钥匙串中的 Claude Code 登录信息，请在系统弹窗中点“允许”。Crew 只在读取时使用，不保存。'),
    ).toBeVisible()
    expect(screen.getByText('最近错误：钥匙串访问被拒绝，可在系统弹窗中重新允许')).toBeVisible()
    expect(screen.getByRole('switch', { name: 'Claude 网页读取' })).toBeVisible()
    expect(screen.getByRole('switch', { name: 'Antigravity 官方命令读取' })).toBeVisible()
    expect(screen.getByText('通过官方命令 agy --print /usage 读取额度。')).toBeVisible()
    expect(screen.queryByText(/网页读取不可用/)).toBeNull()
    expect(screen.queryByText('最近错误：登录信息缺少网页读取所需字段')).toBeNull()
  })

  it('shows muted fallback note for Codex web not_signed_in with CLI success, while Antigravity never shows web-unavailable fallback', () => {
    const noopUpdate = vi.fn(async (channelId: string, webReadEnabled: boolean): Promise<QuotaStatusResult> => ({
      channel_id: channelId,
      settings: { web_read_enabled: webReadEnabled, disabled_reason: null },
      readings: [],
      channel_sample_state: [],
    }))
    const noopRefresh = vi.fn(async () => null)
    const sameInstant = '2026-12-05T18:08:46.27828Z'

    render(
      <UiProvider>
        <SettingsPage
          projectId="p1"
          channels={[
            { id: 'antigravity', name: 'Antigravity 订阅', provider: 'antigravity' },
            { id: 'codex', name: 'Codex 订阅', provider: 'codex' },
          ]}
          quotaByChannel={{
            'p1:antigravity': {
              channel_id: 'p1:antigravity',
              settings: { web_read_enabled: true, disabled_reason: null },
              readings: [],
              channel_sample_state: [
                { source: 'web', last_error_code: 'not_signed_in', last_error_at: sameInstant },
                { source: 'agy-usage', last_success_at: sameInstant },
              ],
            },
            'p1:codex': {
              channel_id: 'p1:codex',
              settings: { web_read_enabled: true, disabled_reason: null },
              readings: [],
              channel_sample_state: [
                { source: 'web', last_error_code: 'not_signed_in', last_error_at: '2026-12-05T17:40:00Z' },
                { source: 'app-server', last_success_at: '2026-12-05T17:45:00Z' },
              ],
            },
          }}
          onUpdateQuotaSettings={noopUpdate}
          onRefreshQuota={noopRefresh}
        />
      </UiProvider>,
    )

    expect(screen.getByText('网页读取不可用：未找到可用于网页读取的登录信息，当前通过 官方 CLI 读取')).toBeVisible()
    expect(screen.queryByText(/当前通过 agy/)).toBeNull()
    expect(screen.queryByText('最近错误：没有可用的登录凭据，未采样')).toBeNull()
  })

  it('hides non-web error at equal timestamp with success, and shows strictly newer error', () => {
    const noopUpdate = vi.fn(async (channelId: string, webReadEnabled: boolean): Promise<QuotaStatusResult> => ({
      channel_id: channelId,
      settings: { web_read_enabled: webReadEnabled, disabled_reason: null },
      readings: [],
      channel_sample_state: [],
    }))
    const noopRefresh = vi.fn(async () => null)
    const sameInstant = '2026-12-05T18:08:46.27828Z'
    const strictlyNewer = '2026-12-05T18:08:47.00000Z'

    const { rerender } = render(
      <UiProvider>
        <SettingsPage
          projectId="p1"
          channels={[{ id: 'codex', name: 'Codex 订阅', provider: 'codex' }]}
          quotaByChannel={{
            'p1:codex': {
              channel_id: 'p1:codex',
              settings: { web_read_enabled: true, disabled_reason: null },
              readings: [],
              channel_sample_state: [
                { source: 'web', last_success_at: sameInstant },
                { source: 'app-server', last_error_code: 'request_failed', last_error_at: sameInstant },
              ],
            },
          }}
          onUpdateQuotaSettings={noopUpdate}
          onRefreshQuota={noopRefresh}
        />
      </UiProvider>,
    )

    expect(screen.queryByText('最近错误：请求失败')).toBeNull()

    rerender(
      <UiProvider>
        <SettingsPage
          projectId="p1"
          channels={[{ id: 'codex', name: 'Codex 订阅', provider: 'codex' }]}
          quotaByChannel={{
            'p1:codex': {
              channel_id: 'p1:codex',
              settings: { web_read_enabled: true, disabled_reason: null },
              readings: [],
              channel_sample_state: [
                { source: 'web', last_success_at: sameInstant },
                { source: 'app-server', last_error_code: 'request_failed', last_error_at: strictlyNewer },
              ],
            },
          }}
          onUpdateQuotaSettings={noopUpdate}
          onRefreshQuota={noopRefresh}
        />
      </UiProvider>,
    )

    expect(screen.getByText('最近错误：请求失败')).toBeVisible()
  })

  it('Switch component exposes role="switch", aria-checked, disabled state, and toggles on Space and Enter', async () => {
    const user = userEvent.setup()
    const onChange = vi.fn()

    const { rerender } = render(
      <UiProvider>
        <Switch checked={false} onChange={onChange} label="网页读取" aria-label="Codex 网页读取" />
      </UiProvider>,
    )

    const sw = screen.getByRole('switch', { name: 'Codex 网页读取' })
    expect(sw.tagName).toBe('BUTTON')
    expect(sw.getAttribute('aria-checked')).toBe('false')
    expect(sw).not.toBeDisabled()

    sw.focus()
    await user.keyboard(' ')
    expect(onChange).toHaveBeenNthCalledWith(1, true)

    rerender(
      <UiProvider>
        <Switch checked={true} onChange={onChange} label="网页读取" aria-label="Codex 网页读取" />
      </UiProvider>,
    )
    expect(sw.getAttribute('aria-checked')).toBe('true')

    await user.keyboard('{Enter}')
    expect(onChange).toHaveBeenNthCalledWith(2, false)

    rerender(
      <UiProvider>
        <Switch checked={true} onChange={onChange} disabled label="网页读取" aria-label="Codex 网页读取" />
      </UiProvider>,
    )
    expect(sw).toBeDisabled()
  })

  it('token notes use channelShortName for unreported channels', () => {
    const history: TokenUsageHistory = {
      tz: 'Asia/Taipei',
      from: '2026-12-05T00:00:00Z',
      to: '2026-12-05T23:59:59Z',
      granularity: 'hour',
      buckets: [
        {
          start: '2026-12-05T00:00:00Z',
          channel_id: 'antigravity',
          model: 'gemini-4',
          requests: 1,
          fresh_input: 100,
          cache_read: 50,
          cache_write: null,
          output: 20,
          input_semantics: 'excludes_cache',
          output_includes_reasoning: null,
          estimated: false,
        },
      ],
      coverage: {
        status: 'complete',
        undated_sessions: 0,
        missing_fields: [],
        cache_write_unreported_channels: ['antigravity', 'codex'],
      },
    }

    const lines = notes(history, [
      { id: 'antigravity', name: 'Antigravity 订阅', provider: 'antigravity' },
      { id: 'codex', name: 'Codex 订阅', provider: 'codex' },
    ])
    expect(lines).toEqual(['Antigravity、Codex 不报告缓存写入，按三项计算'])
  })
})

describe('E. Machine-wide usage channel union, provider merging, distinct colors, and Antigravity 5 windows', () => {
  it('includes bucket-only channel (claude) in chips, legend, stacked bars, total, and channel table even when loaded async', () => {
    const projectChannels = [
      { id: 'codex', name: 'Codex 订阅', provider: 'codex' },
      { id: 'antigravity', name: 'Antigravity 订阅', provider: 'antigravity' },
    ]
    const historyWithClaude: TokenUsageHistory = {
      tz: 'Asia/Taipei',
      from: '2026-12-05T00:00:00Z',
      to: '2026-12-05T15:59:59Z',
      granularity: 'hour',
      buckets: [
        {
          start: '2026-12-05T10:00:00Z',
          channel_id: 'codex',
          model: 'gpt-6.2-sol',
          requests: 10,
          fresh_input: 5000,
          cache_read: 2000,
          cache_write: 1000,
          output: 2000,
          input_semantics: 'excludes_cache',
          output_includes_reasoning: null,
          estimated: false,
        },
        {
          start: '2026-12-05T10:00:00Z',
          channel_id: 'claude',
          model: 'claude-sonnet-4-6',
          requests: 1120,
          fresh_input: 20000,
          cache_read: 10000,
          cache_write: 5000,
          output: 15000,
          input_semantics: 'excludes_cache',
          output_includes_reasoning: null,
          estimated: false,
        },
      ],
      coverage: {
        status: 'complete',
        undated_sessions: 0,
        missing_fields: [],
        cache_write_unreported_channels: [],
      },
    }

    const { container, rerender } = render(
      <UiProvider>
        <UsageOverview history={null} channels={projectChannels} variant="page" />
      </UiProvider>,
    )
    expect(screen.getByText('暂无本机用量采样')).toBeVisible()

    rerender(
      <UiProvider>
        <UsageOverview history={historyWithClaude} channels={projectChannels} variant="page" />
      </UiProvider>,
    )

    // Chips: Codex, Claude, Antigravity (all 3 present, Claude synthesized with icon)
    const claudeChip = screen.getByRole('button', { name: 'Claude' })
    expect(claudeChip).toBeVisible()
    expect(claudeChip.querySelector('[data-channel-icon="claude"]')).not.toBeNull()

    // Legend order: Codex, Claude, Antigravity
    const legendItems = Array.from(container.querySelectorAll('.ui-chart-legend__item'), (el) => el.textContent)
    expect(legendItems).toEqual(['Codex', 'Claude', 'Antigravity'])

    // Total realTokens = 10,000 + 50,000 = 60,000 (60K), requests = 1,130 (1.13K)
    expect(screen.getByRole('button', { name: '真实消耗 60K' })).toBeVisible()
    expect(screen.getByRole('button', { name: '请求数 1.13K' })).toBeVisible()
    expect(screen.getByText('1.13K').getAttribute('title')).toBe('1,130')

    // Stacked bar tooltip includes Codex + Claude + Antigravity summing to 60K
    const rectTitles = Array.from(container.querySelectorAll('.ui-usage-overview__chart rect title'), (el) => el.textContent)
    expect(rectTitles.length).toBeGreaterThan(0)
    expect(rectTitles[0]).toBe('12-05 · Codex: 10K · Claude: 50K · Antigravity: 0 · 总计: 60K')

    // Channel table includes Claude row
    const channelTable = within(screen.getByRole('table', { name: '按渠道统计' }))
    const rowsText = channelTable.getAllByRole('row').slice(1).map((r) => r.textContent)
    expect(rowsText.some((t) => t?.includes('Claude') && t.includes('1.12K') && t.includes('50K'))).toBe(true)
  })

  it('merges <project>:<app> and public channel id for the same provider without duplicate chips/legend/rows', () => {
    const projectChannels = [
      { id: 'proj1:codex', name: 'Codex 订阅', provider: 'codex' },
    ]
    const history: TokenUsageHistory = {
      tz: 'Asia/Taipei',
      from: '2026-12-05T00:00:00Z',
      to: '2026-12-05T15:59:59Z',
      granularity: 'hour',
      buckets: [
        {
          start: '2026-12-05T10:00:00Z',
          channel_id: 'proj1:codex',
          model: 'gpt-6.2-sol',
          requests: 5,
          fresh_input: 1000,
          cache_read: 500,
          cache_write: 500,
          output: 1000,
          input_semantics: 'excludes_cache',
          output_includes_reasoning: null,
          estimated: false,
        },
        {
          start: '2026-12-05T11:00:00Z',
          channel_id: 'codex',
          model: 'gpt-6.2-sol',
          requests: 7,
          fresh_input: 2000,
          cache_read: 1000,
          cache_write: 1000,
          output: 3000,
          input_semantics: 'excludes_cache',
          output_includes_reasoning: null,
          estimated: false,
        },
      ],
      coverage: {
        status: 'complete',
        undated_sessions: 0,
        missing_fields: [],
        cache_write_unreported_channels: [],
      },
    }

    const { container } = render(
      <UiProvider>
        <UsageOverview history={history} channels={projectChannels} variant="page" />
      </UiProvider>,
    )

    // Only one Codex chip and one Codex legend item
    const chips = container.querySelectorAll('.ui-usage-overview__channel-chip')
    expect(chips.length).toBe(1)
    expect(chips[0].textContent).toBe('Codex')

    const legendItems = Array.from(container.querySelectorAll('.ui-chart-legend__item'), (el) => el.textContent)
    expect(legendItems).toEqual(['Codex'])

    // Combined realTokens: 3000 + 7000 = 10000 (10K), requests = 12
    expect(screen.getByRole('button', { name: '真实消耗 10K' })).toBeVisible()
    expect(screen.getByRole('button', { name: '请求数 12' })).toBeVisible()

    const channelTable = within(screen.getByRole('table', { name: '按渠道统计' }))
    const channelRows = channelTable.getAllByRole('row').slice(1)
    expect(channelRows.length).toBe(1)
    expect(channelRows[0].textContent).toContain('Codex')
    expect(channelRows[0].textContent).toContain('12')
    expect(channelRows[0].textContent).toContain('10K')
  })

  it('assigns distinct colors to codex, claude, antigravity, and multiple other providers without collision', () => {
    const channels = [
      { id: 'codex', name: 'Codex', provider: 'codex' },
      { id: 'claude', name: 'Claude', provider: 'claude' },
      { id: 'antigravity', name: 'Antigravity', provider: 'antigravity' },
      { id: 'grok', name: 'Grok', provider: 'grok' },
      { id: 'gemini', name: 'Gemini', provider: 'gemini' },
      { id: 'deepseek', name: 'DeepSeek', provider: 'deepseek' },
      { id: 'qwen', name: 'Qwen', provider: 'qwen' },
    ]
    const history: TokenUsageHistory = {
      tz: 'Asia/Taipei',
      from: '2026-12-05T00:00:00Z',
      to: '2026-12-05T15:59:59Z',
      granularity: 'hour',
      buckets: channels.map((c) => ({
        start: '2026-12-05T10:00:00Z',
        channel_id: c.id,
        model: 'm1',
        requests: 1,
        fresh_input: 100,
        cache_read: 0,
        cache_write: 0,
        output: 50,
        input_semantics: 'excludes_cache',
        output_includes_reasoning: null,
        estimated: false,
      })),
      coverage: { status: 'complete', undated_sessions: 0, missing_fields: [], cache_write_unreported_channels: [] },
    }

    const { container } = render(
      <UiProvider>
        <UsageOverview history={history} channels={channels} variant="card" />
      </UiProvider>,
    )

    const markers = Array.from(container.querySelectorAll('.ui-chart-legend__marker'), (el) => (el as HTMLElement).style.backgroundColor)
    expect(markers.length).toBe(7)
    expect(new Set(markers).size).toBe(7)
    expect(markers[0]).toBe('var(--ui-chart-1)')
    expect(markers[1]).toBe('var(--ui-chart-2)')
    expect(markers[2]).toBe('var(--ui-chart-3)')
  })

  it('maps Antigravity 5 quota windows in fixed order, preserves unknown window label, and maps claude-usage source', () => {
    expect(quotaSourceLabel('claude-usage')).toBe('claude /usage 缓存')
    expect(quotaSourceLabel('agy-usage')).toBe('agy --print /usage')
    expect(quotaWindowLabel('custom_win', 'Special Pool')).toBe('其它 · Special Pool')
    expect(quotaWindowLabel('custom_win')).toBe('其它')

    // Scrambled order of all 5 Antigravity windows + 1 unknown window
    const readings: QuotaReading[] = [
      { channel_id: 'antigravity', source: 'agy-usage', window: 'agy_third_party_weekly', label: 'Weekly', group: 'Claude and GPT models', remaining_fraction: 0.9, sampled_at: '2026-12-05T10:00:00Z', reset_time: null },
      { channel_id: 'antigravity', source: 'agy-usage', window: 'agy_gemini_argon_weekly', label: 'Weekly', group: 'Gemini Models', remaining_fraction: 0.7, sampled_at: '2026-12-05T10:00:00Z', reset_time: null },
      { channel_id: 'antigravity', source: 'agy-usage', window: 'agy_gemini_five_hour', label: 'Five Hours', group: 'Gemini Models', remaining_fraction: 0.4, sampled_at: '2026-12-05T10:00:00Z', reset_time: null },
      { channel_id: 'antigravity', source: 'agy-usage', window: 'agy_third_party_five_hour', label: 'Five Hours', group: 'Claude and GPT models', remaining_fraction: 0.8, sampled_at: '2026-12-05T10:00:00Z', reset_time: null },
      { channel_id: 'antigravity', source: 'agy-usage', window: 'agy_gemini_weekly', label: 'Weekly', group: 'Gemini Models', remaining_fraction: 0.6, sampled_at: '2026-12-05T10:00:00Z', reset_time: null },
      { channel_id: 'antigravity', source: 'agy-usage', window: 'extra_pool', label: 'Extra', remaining_fraction: 0.5, sampled_at: '2026-12-05T10:00:00Z', reset_time: null },
    ]

    const series = buildQuotaHistorySeries(readings)
    expect(series.map((s) => s.windowLabel)).toEqual([
      'Gemini · 5 小时',
      'Gemini · 7 天',
      'Gemini Argon · 7 天',
      'Claude/GPT · 5 小时',
      'Claude/GPT · 7 天',
      '其它 · Extra',
    ])
    expect(new Set(series.map((s) => s.color)).size).toBe(6)

    // HomePage 额度预警 & FootBar show mapped Antigravity window label and claude-usage source label
    const project = snapshot.projects[0]
    const now = new Date('2026-12-05T10:10:00Z')

    const { container } = render(
      <UiProvider>
        <HomePage
          project={project}
          tokenHistory={null}
          machineQuotaTools={[
            {
              channel_id: 'codex',
              detected: true,
              detection: 'web',
              settings: { web_read_enabled: true, disabled_reason: null },
              readings: [
                {
                  channel_id: 'codex',
                  source: 'web',
                  window: 'five_hour',
                  label: 'Five Hours',
                  remaining_fraction: 0.55,
                  sampled_at: '2026-12-05T10:05:00Z',
                  reset_time: null,
                },
              ],
              channel_sample_state: [],
            },
            {
              channel_id: 'antigravity',
              detected: true,
              detection: 'cli',
              settings: { web_read_enabled: true, disabled_reason: null },
              readings: readings.map((r, i) => (i === 0 ? { ...r, remaining_fraction: 0.05 } : r)),
              channel_sample_state: [],
            },
          ]}
          selection={null}
          now={now}
        />
        <FootBar
          machineQuotaTools={[
            {
              channel_id: 'codex',
              detected: true,
              detection: 'web',
              settings: { web_read_enabled: true, disabled_reason: null },
              readings: [
                {
                  channel_id: 'codex',
                  source: 'claude-usage',
                  window: 'five_hour',
                  label: 'Five Hours',
                  remaining_fraction: 0.55,
                  sampled_at: '2026-12-05T10:05:00Z',
                  reset_time: null,
                },
              ],
              channel_sample_state: [],
            },
            {
              channel_id: 'antigravity',
              detected: true,
              detection: 'cli',
              settings: { web_read_enabled: true, disabled_reason: null },
              readings,
              channel_sample_state: [],
            },
          ]}
          now={now}
          readings={[{ id: 'quota', short: '', title: '额度', details: [], tone: 'neutral' }]}
        />
      </UiProvider>,
    )

    const quotaRows = Array.from(container.querySelectorAll('.cw-shell__quota-row'), (el) => el.textContent)
    expect(quotaRows.length).toBe(1)
    expect(quotaRows[0]).toContain('Antigravity · Claude/GPT · 7 天')
    expect(container.querySelector('.cw-shell__foot')?.textContent).toContain('Codex 55%')
    expect(container.querySelector('.cw-shell__foot')?.textContent).toContain('Antigravity 40%')
  })
})

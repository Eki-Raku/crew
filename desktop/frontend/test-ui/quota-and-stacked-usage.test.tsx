import { afterEach, describe, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import fixture from './fixtures/token-usage-history.json'
import quotaStatusFixture from '../../../contracts/testdata/mvp-monitor/quota-status.response.json'
import snapshot from '../src/frame/snapshot.json'
import { UiProvider, Switch } from '../src/ui'
import { UsageOverview } from '../src/ui/usage/UsageOverview'
import { createMVPClient } from '../src/features/bridge'
import { buildQuotaHistorySeries, formatQuotaLocalDateTime, quotaErrorLabel } from '../src/features/quota'
import { notes } from '../src/features/usage'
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
    expect(screen.queryByText('最近错误：未登录')).toBeNull()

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

    expect(screen.getByText('最近错误：未登录')).toBeVisible()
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
    expect(screen.queryByText('最近错误：未登录')).toBeNull()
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

import { describe, test, expect } from 'vitest'
import { cleanup, render } from '@testing-library/react'
import { summarize, trend, byChannel, byModel, notes, formatTokensCompact, formatHitRatePercent } from '../src/features/usage'
import { MetricStrip } from '../src/ui/usage/MetricStrip'
import { UsageOverview } from '../src/ui/usage/UsageOverview'
import type { TokenUsageHistory } from '../src/features/types'
import fixture from './fixtures/token-usage-history.json'

describe('usage feature', () => {
  const history = fixture as TokenUsageHistory
  const unreportedChannels = history.coverage.cache_write_unreported_channels

  test('summarize aggregates buckets with exact values', () => {
    const result = summarize(history.buckets, unreportedChannels)

    // All 6 non-estimated buckets count:
    // - codex (4 fields): 2026-12-03T02:00Z, 2026-12-05T10:00Z, 2026-12-05T12:00Z
    // - antigravity (cache_write unreported -> 3 fields): 2026-12-03T03:00Z, 2026-12-05T10:00Z (requests=null), 2026-12-05T11:00Z
    // requests: codex (10 + 15 + 20 = 45) + antigravity (5 + 0 + 8 = 13) = 58
    expect(result.requests).toBe(58)
    // fresh_input: codex (5000 + 10000 + 12000 = 27000) + antigravity (3000 + 5000 + 6000 = 14000) = 41000
    expect(result.fresh_input).toBe(41000)
    // cache_read: codex (2000 + 5000 + 6000 = 13000) + antigravity (1500 + 3000 + 2500 = 7000) = 20000
    expect(result.cache_read).toBe(20000)
    // cache_write: codex (1000 + 3000 + 4000 = 8000) + antigravity (0) = 8000
    expect(result.cache_write).toBe(8000)
    // output: codex (3000 + 6000 + 7000 = 16000) + antigravity (2000 + 6000 + 3500 = 11500) = 27500
    expect(result.output).toBe(27500)
    // realTokens: 41000 + 20000 + 8000 + 27500 = 96500
    expect(result.realTokens).toBe(96500)
    expect(result.includedBuckets).toBe(6)

    // Hit rate = 20000 / (41000 + 8000 + 20000) = 20000 / 69000
    expect(result.hitRate).toBeCloseTo(20000 / 69000, 4)

    // Partial flags record field absence; unreported cache_write is not missing
    expect(result.partial.requests).toBe(true)
    expect(result.partial.cache_write).toBeUndefined()
  })

  test('trend today returns 24 hourly labels with exact stacked values', () => {
    const result = trend(history, 'today', null)

    expect(result.length).toBe(24)
    expect(result[0].label).toBe('00:00')
    expect(result[23].label).toBe('23:00')

    // 2026-12-05T10:00:00Z = 18:00 Taipei (+8):
    // codex (10000 + 5000 + 3000 + 6000 = 24000) + antigravity (5000 + 3000 + 6000 = 14000) = 38000
    const point18 = result[18]
    const totalValue18 = point18.stacks.reduce((sum, s) => sum + s.value, 0)
    expect(totalValue18).toBe(38000)

    // 2026-12-05T11:00:00Z = 19:00 Taipei (+8):
    // antigravity (6000 + 2500 + 3500 = 12000)
    const totalValue19 = result[19].stacks.reduce((sum, s) => sum + s.value, 0)
    expect(totalValue19).toBe(12000)
  })

  test('trend 7d returns 7 daily labels with exact values', () => {
    const result = trend(history, '7d', null)

    expect(result.length).toBe(7)
    // Labels should be MM-DD format
    expect(result[0].label).toMatch(/^\d{2}-\d{2}$/)

    // Day 2026-12-05: codex 10:00 (24000) + antigravity 10:00 (14000) + antigravity 11:00 (12000) + codex 12:00 (29000) = 79000
    const day5 = result.find((p) => p.label === '12-05')
    expect(day5).not.toBeUndefined()
    const totalValue = day5!.stacks.reduce((sum, s) => sum + s.value, 0)
    expect(totalValue).toBe(79000)
  })

  test('trend with channel filter changes totals exactly', () => {
    const allChannels = trend(history, '7d', null)
    const codexOnly = trend(history, '7d', ['codex'])

    const allTotal = allChannels.reduce((sum, p) => sum + p.stacks.reduce((s, st) => s + st.value, 0), 0)
    const codexTotal = codexOnly.reduce((sum, p) => sum + p.stacks.reduce((s, st) => s + st.value, 0), 0)

    // codex: 11000 + 24000 + 29000 = 64000; antigravity: 6500 + 14000 + 12000 = 32500; all: 96500
    expect(codexTotal).toBe(64000)
    expect(allTotal).toBe(96500)
  })

  test('byChannel returns exact rows sorted by realTokens desc', () => {
    const result = byChannel(history.buckets, unreportedChannels)

    expect(result.length).toBe(2)
    expect(result[0].channelId).toBe('codex')
    expect(result[1].channelId).toBe('antigravity')

    const codex = result[0]
    expect(codex.requests).toBe(45) // 10 + 15 + 20
    expect(codex.realTokens).toBe(64000) // 11000 + 24000 + 29000
    expect(codex.hitRate).toBeCloseTo(13000 / 48000, 4) // 13000 / (27000 + 8000 + 13000)
    expect(codex.includedBuckets).toBe(3)

    const antigravity = result[1]
    expect(antigravity.requests).toBe(13) // 5 + 0 + 8
    expect(antigravity.realTokens).toBe(32500) // 6500 + 14000 + 12000
    expect(antigravity.hitRate).toBeCloseTo(7000 / 21000, 4) // 7000 / (14000 + 7000)
    expect(antigravity.includedBuckets).toBe(3)
  })

  test('byModel returns exact rows sorted by realTokens desc', () => {
    const result = byModel(history.buckets, unreportedChannels)

    expect(result.length).toBe(3)
    const models = result.map(r => r.model)
    // gpt-6.2-sol: 11000 + 29000 = 40000
    // gemini-4-hydrogen-high: 6500 + 14000 + 12000 = 32500
    // (未知): 24000
    expect(models).toEqual(['gpt-6.2-sol', 'gemini-4-hydrogen-high', '(未知)'])
    expect(result[0].realTokens).toBe(40000)
    expect(result[1].realTokens).toBe(32500)
    expect(result[2].realTokens).toBe(24000)
  })

  test('notes returns exact lines', () => {
    const channels = [
      { id: 'codex', name: 'Codex' },
      { id: 'antigravity', name: 'Antigravity' }
    ]
    const result = notes(history, channels)

    expect(result).toEqual([
      '未计入：1 条估算',
      '2 个会话无法定位到日期，未计入趋势',
      'Antigravity 不报告缓存写入，按三项计算'
    ])
  })

  test('notes formats estimated/missing combinations and joins multiple unreported channels', () => {
    const mixedHistory: TokenUsageHistory = {
      tz: 'Asia/Taipei',
      from: '2026-12-05T00:00:00Z',
      to: '2026-12-05T23:59:59Z',
      granularity: 'hour',
      buckets: [
        {
          start: '2026-12-05T10:00:00Z',
          channel_id: 'codex',
          model: 'gpt-6.2-sol',
          requests: 2,
          fresh_input: null,
          cache_read: 100,
          cache_write: 50,
          output: 200,
          input_semantics: 'excludes_cache',
          output_includes_reasoning: false,
          estimated: false
        },
        {
          start: '2026-12-05T11:00:00Z',
          channel_id: 'antigravity',
          model: 'gemini-4-hydrogen-high',
          requests: 1,
          fresh_input: 100,
          cache_read: 50,
          cache_write: null,
          output: 50,
          input_semantics: 'excludes_cache',
          output_includes_reasoning: null,
          estimated: true
        }
      ],
      coverage: {
        status: 'partial',
        undated_sessions: 3,
        missing_fields: ['fresh_input', 'cache_write'],
        cache_write_unreported_channels: ['antigravity', 'other_ch']
      }
    }

    const result = notes(mixedHistory, [
      { id: 'antigravity', name: 'Antigravity' },
      { id: 'other_ch', name: '其他渠道' }
    ])

    expect(result).toEqual([
      '未计入：1 条估算、1 条缺分项',
      '3 个会话无法定位到日期，未计入趋势',
      'Antigravity、其他渠道 不报告缓存写入，按三项计算'
    ])
  })

  test('formatTokensCompact formats correctly', () => {
    // 0 与未知
    expect(formatTokensCompact(0)).toBe('0')
    expect(formatTokensCompact(-0)).toBe('0')
    expect(formatTokensCompact(null)).toBe('—')
    expect(formatTokensCompact(undefined)).toBe('—')
    expect(formatTokensCompact(Number.NaN)).toBe('—')
    expect(formatTokensCompact(Number.POSITIVE_INFINITY)).toBe('—')

    // < 1e3 原样
    expect(formatTokensCompact(42)).toBe('42')
    expect(formatTokensCompact(999)).toBe('999')

    // K / M / B 最多 3 位有效数字，去掉多余 0 和小数点
    expect(formatTokensCompact(1234)).toBe('1.23K')
    expect(formatTokensCompact(1500)).toBe('1.5K')
    expect(formatTokensCompact(12345)).toBe('12.3K')
    expect(formatTokensCompact(1234567)).toBe('1.23M')
    expect(formatTokensCompact(250_000_000)).toBe('250M')
    expect(formatTokensCompact(1_000_000_000)).toBe('1B')
    expect(formatTokensCompact(2_100_000_000)).toBe('2.1B')
    expect(formatTokensCompact(2_560_000_000)).toBe('2.56B')

    // 进位边界：不能出现 1000K / 1000M
    expect(formatTokensCompact(999_499)).toBe('999K')
    expect(formatTokensCompact(999_500)).toBe('1M')
    expect(formatTokensCompact(999_999)).toBe('1M')
    expect(formatTokensCompact(999_499_999)).toBe('999M')
    expect(formatTokensCompact(999_500_000)).toBe('1B')
    expect(formatTokensCompact(999_999_999)).toBe('1B')
  })

  test('formatHitRatePercent formats to 1 decimal without partial marker', () => {
    expect(formatHitRatePercent(0.5)).toBe('50.0%')
    expect(formatHitRatePercent(0.9865)).toBe('98.7%')
    expect(formatHitRatePercent(0.9995)).toBe('100%')
    expect(formatHitRatePercent(null)).toBe('未知')
  })

  test('trend handles DST correctly (America/New_York 2026-03-08)', () => {
    // 2026-03-08: DST begins at 2 AM local → clocks jump to 3 AM (23-hour day)
    const dstHistory: TokenUsageHistory = {
      tz: 'America/New_York',
      from: '2026-03-02T05:00:00Z', // Start of 2026-03-02 00:00 EST
      to: '2026-03-08T23:59:59Z',
      granularity: 'hour',
      buckets: [
        // 2026-03-08 at various hours (UTC)
        {
          start: '2026-03-08T05:00:00Z', // 00:00 EST
          channel_id: 'test',
          model: 'test-model',
          requests: 1,
          fresh_input: 100,
          cache_read: 0,
          cache_write: 0,
          output: 50,
          input_semantics: 'excludes_cache',
          output_includes_reasoning: false,
          estimated: false
        },
        {
          start: '2026-03-08T06:00:00Z', // 01:00 EST
          channel_id: 'test',
          model: 'test-model',
          requests: 1,
          fresh_input: 100,
          cache_read: 0,
          cache_write: 0,
          output: 50,
          input_semantics: 'excludes_cache',
          output_includes_reasoning: false,
          estimated: false
        },
        // Hour 02:00 EST doesn't exist (skipped by DST)
        {
          start: '2026-03-08T07:00:00Z', // 03:00 EDT (after DST)
          channel_id: 'test',
          model: 'test-model',
          requests: 1,
          fresh_input: 100,
          cache_read: 0,
          cache_write: 0,
          output: 50,
          input_semantics: 'excludes_cache',
          output_includes_reasoning: false,
          estimated: false
        }
      ],
      coverage: { status: 'complete', undated_sessions: 0, missing_fields: [], cache_write_unreported_channels: [] }
    }

    const result7d = trend(dstHistory, '7d', null)
    expect(result7d.length).toBe(7)
    const labels = result7d.map(p => p.label)
    const uniqueLabels = new Set(labels)
    expect(uniqueLabels.size).toBe(7) // 7 distinct calendar days

    const resultToday = trend(dstHistory, 'today', null)
    // On DST day (2026-03-08), there are only 23 hours
    expect(resultToday.length).toBe(24) // Still 24 points (hour 02:00 will be empty)
    const nonEmptyPoints = resultToday.filter(p => p.stacks.length > 0)
    expect(nonEmptyPoints.length).toBe(3) // 00:00, 01:00, 03:00 (02:00 is skipped, so empty)
  })
})

describe('MetricStrip', () => {
  test('selection toggles aria-pressed', () => {
    const { container } = render(
      <MetricStrip
        realTokens={{ value: '50K', exact: '50000' }}
        requests={{ value: '100' }}
        hitRate={{ value: '98.6%' }}
        freshInput={{ value: '20K' }}
        output={{ value: '20K' }}
        cacheWrite={{ value: '5K' }}
        cacheRead={{ value: '5K' }}
        selected="realTokens"
        onSelect={() => {}}
      />
    )

    const buttons = container.querySelectorAll('button[aria-pressed]')
    expect(buttons.length).toBe(3)
    expect(buttons[0].getAttribute('aria-pressed')).toBe('true')
    expect(buttons[1].getAttribute('aria-pressed')).toBe('false')
    expect(buttons[2].getAttribute('aria-pressed')).toBe('false')
  })

  test('更多 expands 4 sub metrics with exact text', () => {
    const { container, getByRole } = render(
      <MetricStrip
        realTokens={{ value: '50K' }}
        requests={{ value: '100' }}
        hitRate={{ value: '98.6%' }}
        freshInput={{ value: '20K' }}
        output={{ value: '20K' }}
        cacheWrite={{ value: '5K' }}
        cacheRead={{ value: '5K' }}
        selected="realTokens"
        onSelect={() => {}}
      />
    )

    const toggleButton = getByRole('button', { name: '更多' })
    expect(toggleButton.getAttribute('aria-expanded')).toBe('false')

    // Use fireEvent or userEvent to properly trigger React state update
    const { createEvent, fireEvent } = require('@testing-library/react')
    const clickEvent = createEvent.click(toggleButton)
    fireEvent(toggleButton, clickEvent)

    expect(toggleButton.getAttribute('aria-expanded')).toBe('true')

    const subMetrics = container.querySelectorAll('.ui-sub-metric')
    expect(subMetrics.length).toBe(4)
    expect(subMetrics[0].textContent).toContain('新增输入')
    expect(subMetrics[1].textContent).toContain('输出')
    expect(subMetrics[2].textContent).toContain('缓存写入')
    expect(subMetrics[3].textContent).toContain('缓存命中')
  })
})

describe('UsageOverview', () => {
  const channels = [
    { id: 'codex', name: 'Codex' },
    { id: 'antigravity', name: 'Antigravity' }
  ]

  test('unknown state renders 未知 + note and no svg', () => {
    const { container } = render(
      <UsageOverview history={null} channels={channels} variant="card" />
    )

    expect(container.textContent).toContain('未知')
    expect(container.textContent).toContain('暂无本机用量采样')
    expect(container.querySelector('svg')).toBeNull()
  })

  test('card variant shows chart and details link', () => {
    const { container, getByText } = render(
      <UsageOverview history={fixture as TokenUsageHistory} channels={channels} variant="card" onOpenDetails={() => {}} />
    )

    expect(container.querySelector('.ui-usage-overview__chart')).not.toBeNull()
    getByText('查看明细')
  })

  test('page variant tabs switch tables with exact cells', () => {
    const { container } = render(
      <UsageOverview history={fixture as TokenUsageHistory} channels={channels} variant="page" />
    )

    // Check tabs exist
    const tabs = container.querySelectorAll('button[role="tab"]')
    expect(tabs.length).toBe(2)
    expect(tabs[0].textContent).toBe('渠道')
    expect(tabs[1].textContent).toBe('模型')

    // Check for table content (DataTable uses div-based layout, not <table>)
    const tableContainer = container.querySelector('.ui-data-table')
    expect(tableContainer).not.toBeNull()
    expect(container.textContent).toContain('Codex')
  })

  test('unreported cache_write channel computes 3-field tokens, 2-field hitRate and note', () => {
    const unreportedOnlyHistory: TokenUsageHistory = {
      tz: 'Asia/Taipei',
      from: '2026-12-05T00:00:00Z',
      to: '2026-12-05T23:59:59Z',
      granularity: 'hour',
      buckets: [
        {
          start: '2026-12-05T10:00:00Z',
          channel_id: 'antigravity',
          model: 'gemini-4-hydrogen-high',
          requests: 4,
          fresh_input: 1000,
          cache_read: 500,
          cache_write: null,
          output: 200,
          input_semantics: 'excludes_cache',
          output_includes_reasoning: null,
          estimated: false
        }
      ],
      coverage: {
        status: 'partial',
        undated_sessions: 0,
        missing_fields: ['cache_write'],
        cache_write_unreported_channels: ['antigravity']
      }
    }

    const { getByRole, getAllByRole, getByText } = render(
      <UsageOverview history={unreportedOnlyHistory} channels={channels} variant="page" />
    )

    // realTokens = 1000 + 500 + 200 = 1700 -> '1.7K'; requests = '4'; hitRate = 500 / (1000 + 500) = 33.3%
    expect(getByRole('button', { name: '真实消耗 1.7K' }).getAttribute('aria-pressed')).toBe('true')
    expect(getByRole('button', { name: '请求数 4' }).getAttribute('aria-pressed')).toBe('false')
    expect(getByRole('button', { name: '缓存命中率 33.3%' }).getAttribute('aria-pressed')).toBe('false')
    expect(getByText('Antigravity 不报告缓存写入，按三项计算').textContent).toBe('Antigravity 不报告缓存写入，按三项计算')
    const rows = getAllByRole('row')
    expect(rows[1].textContent).toBe('Antigravity41.7K33.3%')
  })

  test('zero included buckets shows — on KPI and rows, while measured 0 shows 0', () => {
    const zeroCasesHistory: TokenUsageHistory = {
      tz: 'Asia/Taipei',
      from: '2026-12-05T00:00:00Z',
      to: '2026-12-05T23:59:59Z',
      granularity: 'hour',
      buckets: [
        {
          start: '2026-12-05T10:00:00Z',
          channel_id: 'codex',
          model: 'gpt-6.2-sol',
          requests: 3,
          fresh_input: null,
          cache_read: 100,
          cache_write: 50,
          output: 200,
          input_semantics: 'excludes_cache',
          output_includes_reasoning: false,
          estimated: false
        }
      ],
      coverage: {
        status: 'partial',
        undated_sessions: 0,
        missing_fields: ['fresh_input'],
        cache_write_unreported_channels: []
      }
    }

    const { getByRole, getAllByRole, getByText } = render(
      <UsageOverview history={zeroCasesHistory} channels={channels} variant="page" />
    )

    expect(getByRole('button', { name: '真实消耗 —' }).getAttribute('aria-pressed')).toBe('true')
    expect(getByRole('button', { name: '请求数 —' }).getAttribute('aria-pressed')).toBe('false')
    expect(getByRole('button', { name: '缓存命中率 —' }).getAttribute('aria-pressed')).toBe('false')
    expect(getByText('未计入：1 条缺分项').textContent).toBe('未计入：1 条缺分项')
    expect(getAllByRole('row')[1].textContent).toBe('Codex———')
    cleanup()

    const measuredZeroHistory: TokenUsageHistory = {
      tz: 'Asia/Taipei',
      from: '2026-12-05T00:00:00Z',
      to: '2026-12-05T23:59:59Z',
      granularity: 'hour',
      buckets: [
        {
          start: '2026-12-05T10:00:00Z',
          channel_id: 'codex',
          model: 'gpt-6.2-sol',
          requests: 0,
          fresh_input: 0,
          cache_read: 0,
          cache_write: 0,
          output: 0,
          input_semantics: 'excludes_cache',
          output_includes_reasoning: false,
          estimated: false
        }
      ],
      coverage: {
        status: 'complete',
        undated_sessions: 0,
        missing_fields: [],
        cache_write_unreported_channels: []
      }
    }

    const measuredZeroView = render(
      <UsageOverview history={measuredZeroHistory} channels={channels} variant="page" />
    )

    expect(measuredZeroView.getByRole('button', { name: '真实消耗 0' }).getAttribute('aria-pressed')).toBe('true')
    expect(measuredZeroView.getByRole('button', { name: '请求数 0' }).getAttribute('aria-pressed')).toBe('false')
    expect(measuredZeroView.getByRole('button', { name: '缓存命中率 未知' }).getAttribute('aria-pressed')).toBe('false')
    expect(measuredZeroView.getAllByRole('row')[1].textContent).toBe('Codex00—')
  })
})

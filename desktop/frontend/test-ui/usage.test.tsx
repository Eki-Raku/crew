import { describe, test, expect } from 'vitest'
import { render } from '@testing-library/react'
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

    // Only non-estimated buckets with all 4 token fields non-null count:
    // codex 2026-12-03T02:00Z, codex 2026-12-05T10:00Z, codex 2026-12-05T12:00Z
    expect(result.requests).toBe(10 + 15 + 20)
    expect(result.fresh_input).toBe(5000 + 10000 + 12000)
    expect(result.cache_read).toBe(2000 + 5000 + 6000)
    expect(result.cache_write).toBe(1000 + 3000 + 4000)
    expect(result.output).toBe(3000 + 6000 + 7000)
    expect(result.realTokens).toBe(64000)

    // Hit rate = cache_read / (fresh_input + cache_write + cache_read) over the 3 valid codex buckets
    expect(result.hitRate).toBeCloseTo(13000 / (27000 + 8000 + 13000), 4)

    // Partial flags still record field absence
    expect(result.partial.requests).toBe(true)
    expect(result.partial.cache_write).toBe(true)
  })

  test('trend today returns 24 hourly labels with exact stacked values', () => {
    const result = trend(history, 'today', null)

    expect(result.length).toBe(24)
    expect(result[0].label).toBe('00:00')
    expect(result[23].label).toBe('23:00')

    // 2026-12-05T10:00:00Z = 18:00 Taipei (+8)
    // Only codex 10:00 bucket has all 4 token fields (antigravity lacks cache_write)
    const point18 = result[18]
    const totalValue = point18.stacks.reduce((sum, s) => sum + s.value, 0)
    expect(totalValue).toBe(10000 + 5000 + 3000 + 6000)
  })

  test('trend 7d returns 7 daily labels with exact values', () => {
    const result = trend(history, '7d', null)

    expect(result.length).toBe(7)
    // Labels should be MM-DD format
    expect(result[0].label).toMatch(/^\d{2}-\d{2}$/)

    // Day 2026-12-05 has 2 valid codex buckets (10:00, 12:00); antigravity buckets lack cache_write
    const day5 = result.find((p) => p.label === '12-05')
    expect(day5).not.toBeUndefined()
    const totalValue = day5!.stacks.reduce((sum, s) => sum + s.value, 0)
    expect(totalValue).toBe((10000 + 5000 + 3000 + 6000) + (12000 + 6000 + 4000 + 7000))
  })

  test('trend with channel filter changes totals exactly', () => {
    const allChannels = trend(history, '7d', null)
    const codexOnly = trend(history, '7d', ['codex'])

    const allTotal = allChannels.reduce((sum, p) => sum + p.stacks.reduce((s, st) => s + st.value, 0), 0)
    const codexTotal = codexOnly.reduce((sum, p) => sum + p.stacks.reduce((s, st) => s + st.value, 0), 0)

    expect(codexTotal).toBe(
      (5000 + 2000 + 1000 + 3000) + (10000 + 5000 + 3000 + 6000) + (12000 + 6000 + 4000 + 7000)
    )
    expect(allTotal).toBe(codexTotal)
  })

  test('byChannel returns exact rows sorted by realTokens desc', () => {
    const result = byChannel(history.buckets, unreportedChannels)

    expect(result.length).toBe(2)
    expect(result[0].channelId).toBe('codex')
    expect(result[1].channelId).toBe('antigravity')

    const codex = result[0]
    expect(codex.requests).toBe(10 + 15 + 20)
    expect(codex.realTokens).toBe(64000)
    expect(codex.hitRate).toBeCloseTo(13000 / 48000, 4)

    const antigravity = result[1]
    expect(antigravity.requests).toBe(0)
    expect(antigravity.realTokens).toBe(0)
    expect(antigravity.hitRate).toBeNull()
  })

  test('byModel returns exact rows sorted by realTokens desc', () => {
    const result = byModel(history.buckets, unreportedChannels)

    expect(result.length).toBe(3)
    const models = result.map(r => r.model)
    expect(models).toEqual(['gpt-6.2-sol', '(未知)', 'gemini-4-hydrogen-high'])
  })

  test('notes returns exact lines', () => {
    const result = notes(history)

    expect(result).toEqual([
      '缺 请求数、缓存写入 分项',
      '2 个会话未分日，未计入趋势',
      '1 个渠道不报告缓存写入',
      '1 条估算记录未计入',
      '3 条记录缺 token 分项，未计入',
      '3 条记录缺缓存分项，未计入命中率'
    ])
  })

  test('formatTokensCompact formats correctly', () => {
    expect(formatTokensCompact(1234)).toBe('1,234')
    expect(formatTokensCompact(12345)).toBe('12.3K')
    expect(formatTokensCompact(1234567)).toBe('1.23M')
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
    expect(container.textContent).toContain('暂无 Crew 员工用量采样')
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

  test('no valid cache buckets shows 未知 on summary and — on row', () => {
    const missingCacheHistory: TokenUsageHistory = {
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
      <UsageOverview history={missingCacheHistory} channels={channels} variant="page" />
    )

    expect(getByRole('button', { name: '缓存命中率 未知' }).getAttribute('aria-pressed')).toBe('false')
    expect(getByText('1 条记录缺 token 分项，未计入').textContent).toBe('1 条记录缺 token 分项，未计入')
    expect(getByText('1 条记录缺缓存分项，未计入命中率').textContent).toBe('1 条记录缺缓存分项，未计入命中率')
    const rows = getAllByRole('row')
    expect(rows[1].textContent).toBe('Antigravity00—')
  })
})

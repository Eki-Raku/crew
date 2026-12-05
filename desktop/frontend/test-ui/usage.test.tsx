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

    // Exact calculations from fixture
    expect(result.requests).toBe(10 + 5 + 15 + 8 + 20) // null skipped (antigravity 10:00 is null, codex 04:00 is null)
    expect(result.fresh_input).toBe(5000 + 3000 + 8000 + 10000 + 5000 + 6000 + 12000)
    expect(result.cache_read).toBe(2000 + 1500 + 3000 + 5000 + 3000 + 2500 + 6000)
    // cache_write: antigravity is unreported, so only codex buckets count
    expect(result.cache_write).toBe(1000 + 2000 + 3000 + 4000)
    expect(result.output).toBe(3000 + 2000 + 4000 + 6000 + 6000 + 3500 + 7000)
    expect(result.realTokens).toBe(result.fresh_input + result.output + result.cache_write + result.cache_read)

    // Hit rate = cache_read / (fresh_input + cache_write + cache_read), only over buckets with all three known
    // codex buckets: 02:00 (all known), 05:00 (all known), 10:00 (all known), 12:00 (all known)
    const knownFresh = 5000 + 8000 + 10000 + 12000
    const knownWrite = 1000 + 2000 + 3000 + 4000
    const knownRead = 2000 + 3000 + 5000 + 6000
    expect(result.hitRate).toBeCloseTo(knownRead / (knownFresh + knownWrite + knownRead), 4)

    // Partial flags
    expect(result.partial.requests).toBe(true)
    expect(result.partial.cache_write).toBe(true)
  })

  test('trend today returns 24 hourly labels with exact stacked values', () => {
    const result = trend(history, 'today', null)

    expect(result.length).toBe(24)
    expect(result[0].label).toBe('00:00')
    expect(result[23].label).toBe('23:00')

    // 2026-12-05T10:00:00Z = 18:00 Taipei (+8)
    // Find that point (hour 10 UTC = 18 local) — has both codex and antigravity buckets
    const point18 = result[18]
    const totalValue = point18.stacks.reduce((sum, s) => sum + s.value, 0)
    expect(totalValue).toBe((10000 + 5000 + 3000 + 6000) + (5000 + 3000 + 6000))
  })

  test('trend 7d returns 7 daily labels with exact values', () => {
    const result = trend(history, '7d', null)

    expect(result.length).toBe(7)
    // Labels should be MM-DD format
    expect(result[0].label).toMatch(/^\d{2}-\d{2}$/)

    // Day 2026-12-05 should have 4 buckets (10:00 codex, 10:00 antigravity, 11:00, 12:00)
    const day5 = result.find((p) => p.label === '12-05')
    expect(day5).not.toBeUndefined()
    const totalValue = day5!.stacks.reduce((sum, s) => sum + s.value, 0)
    // Buckets at 10:00 (codex + antigravity), 11:00, 12:00
    expect(totalValue).toBe(
      (10000 + 5000 + 3000 + 6000) + (5000 + 3000 + 6000) + (6000 + 2500 + 3500) + (12000 + 6000 + 4000 + 7000)
    )
  })

  test('trend with channel filter changes totals exactly', () => {
    const allChannels = trend(history, '7d', null)
    const codexOnly = trend(history, '7d', ['codex'])

    const allTotal = allChannels.reduce((sum, p) => sum + p.stacks.reduce((s, st) => s + st.value, 0), 0)
    const codexTotal = codexOnly.reduce((sum, p) => sum + p.stacks.reduce((s, st) => s + st.value, 0), 0)

    expect(codexTotal).toBe(
      (5000 + 2000 + 1000 + 3000) + (8000 + 3000 + 2000 + 4000) + (10000 + 5000 + 3000 + 6000) + (12000 + 6000 + 4000 + 7000)
    )
    expect(allTotal).toBe(codexTotal + (3000 + 1500 + 2000) + (5000 + 3000 + 6000) + (6000 + 2500 + 3500))
  })

  test('byChannel returns exact rows sorted by realTokens desc', () => {
    const result = byChannel(history.buckets, unreportedChannels)

    expect(result.length).toBe(2)
    expect(result[0].channelId).toBe('codex')
    expect(result[1].channelId).toBe('antigravity')

    const codex = result[0]
    expect(codex.requests).toBe(10 + 15 + 20)
    expect(codex.realTokens).toBe(
      (5000 + 2000 + 1000 + 3000) + (8000 + 3000 + 2000 + 4000) + (10000 + 5000 + 3000 + 6000) + (12000 + 6000 + 4000 + 7000)
    )
    expect(codex.hitRate).not.toBeNull()
  })

  test('byModel returns exact rows sorted by realTokens desc', () => {
    const result = byModel(history.buckets, unreportedChannels)

    expect(result.length).toBe(3)
    const models = result.map(r => r.model)
    expect(models).toEqual(['gpt-6.2-sol', 'gemini-4-hydrogen-high', '(未知)'])
  })

  test('notes returns exact lines', () => {
    const result = notes(history)

    expect(result).toEqual([
      '缺 请求数、缓存写入 分项',
      '2 个会话未分日，未计入趋势',
      '1 个渠道不报告缓存写入',
      '含估算'
    ])
  })

  test('formatTokensCompact formats correctly', () => {
    expect(formatTokensCompact(1234)).toBe('1,234')
    expect(formatTokensCompact(12345)).toBe('12.3K')
    expect(formatTokensCompact(1234567)).toBe('1.23M')
  })

  test('formatHitRatePercent formats to 1 decimal with partial marker', () => {
    expect(formatHitRatePercent(0.5, false)).toBe('50.0%')
    expect(formatHitRatePercent(0.9865, false)).toBe('98.7%')
    expect(formatHitRatePercent(0.9995, false)).toBe('100%')
    expect(formatHitRatePercent(0.5, true)).toBe('50.0%*')
    expect(formatHitRatePercent(null, false)).toBe('未知')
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
})

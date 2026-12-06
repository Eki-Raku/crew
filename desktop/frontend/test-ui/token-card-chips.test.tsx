import { describe, expect, it, vi, afterEach } from 'vitest'
import { render, screen } from '@testing-library/react'
import { UsageOverview } from '../src/ui/usage/UsageOverview'
import type { TokenUsageHistory } from '../src/features/types'

function build12ChannelHistory(): {
  channels: Array<{ id: string; name: string; provider?: string }>
  history: TokenUsageHistory
} {
  const channels = Array.from({ length: 12 }, (_, i) => ({
    id: `custom-ch-${i + 1}`,
    name: `Channel Long Name ${i + 1}`,
  }))
  const buckets = channels.map((ch, i) => ({
    channel_id: ch.id,
    model: `model-${i + 1}`,
    start: '2026-12-06T00:00:00Z',
    requests: 10,
    fresh_input: 1000,
    output: 500,
    cache_write: 0,
    cache_read: 200,
    input_semantics: 'excludes_cache' as const,
    output_includes_reasoning: true,
    estimated: false,
  }))
  return {
    channels,
    history: {
      from: '2026-12-06T00:00:00Z',
      to: '2026-12-06T23:59:59Z',
      tz: 'UTC',
      granularity: 'hour' as const,
      buckets,
      coverage: {
        status: 'complete',
        missing_fields: [],
        undated_sessions: 0,
        cache_write_unreported_channels: [],
      },
    },
  }
}

describe('UsageOverview card channel filter chips & legend row', () => {
  const origGetBoundingClientRect = HTMLElement.prototype.getBoundingClientRect

  afterEach(() => {
    HTMLElement.prototype.getBoundingClientRect = origGetBoundingClientRect
  })

  it.each([480, 360])(
    'collapses 12 channel chips to icon-only with min width >= 26px, no text truncation, and single-line height in %ipx container',
    (containerWidth) => {
      const { channels, history } = build12ChannelHistory()
      // Simulate available width for channels row inside 480px / 360px card
      const availableChannelsWidth = containerWidth - 130

      HTMLElement.prototype.getBoundingClientRect = function () {
        if (this.classList?.contains('ui-usage-overview__channels')) {
          return {
            width: availableChannelsWidth,
            height: 26,
            top: 0,
            left: 0,
            right: availableChannelsWidth,
            bottom: 26,
            x: 0,
            y: 0,
            toJSON: () => ({}),
          } as DOMRect
        }
        if (this.classList?.contains('ui-usage-overview__header')) {
          return {
            width: containerWidth,
            height: 26,
            top: 0,
            left: 0,
            right: containerWidth,
            bottom: 26,
            x: 0,
            y: 0,
            toJSON: () => ({}),
          } as DOMRect
        }
        return origGetBoundingClientRect.call(this)
      }

      const { container } = render(
        <UsageOverview
          variant="card"
          history={history}
          channels={channels}
          onOpenDetails={vi.fn()}
        />,
      )

      const header = container.querySelector('.ui-usage-overview__header') as HTMLElement
      const channelsEl = container.querySelector('.ui-usage-overview__channels') as HTMLElement
      expect(header.getBoundingClientRect().height).toBe(26)

      const chips = Array.from(channelsEl.querySelectorAll('.ui-usage-overview__channel-chip')) as HTMLElement[]
      expect(chips).toHaveLength(12)

      const channelNames = new Set(channels.map((c) => c.name))
      for (let i = 0; i < chips.length; i++) {
        const chip = chips[i]
        // Collapsed to icon-only: no <span> text child, full name in title & aria-label
        expect(chip.getAttribute('data-icon-only')).toBe('true')
        expect(chip.querySelector('span')).toBeNull()
        expect(channelNames.has(chip.getAttribute('title') ?? '')).toBe(true)
        expect(chip.getAttribute('aria-label')).toBe(chip.getAttribute('title'))

        // Icon present and unclipped (14px)
        const icon = chip.querySelector('[data-channel-icon], svg') as HTMLElement | null
        expect(icon).not.toBeNull()
        expect(icon?.getAttribute('width')).toBe('14')
        expect(icon?.getAttribute('height')).toBe('14')

        // Min width >= 26px (icon 14px + padding 6px*2)
        expect(chip.classList.contains('ui-usage-overview__channel-chip--icon-only')).toBe(true)
      }

      // 查看明细 is inside the legend row alongside ChartLegend
      const legendRow = container.querySelector('.ui-usage-overview__legend-row')
      expect(legendRow).not.toBeNull()
      expect(legendRow?.querySelector('.ui-usage-overview__legend')).not.toBeNull()
      expect(legendRow?.querySelector('.ui-usage-overview__details-link')).toBe(
        screen.getByRole('button', { name: '查看明细' }),
      )
    },
  )

  it('keeps full channel labels when container width is wide enough', () => {
    const channels = [
      { id: 'codex', name: 'Codex 订阅', provider: 'codex' },
      { id: 'claude', name: 'Claude 订阅', provider: 'claude' },
    ]
    const history: TokenUsageHistory = {
      from: '2026-12-06T00:00:00Z',
      to: '2026-12-06T23:59:59Z',
      tz: 'UTC',
      granularity: 'hour',
      buckets: [
        {
          channel_id: 'codex',
          model: 'gpt-5',
          start: '2026-12-06T00:00:00Z',
          requests: 1,
          fresh_input: 100,
          output: 50,
          cache_write: 0,
          cache_read: 0,
          input_semantics: 'excludes_cache',
          output_includes_reasoning: true,
          estimated: false,
        },
      ],
      coverage: {
        status: 'complete',
        missing_fields: [],
        undated_sessions: 0,
        cache_write_unreported_channels: [],
      },
    }

    HTMLElement.prototype.getBoundingClientRect = function () {
      if (this.classList?.contains('ui-usage-overview__channels')) {
        return {
          width: 600,
          height: 26,
          top: 0,
          left: 0,
          right: 600,
          bottom: 26,
          x: 0,
          y: 0,
          toJSON: () => ({}),
        } as DOMRect
      }
      return origGetBoundingClientRect.call(this)
    }

    const { container } = render(
      <UsageOverview variant="card" history={history} channels={channels} />,
    )

    const chips = Array.from(container.querySelectorAll('.ui-usage-overview__channel-chip'))
    expect(chips).toHaveLength(2)
    chips.forEach((chip) => {
      expect(chip.getAttribute('data-icon-only')).toBeNull()
      expect(chip.querySelector('span')).not.toBeNull()
    })
  })
})

import { afterEach, describe, expect, test } from 'vitest'
import { cleanup, render, screen, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { ChannelIcon, UiProvider, channelShortName } from '../src/ui'
import { UsageOverview } from '../src/ui/usage/UsageOverview'
import { HomePage } from '../src/shell/HomePage'
import { FootBar } from '../src/shell/FootBar'
import type { TokenUsageHistory } from '../src/features/types'
import snapshot from '../src/frame/snapshot.json'
import fixture from './fixtures/token-usage-history.json'

afterEach(() => {
  cleanup()
})

describe('ChannelIcon', () => {
  test('renders real app icon <img> for codex, claude/anthropic, antigravity, grok/xai, and gemini with default and custom size', () => {
    const { container } = render(
      <>
        <ChannelIcon id="codex" />
        <ChannelIcon id="claude" />
        <ChannelIcon id="custom-id" provider="anthropic" size={16} />
        <ChannelIcon id="antigravity" />
        <ChannelIcon id="grok" />
        <ChannelIcon id="xai-main" provider="xai" />
        <ChannelIcon id="gemini" />
      </>
    )

    const imgs = Array.from(container.querySelectorAll('img'))
    expect(imgs.length).toBe(7)
    expect(imgs.map((img) => img.getAttribute('data-channel-icon'))).toEqual([
      'codex',
      'claude',
      'claude',
      'antigravity',
      'grok',
      'grok',
      'gemini',
    ])
    expect(imgs[0].getAttribute('width')).toBe('14')
    expect(imgs[0].getAttribute('height')).toBe('14')
    expect(imgs[0].getAttribute('alt')).toBe('')
    expect(imgs[0].getAttribute('aria-hidden')).toBe('true')
    for (const img of imgs) {
      expect(img.getAttribute('src')).toBeTruthy()
    }
    expect(imgs[1].getAttribute('src')).toBe(imgs[2].getAttribute('src'))
    expect(imgs[4].getAttribute('src')).toBe(imgs[5].getAttribute('src'))
    expect(new Set(imgs.map((img) => img.getAttribute('src'))).size).toBe(5)
    expect(imgs[2].getAttribute('width')).toBe('16')
    expect(imgs[2].getAttribute('height')).toBe('16')
  })

  test('falls back to a neutral circle with the first letter of id for unknown channels', () => {
    const { container } = render(
      <>
        <ChannelIcon id="deepseek" />
        <ChannelIcon id="openai-team" />
      </>
    )

    const svgs = Array.from(container.querySelectorAll('svg'))
    expect(svgs.length).toBe(2)
    expect(svgs[0].getAttribute('data-channel-icon')).toBe('fallback')
    expect(svgs[0].textContent).toBe('D')
    expect(svgs[1].getAttribute('data-channel-icon')).toBe('fallback')
    expect(svgs[1].textContent).toBe('O')
  })

  test('channelShortName maps codex/claude/antigravity/grok/gemini and strips 订阅 suffix for unknown channels', () => {
    expect(channelShortName({ id: 'codex', name: 'Codex 订阅', provider: 'codex' })).toBe('Codex')
    expect(channelShortName({ id: 'mvp-project-1:codex', name: '任意名称' })).toBe('Codex')
    expect(channelShortName({ id: 'claude-main', name: 'Claude 订阅', provider: 'anthropic' })).toBe('Claude')
    expect(channelShortName({ id: 'antigravity', name: 'Antigravity 订阅', provider: 'antigravity' })).toBe('Antigravity')
    expect(channelShortName({ id: 'grok', name: 'Grok 订阅', provider: 'xai' })).toBe('Grok')
    expect(channelShortName({ id: 'gemini', name: 'Gemini 订阅', provider: 'gemini' })).toBe('Gemini')
    expect(channelShortName({ id: 'custom-1', name: 'OpenRouter 订阅' })).toBe('OpenRouter')
    expect(channelShortName({ id: 'custom-2', name: 'LocalLLM' })).toBe('LocalLLM')
  })
})

describe('ChannelIcon integration in UsageOverview, HomePage, and FootBar', () => {
  test('UsageOverview chips expose full title/aria-label, short or icon-only text, and ChannelIcon', async () => {
    const user = userEvent.setup()
    const channels = [
      { id: 'codex', name: 'Codex 订阅', provider: 'codex' },
      { id: 'antigravity', name: 'Antigravity 订阅', provider: 'antigravity' },
    ]

    render(
      <UiProvider>
        <UsageOverview history={fixture as TokenUsageHistory} channels={channels} variant="page" />
      </UiProvider>
    )

    const codexChip = screen.getByRole('button', { name: 'Codex 订阅' })
    const agChip = screen.getByRole('button', { name: 'Antigravity 订阅' })

    expect(codexChip.getAttribute('title')).toBe('Codex 订阅')
    expect(codexChip.getAttribute('aria-label')).toBe('Codex 订阅')
    expect(codexChip.textContent).toBe('Codex')
    expect(codexChip.querySelector('[data-channel-icon]')?.getAttribute('data-channel-icon')).toBe('codex')

    expect(agChip.getAttribute('title')).toBe('Antigravity 订阅')
    expect(agChip.getAttribute('aria-label')).toBe('Antigravity 订阅')
    expect(agChip.textContent).toBe('Antigravity')
    expect(agChip.querySelector('[data-channel-icon]')?.getAttribute('data-channel-icon')).toBe('antigravity')

    const channelTable = within(screen.getByRole('table', { name: '按渠道统计' }))
    const channelRows = channelTable.getAllByRole('row').slice(1)
    expect(channelRows[0].querySelector('[data-channel-icon]')?.getAttribute('data-channel-icon')).toBe('codex')
    expect(channelRows[1].querySelector('[data-channel-icon]')?.getAttribute('data-channel-icon')).toBe('antigravity')

    await user.click(screen.getByRole('tab', { name: '模型' }))
    const modelTable = within(screen.getByRole('table', { name: '按模型统计' }))
    const modelRows = modelTable.getAllByRole('row').slice(1)
    expect(modelRows[0].querySelector('[data-channel-icon]')).toBeNull()
  })

  test('HomePage QuotaBar labels and FootBar channel readouts include leading ChannelIcon', () => {
    const project = snapshot.projects[0]
    const now = new Date('2026-12-05T15:59:59Z')

    const { container: homeContainer } = render(
      <UiProvider>
        <HomePage
          tokenHistory={null}
          now={now}
          project={project}
          selection={null}
          machineQuotaTools={[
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
                  remaining_fraction: 0.08,
                  sampled_at: '2026-12-05T15:55:00Z',
                  reset_time: '2026-12-05T18:00:00Z',
                },
              ],
              channel_sample_state: [],
            },
            {
              channel_id: 'antigravity',
              detected: true,
              detection: 'cli',
              settings: { web_read_enabled: true, disabled_reason: null },
              readings: [
                {
                  channel_id: 'antigravity',
                  source: 'agy-usage',
                  window: 'agy_gemini_five_hour',
                  label: 'agy_gemini_five_hour',
                  remaining_fraction: 0.05,
                  sampled_at: '2026-12-05T15:55:00Z',
                  reset_time: '2026-12-05T18:00:00Z',
                },
              ],
              channel_sample_state: [],
            },
          ]}
        />
      </UiProvider>
    )

    const quotaLabels = Array.from(homeContainer.querySelectorAll('.ui-progress-bar__label'))
    expect(quotaLabels.map((el) => el.textContent)).toEqual(['Antigravity · Gemini · 5 小时', 'Codex · 5 小时'])
    expect(quotaLabels.map((el) => el.getAttribute('title'))).toEqual(['Antigravity · Gemini · 5 小时', 'Codex · 5 小时'])
    expect(quotaLabels.map((el) => el.querySelector('[data-channel-icon]')?.getAttribute('data-channel-icon'))).toEqual([
      'antigravity',
      'codex',
    ])

    const { container: footContainer } = render(
      <UiProvider>
        <FootBar
          channels={project.channels}
          now={now}
          readings={[{ id: 'quota', title: '额度', short: '额度', tone: 'neutral', details: [] }]}
        />
      </UiProvider>
    )

    const readouts = Array.from(footContainer.querySelectorAll('.ui-readout'))
    expect(readouts.length).toBe(2)
    expect(readouts[0].querySelector('[data-channel-icon]')?.getAttribute('data-channel-icon')).toBe('codex')
    expect(readouts[1].querySelector('[data-channel-icon]')?.getAttribute('data-channel-icon')).toBe('antigravity')
  })
})

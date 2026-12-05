import { afterEach, describe, expect, test } from 'vitest'
import { cleanup, render, screen, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { ChannelIcon, IconChannelAntigravity, IconChannelClaude, IconChannelCodex, UiProvider, channelShortName } from '../src/ui'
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
  test('renders Crew monograms for codex, claude/anthropic, and antigravity with default and custom size', () => {
    const { container } = render(
      <>
        <ChannelIcon id="codex" />
        <ChannelIcon id="claude" />
        <ChannelIcon id="custom-id" provider="anthropic" size={16} />
        <ChannelIcon id="antigravity" />
        <IconChannelCodex />
        <IconChannelClaude />
        <IconChannelAntigravity />
      </>
    )

    const svgs = Array.from(container.querySelectorAll('svg'))
    expect(svgs.length).toBe(7)
    expect(svgs.map((svg) => svg.getAttribute('data-channel-icon'))).toEqual([
      'codex',
      'claude',
      'claude',
      'antigravity',
      'codex',
      'claude',
      'antigravity',
    ])
    expect(svgs[0].getAttribute('width')).toBe('14')
    expect(svgs[0].getAttribute('height')).toBe('14')
    expect(svgs[2].getAttribute('width')).toBe('16')
    expect(svgs[2].getAttribute('height')).toBe('16')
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

  test('channelShortName maps codex/claude/antigravity and strips 订阅 suffix for unknown channels', () => {
    expect(channelShortName({ id: 'codex', name: 'Codex 订阅', provider: 'codex' })).toBe('Codex')
    expect(channelShortName({ id: 'mvp-project-1:codex', name: '任意名称' })).toBe('Codex')
    expect(channelShortName({ id: 'claude-main', name: 'Claude 订阅', provider: 'anthropic' })).toBe('Claude')
    expect(channelShortName({ id: 'antigravity', name: 'Antigravity 订阅', provider: 'antigravity' })).toBe('Antigravity')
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
    expect(codexChip.querySelector('svg')?.getAttribute('data-channel-icon')).toBe('codex')

    expect(agChip.getAttribute('title')).toBe('Antigravity 订阅')
    expect(agChip.getAttribute('aria-label')).toBe('Antigravity 订阅')
    expect(agChip.textContent).toBe('Antigravity')
    expect(agChip.querySelector('svg')?.getAttribute('data-channel-icon')).toBe('antigravity')

    const channelTable = within(screen.getByRole('table', { name: '按渠道统计' }))
    const channelRows = channelTable.getAllByRole('row').slice(1)
    expect(channelRows[0].querySelector('svg')?.getAttribute('data-channel-icon')).toBe('codex')
    expect(channelRows[1].querySelector('svg')?.getAttribute('data-channel-icon')).toBe('antigravity')

    await user.click(screen.getByRole('tab', { name: '模型' }))
    const modelTable = within(screen.getByRole('table', { name: '按模型统计' }))
    const modelRows = modelTable.getAllByRole('row').slice(1)
    expect(modelRows[0].querySelector('svg')).toBeNull()
  })

  test('HomePage QuotaBar labels and FootBar channel readouts include leading ChannelIcon', () => {
    const project = snapshot.projects[0]
    const now = new Date('2026-12-05T15:59:59Z')

    const { container: homeContainer } = render(
      <UiProvider>
        <HomePage tokenHistory={null} now={now} project={project} selection={null} />
      </UiProvider>
    )

    const quotaLabels = Array.from(homeContainer.querySelectorAll('.ui-progress-bar__label'))
    expect(quotaLabels.map((el) => el.textContent)).toEqual(['Codex', 'Antigravity'])
    expect(quotaLabels.map((el) => el.getAttribute('title'))).toEqual(['Codex 订阅', 'Antigravity 订阅'])
    expect(quotaLabels.map((el) => el.querySelector('svg')?.getAttribute('data-channel-icon'))).toEqual([
      'codex',
      'antigravity',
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
    expect(readouts[0].querySelector('svg')?.getAttribute('data-channel-icon')).toBe('codex')
    expect(readouts[1].querySelector('svg')?.getAttribute('data-channel-icon')).toBe('antigravity')
  })
})

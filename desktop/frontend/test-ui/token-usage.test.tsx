import { describe, expect, it } from 'vitest'
import { render, screen, within } from '@testing-library/react'
import type { TokenUsagePage } from '../src/features/types'
import snapshot from '../src/frame/snapshot.json'
import { HomePage } from '../src/shell/HomePage'
import { ShellApp } from '../src/shell/ShellApp'
import { tokenUsageView } from '../src/shell/dashboardData'
import { UiProvider } from '../src/ui'
import fixture from './fixtures/token-usage.json'

const page = fixture as TokenUsagePage
const project = snapshot.projects[0]
const now = new Date('2026-12-04T16:00:00Z')
const view = (input: TokenUsagePage | null) => tokenUsageView(input, project.channels, now)
const notes = ['缺缓存写分项', '2 个会话未分日，未计入每日趋势', '含估算', '空白日期缺少采样']
const cells = [
  ['preview-codex-pro · Codex 订阅', '300k', '50k', '—', '440k*'],
  ['preview-flash · Antigravity 订阅', '150k', '30k', '50k', '230k'],
  ['未知模型 · Antigravity 订阅', '40k', '10k', '20k', '70k'],
]

describe('Crew 员工 token 消耗', () => {
  it('按台北自然日和渠道累加已知分项，排除窗口外行', () => {
    const report = view({ ...page, rows: [...page.rows, { ...page.rows[0], day: '2026-11-28' }] })
    expect(report.total).toBe(740000)
    expect(report.days.map(day => [day.label, day.value])).toEqual([
      ['11-29', [160000, 100000]], ['11-30', []], ['12-01', [280000, 0]], ['12-02', []],
      ['12-03', [0, 70000]], ['12-04', []], ['12-05', [0, 130000]],
    ])
    expect(report.notes).toEqual(notes)
    expect(report.models.map(({ model, channel, input, output, cache, total, missing }) =>
      [model, channel, input, output, cache, total, missing])).toEqual([
      ['preview-codex-pro', 'Codex 订阅', 300000, 50000, null, 440000, ['缓存写']],
      ['preview-flash', 'Antigravity 订阅', 150000, 30000, 50000, 230000, []],
      ['未知模型', 'Antigravity 订阅', 40000, 10000, 20000, 70000, []],
    ])
  })

  it('完整覆盖才将无行日期显示为零；没有采样时总量未知', () => {
    const complete = view({ ...page, coverage: { ...page.coverage, status: 'complete' } })
    expect(complete.days.map(d => d.value)).toEqual([
      [160000, 100000], [0, 0], [280000, 0], [0, 0], [0, 70000], [0, 0], [0, 130000],
    ])
    expect(view(null).total).toBeNull()
    expect(view({ ...page, rows: [] }).total).toBeNull()
  })

  it('同模型跨渠道独立归集，未配置渠道显示 ID', () => {
    const row = page.rows[0]
    const report = view({ ...page, rows: [row, { ...row, channel_id: 'other', output: null }] })
    expect(report.models.map(m => [m.channel, m.total, m.output, m.missing])).toEqual([
      ['Codex 订阅', 160000, 20000, []], ['other', 140000, null, ['输出']],
    ])
  })

  it('无用量时显示未知，任务事件仍有独立区域和图例', () => {
    render(<UiProvider><HomePage tokenPage={null} now={now} project={project} selection={null} /></UiProvider>)
    const card = screen.getByRole('region', { name: 'token 消耗' })
    expect(within(card).getByText('未知')).toBeVisible()
    expect(within(card).getByText('暂无 Crew 员工用量采样')).toBeVisible()
    expect(card.querySelector('svg, rect')).toBeNull()
    const events = within(screen.getByRole('region', { name: '近 7 天任务事件' }))
    expect(events.getByRole('heading', { name: '近 7 天任务事件' })).toBeVisible()
    expect(events.getAllByRole('listitem').map(item => item.textContent)).toEqual(['交付', '签收通过', '退回', '失败'])
    expect(within(card).queryAllByRole('listitem')).toEqual([])
  })

  it('快照预览显示标记、渠道图例、模型排序、部分合计和缺口', async () => {
    window.history.replaceState({}, '', '?data=snapshot&preview=tokens')
    render(<UiProvider><ShellApp /></UiProvider>)
    await screen.findByText('预览数据')
    const card = within(screen.getByRole('region', { name: 'token 消耗' }))
    expect(card.getByTitle('740000')).toBeVisible()
    expect(card.getAllByRole('listitem').map(item => item.textContent)).toEqual(['Codex 订阅', 'Antigravity 订阅'])
    expect(card.getByText(notes.join(' · '))).toBeVisible()
    expect(card.getAllByRole('columnheader').map(cell => cell.textContent)).toEqual(['模型', '输入', '输出', '缓存', '合计'])
    expect(card.getAllByRole('row').slice(1).map(row =>
      within(row).getAllByRole('cell').map(cell => cell.querySelector('span')?.title))).toEqual([
      ['preview-codex-pro · Codex 订阅', '300000', '50000', '—', '缺缓存写分项 · 440000'],
      ['preview-flash · Antigravity 订阅', '150000', '30000', '50000', '230000'],
      ['未知模型 · Antigravity 订阅', '40000', '10000', '20000', '70000'],
    ])
    expect(card.getAllByRole('row').slice(1).map(row => within(row).getAllByRole('cell').map(cell => cell.textContent))).toEqual(cells)
  })
})

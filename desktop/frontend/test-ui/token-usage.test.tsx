import { afterEach, describe, expect, it } from 'vitest'
import { cleanup, render, screen, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import snapshot from '../src/frame/snapshot.json'
import { HomePage } from '../src/shell/HomePage'
import { ShellApp } from '../src/shell/ShellApp'
import { UiProvider } from '../src/ui'

const project = snapshot.projects[0]
const now = new Date('2026-12-05T15:59:59Z')
const notes = [
  '未计入：1 条估算',
  '2 个会话无法定位到日期，未计入趋势',
  'Antigravity 不报告缓存写入，按三项计算',
]

afterEach(() => {
  cleanup()
  window.history.replaceState({}, '', '?')
})

describe('本机全部 token 消耗与用量页', () => {
  it('无用量时首页卡片显示未知态，无预览徽标且无图表元素', () => {
    window.history.replaceState({}, '', '?data=snapshot')
    render(
      <UiProvider>
        <HomePage tokenHistory={null} now={now} project={project} selection={null} />
      </UiProvider>
    )
    const card = screen.getByRole('region', { name: 'token 消耗' })
    expect(within(card).getByText('未知')).toBeVisible()
    expect(within(card).getByText('暂无本机用量采样')).toBeVisible()
    expect(within(card).queryByText('预览数据')).toBeNull()
    expect(card.querySelector('svg, rect, [role="img"]')).toBeNull()
    const events = within(screen.getByRole('region', { name: '近 7 天任务事件' }))
    expect(events.getByRole('heading', { name: '近 7 天任务事件' })).toBeVisible()
    expect(events.getAllByRole('listitem').map((item) => item.textContent)).toEqual(['交付', '签收通过', '退回', '失败', '新建任务'])
  })

  it('无 preview 参数时不显示预览数据徽标', async () => {
    window.history.replaceState({}, '', '?data=snapshot')
    render(<UiProvider><ShellApp /></UiProvider>)
    await screen.findByText('近 7 天任务事件')
    expect(screen.queryByText('预览数据')).toBeNull()
  })

  it('快照预览显示标记、渠道筛选名、精确 KPI 数值与注释，并可从查看明细进入用量页', async () => {
    const user = userEvent.setup()
    window.history.replaceState({}, '', '?data=snapshot&preview=tokens')
    render(<UiProvider><ShellApp /></UiProvider>)

    await screen.findByText('预览数据')
    const card = within(screen.getByRole('region', { name: 'token 消耗' }))
    expect(card.getByText('预览数据')).toBeVisible()
    expect(card.getByRole('button', { name: 'Codex 订阅' })).toBeVisible()
    expect(card.getByRole('button', { name: 'Antigravity 订阅' })).toBeVisible()

    // Exact KPI values from token-usage-history.json (sampled + complete only, no estimates):
    // codex (4 fields): 11000 + 24000 + 29000 = 64000 (45 reqs)
    // antigravity (3 fields, cache_write unreported): 6500 + 14000 + 12000 = 32500 (5 + 0 + 8 = 13 reqs)
    // total: realTokens = 96500 (96.5K), requests = 58, hitRate = 20000 / (41000 + 8000 + 20000) = 29.0%
    expect(card.getByRole('button', { name: '真实消耗 96.5K' })).toBeVisible()
    expect(card.getByRole('button', { name: '请求数 58' })).toBeVisible()
    expect(card.getByRole('button', { name: '缓存命中率 29.0%' })).toBeVisible()
    expect(card.getByTitle('96,500')).toBeInTheDocument()
    expect(card.getByTitle('58')).toBeInTheDocument()
    expect(card.getByTitle('41,000')).toBeInTheDocument()
    expect(card.getByTitle('27,500')).toBeInTheDocument()
    expect(card.getByTitle('8,000')).toBeInTheDocument()
    expect(card.getByTitle('20,000')).toBeInTheDocument()
    notes.forEach((line) => expect(card.queryByText(line)).toBeNull())
    const realHelp = card.getByRole('button', { name: '真实消耗 tokens帮助' })
    const hitHelp = card.getByRole('button', { name: '缓存命中率帮助' })
    notes.forEach((line) => {
      expect(realHelp.getAttribute('title')).toContain(line)
      expect(hitHelp.getAttribute('title')).toContain(line)
    })
    expect(card.queryByText('含估算')).toBeNull()

    // 点击「查看明细」跳转到「用量」页
    await user.click(card.getByRole('button', { name: '查看明细' }))
    expect(screen.getByRole('heading', { name: '用量', level: 1 })).toBeVisible()
    expect(screen.getByText('本机全部用量')).toBeVisible()
    notes.forEach((line) => expect(screen.getByText(line)).toBeVisible())

    // 渠道与模型 Tabs 与精确表格单元格
    const channelTable = within(screen.getByRole('table', { name: '按渠道统计' }))
    expect(channelTable.getAllByRole('columnheader').map((c) => c.textContent)).toEqual(['名称', '请求数', 'Tokens', '命中率'])
    expect(channelTable.getAllByRole('row').slice(1).map((r) => within(r).getAllByRole('cell').map((c) => c.textContent))).toEqual([
      ['Codex', '45', '64K', '27.1%'],
      ['Antigravity', '13', '32.5K', '33.3%'],
    ])

    await user.click(screen.getByRole('tab', { name: '模型' }))
    const modelTable = within(screen.getByRole('table', { name: '按模型统计' }))
    expect(modelTable.getAllByRole('row').slice(1).map((r) => within(r).getAllByRole('cell').map((c) => c.textContent))).toEqual([
      ['gpt-6.2-sol', '30', '40K', '26.7%'],
      ['gemini-4-hydrogen-high', '13', '32.5K', '33.3%'],
      ['(未知)', '15', '24K', '27.8%'],
    ])
  })

  it('用量页可从左栏「更多」菜单进入，无数据时显示未知态', async () => {
    const user = userEvent.setup()
    window.history.replaceState({}, '', '?data=snapshot')
    render(<UiProvider><ShellApp /></UiProvider>)
    await screen.findByText('近 7 天任务事件')

    // 用量不在核心 4 项中，而在「更多」菜单中
    const nav = document.querySelector('.cw-shell__nav-pages')!
    expect(within(nav as HTMLElement).queryByText('用量')).toBeNull()

    await user.click(screen.getByRole('button', { name: '更多功能' }))
    await user.click(screen.getByRole('menuitem', { name: '用量' }))

    expect(screen.getByRole('heading', { name: '用量', level: 1 })).toBeVisible()
    expect(screen.getByText('本机全部用量')).toBeVisible()
    expect(screen.getByText('未知')).toBeVisible()
    expect(screen.getByText('暂无本机用量采样')).toBeVisible()
    expect(screen.queryByText('预览数据')).toBeNull()
  })

  it('开发模式支持 ?page=usage 与 ?data=snapshot&preview=employees', async () => {
    window.history.replaceState({}, '', '?data=snapshot&page=usage')
    const { unmount } = render(<UiProvider><ShellApp /></UiProvider>)
    await screen.findByRole('heading', { name: '用量', level: 1 })
    expect(screen.getByText('本机全部用量')).toBeVisible()
    unmount()

    window.history.replaceState({}, '', '?data=snapshot&page=employees&preview=employees')
    render(<UiProvider><ShellApp /></UiProvider>)
    await screen.findByText('预览数据')
    expect(screen.getAllByText('Alice 林')).toHaveLength(1)
    expect(screen.getByText('1 / 1')).toBeVisible()
  })
})

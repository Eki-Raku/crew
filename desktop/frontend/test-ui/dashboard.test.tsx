import { describe, expect, it } from 'vitest'
import { render, screen, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import snapshot from '../src/frame/snapshot.json'
import { ShellApp } from '../src/shell/ShellApp'
import { EmployeesPage } from '../src/shell/EmployeesPage'
import { HomePage } from '../src/shell/HomePage'
import { snapshotWeeklyEvents, weeklyTokens, type UsageSample } from '../src/shell/dashboardData'
import { FootBar } from '../src/shell/FootBar'
import { UiProvider } from '../src/ui'

const project = snapshot.projects[0]

describe('首页监控与员工筛选', () => {
  it('按快照时间呈现事件、未知 token 消耗、动态和未采样额度', async () => {
    window.history.replaceState({}, '', '?data=snapshot')
    const { container } = render(<UiProvider><ShellApp /></UiProvider>)
    await screen.findByText('近 7 天任务事件')
    const chart = screen.getByRole('img', { name: '柱状图，7 个数据点' })
    const bars = Array.from(chart.querySelectorAll('rect')).filter(rect => Number(rect.getAttribute('height')) > 0)
    expect(bars.map(rect => rect.textContent)).toEqual(['12-04 - 系列 1: 8', '12-04 - 系列 2: 1', '12-04 - 系列 3: 1'])
    expect(container).not.toHaveTextContent('成功率')
    const tokenPanel = screen.getByRole('region', { name: 'token 消耗' })
    expect(tokenPanel.textContent).toBe('token 消耗近 7 天未知暂无用量采样')
    expect(tokenPanel.querySelector('svg, rect, [role="img"]')).toBeNull()
    expect(container.querySelector('.cw-shell__home-stats-grid')?.querySelectorAll('.ui-stat-card')).toHaveLength(4)
    expect(screen.queryByRole('heading', { name: '智能体健康' })).toBeNull()
    expect(screen.queryByRole('table', { name: '智能体健康' })).toBeNull()
    expect(screen.queryByText('近 7 天没有执行记录')).toBeNull()
    expect(container.querySelector('.cw-shell__activity-row time')).toHaveAttribute('datetime', '2026-12-04T11:59:12.9905Z')
    const rows = Array.from(container.querySelectorAll('.cw-shell__quota-row'))
    expect(rows.map(row => row.querySelector('.ui-progress-bar__label')?.textContent)).toEqual(project.channels.map(c => c.name))
    rows.forEach(row => expect(row).toHaveTextContent('未采样采样时间 未知'))
    const footer = container.querySelector('.cw-shell__foot')!
    project.channels.forEach(c => expect(footer).toHaveTextContent(c.name + ' · 未采样'))
    expect(footer.querySelector('.ui-progress-bar')).toBeNull()
  })

  it('同一台北自然日收录带时间的失败，排除窗口前的交付', () => {
    const report = snapshotWeeklyEvents([{ id: 't', title: '任务', state: 'failed', latest: null,
      executions: [{ id: 'e', ordinal: 1, state: 'failed', claim: { state: 'failed', at: '2026-11-28T16:00:00Z' },
        delivery: { at: '2026-11-28T15:59:59Z' } }] }], new Date('2026-12-05T12:00:00Z'))
    expect(report.data[0]).toMatchObject({ label: '11-29', value: [0, 0, 0, 1] })
    expect(report.activity).toHaveLength(1)
    expect(weeklyTokens([], new Date(snapshot.sampledAt)).data).toEqual([])
  })

  it('按台北采样日汇总 token 增量和累计差值，标出估算', () => {
    const base: UsageSample = { channel_id: 'a', quota_group_id: null, measure: 'tokens', unit: 'tokens',
      status: 'available', scope: 'cumulative', estimated: false, value: 100, sampled_at: '2026-11-28T15:59:59Z' }
    const samples: UsageSample[] = [
      { ...base, value: 150, sampled_at: '2026-11-28T16:00:00Z' },
      { ...base, estimated: true },
      { ...base, channel_id: 'b', value: 900, sampled_at: '2026-11-29T00:00:00Z' },
      { ...base, scope: 'delta', value: 50, sampled_at: '2026-11-29T15:59:59Z' },
      { ...base, scope: 'delta', value: 1199900, sampled_at: '2026-11-29T16:00:00Z' },
      { ...base, scope: 'remaining', sampled_at: '2026-12-01T00:00:00Z' },
      { ...base, scope: 'delta', sampled_at: '2026-12-05T13:00:00Z' },
    ]
    render(<UiProvider><HomePage project={project} selection={null} now={new Date('2026-12-05T12:00:00Z')}
      usageSamples={samples} /></UiProvider>)
    const panel = screen.getByRole('region', { name: 'token 消耗' })
    expect(panel).toHaveTextContent('1.2M tokens')
    expect(panel).toHaveTextContent('近 7 天 · 含估算')
    expect(panel).toHaveTextContent('含估算')
    const chart = within(panel).getByRole('img', { name: '柱状图，2 个数据点' })
    expect(Array.from(chart.querySelectorAll('rect'), bar => bar.textContent)).toEqual(['11-29: 100', '11-30: 1199900'])
  })

  it('有多个额度窗口时脚栏显示最低有效剩余比例', () => {
    render(<FootBar channels={[{ id: 'c', name: '订阅', quota: { status: 'measured',
      windows: [{ remaining_fraction: 0.7 }, { remaining_fraction: 0.15 }] } }]}
      readings={[{ id: 'quota', short: '', title: '额度', details: [], tone: 'neutral' }]} />)
    expect(screen.getByRole('img', { name: '15%' })).toBeVisible()
    expect(screen.getByText('订阅 · 15%')).toBeVisible()
  })

  it('按渠道分组，缺字段归未知；名字和模型可组合筛选', async () => {
    const user = userEvent.setup()
    const people = [...project.employees, { ...project.employees[0], id: 'missing', name: '未配置员工', channelId: '', positionId: '', model: '' }]
    const { container } = render(<EmployeesPage project={{ ...project, employees: people }} />)
    await user.click(screen.getByRole('button', { name: /不分组/ }))
    await user.click(screen.getByRole('menuitem', { name: '按渠道' }))
    const headers = () => Array.from(container.querySelectorAll('.ui-grouped-list__group-header'), h => h.textContent)
    expect(headers()).toEqual(['Codex 订阅2', 'Antigravity 订阅1', '未知1'])
    const search = screen.getByRole('textbox', { name: '按名字搜索' })
    await user.type(search, '审查')
    expect(headers()).toEqual(['Codex 订阅1', 'Antigravity 订阅1'])
    await user.click(within(screen.getByRole('group', { name: '筛选' })).getByText('gpt-6.2-sol'))
    expect(headers()).toEqual(['Codex 订阅1'])
    expect(screen.getByRole('button', { name: /权限审查甲/ })).toBeVisible()
    expect(screen.getByText('1 / 4')).toBeVisible()
  })
})

import { describe, expect, it } from 'vitest'
import { render, screen, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import snapshot from '../src/frame/snapshot.json'
import { ShellApp } from '../src/shell/ShellApp'
import { EmployeesPage } from '../src/shell/EmployeesPage'
import { TeamPage } from '../src/shell/TeamPage'
import { Inspector } from '../src/shell/Inspector'
import { snapshotWeeklyEvents } from '../src/shell/dashboardData'
import { FootBar } from '../src/shell/FootBar'
import { UiProvider, channelShortName } from '../src/ui'

const project = snapshot.projects[0]

describe('首页监控与员工筛选', () => {
  it('按快照时间呈现事件、未知 token 消耗、动态和未采样额度', async () => {
    window.history.replaceState({}, '', '?data=snapshot')
    const { container } = render(<UiProvider><ShellApp /></UiProvider>)
    await screen.findByText('近 7 天任务事件')
    const chart = screen.getByRole('img', { name: '柱状图，7 个数据点' })
    const bars = Array.from(chart.querySelectorAll('rect')).filter(rect => Number(rect.getAttribute('height')) > 0)
    expect(bars.map(rect => rect.textContent)).toEqual(['12-04 - 交付: 8', '12-04 - 签收通过: 1', '12-04 - 退回: 1'])
    expect(container).not.toHaveTextContent('成功率')
    const tokenPanel = screen.getByRole('region', { name: 'token 消耗' })
    expect(tokenPanel.textContent).toBe('token 消耗未知暂无本机用量采样')
    expect(tokenPanel.querySelector('svg, rect, [role="img"]')).toBeNull()
    expect(container.querySelector('.cw-shell__home-stats-grid')?.querySelectorAll('.ui-stat-card')).toHaveLength(4)
    expect(screen.queryByRole('heading', { name: '智能体健康' })).toBeNull()
    expect(screen.queryByRole('table', { name: '智能体健康' })).toBeNull()
    expect(screen.queryByText('近 7 天没有执行记录')).toBeNull()
    expect(container.querySelector('.cw-shell__activity-row time')).toHaveAttribute('datetime', '2026-12-04T11:59:12.9905Z')
    expect(container).toHaveTextContent('暂无预警')
    expect(container).toHaveTextContent('样本不足，未推算')
    const footer = container.querySelector('.cw-shell__foot')!
    project.channels.forEach(c => expect(footer).toHaveTextContent(channelShortName(c) + ' 未采样'))
    expect(footer.querySelector('.ui-progress-bar')).toBeNull()
  })

  it('同一台北自然日收录带时间的失败，排除窗口前的交付', () => {
    const report = snapshotWeeklyEvents([{ id: 't', title: '任务', state: 'failed', latest: null,
      executions: [{ id: 'e', ordinal: 1, state: 'failed', claim: { state: 'failed', at: '2026-11-28T16:00:00Z' },
        delivery: { at: '2026-11-28T15:59:59Z' } }] }], new Date('2026-12-05T12:00:00Z'))
    expect(report.data[0]).toMatchObject({ label: '11-29', value: [0, 0, 0, 1, 0] })
    expect(report.activity).toHaveLength(1)
  })

  it('有多个额度窗口时脚栏显示最低有效剩余比例', () => {
    render(<FootBar channels={[{ id: 'c', name: '订阅', quota: { status: 'measured',
      windows: [{ remaining_fraction: 0.7 }, { remaining_fraction: 0.15 }] } }]}
      readings={[{ id: 'quota', short: '', title: '额度', details: [], tone: 'neutral' }]} />)
    expect(screen.getByRole('img', { name: '15%' })).toBeVisible()
    expect(screen.getByText('订阅 15%')).toBeVisible()
  })

  it('按渠道分组，缺字段归未知；名字和模型可组合筛选', async () => {
    const user = userEvent.setup()
    const people = [...project.employees, { ...project.employees[0], id: 'missing', name: '未配置员工', channelId: '', positionId: '', model: '' }]
    const { container } = render(<EmployeesPage project={{ ...project, employees: people }} />)
    await user.click(screen.getByRole('button', { name: /不分组/ }))
    await user.click(screen.getByRole('menuitem', { name: '按渠道' }))
    const headers = () => Array.from(container.querySelectorAll('.ui-grouped-list__group-header'), h => h.textContent)
    expect(headers()).toEqual(['Codex2', 'Antigravity1', '未知1'])
    const groupLabels = Array.from(container.querySelectorAll('.ui-grouped-list__group-label'))
    expect(groupLabels.map(el => el.getAttribute('title'))).toEqual(['Codex 订阅', 'Antigravity 订阅', '未知'])
    const search = screen.getByRole('textbox', { name: '按名字搜索' })
    await user.type(search, '审查')
    expect(headers()).toEqual(['Codex1', 'Antigravity1'])
    await user.click(within(screen.getByRole('group', { name: '筛选' })).getByText('gpt-6.2-sol'))
    expect(headers()).toEqual(['Codex1'])
    expect(screen.getByRole('button', { name: /权限审查甲/ })).toBeVisible()
    expect(screen.getByText('1 / 4')).toBeVisible()
  })

  it('TeamPage 与 Inspector 渠道·模型行显示短名与图标，title 保留完整渠道名，渠道详情头保留全名', () => {
    const globalPositions = project.positions.map((p) => ({
      id: p.id,
      name: p.name,
      group: 'execution' as const,
      prompt: '',
    }))
    const globalEmployees = project.employees.map((e) => ({
      id: e.id,
      name: e.name,
      position_id: e.positionId,
      channel_id: e.channelId,
      model: e.model,
      effort: '',
      instructions: e.duty ?? '',
      enabled: e.enabled,
    }))
    const globalTeams = [
      {
        id: 't-1',
        name: '核心团队',
        description: '',
        roles: [],
        members: globalEmployees.map((e) => ({ employee_id: e.id })),
      },
    ]
    const globalChannels = project.channels.map((c) => ({
      id: c.id,
      name: c.name,
      provider: ('provider' in c ? c.provider : c.id === 'antigravity' || c.name.includes('Antigravity') ? 'antigravity' : 'codex') as 'codex' | 'antigravity',
      enabled: true,
    }))
    const team = render(
      <UiProvider>
        <TeamPage
          project={project}
          teams={globalTeams}
          positions={globalPositions}
          employees={globalEmployees}
          channels={globalChannels}
          onSelectTeam={() => undefined}
        />
      </UiProvider>,
    )
    const memberMetas = Array.from(team.container.querySelectorAll('.cw-shell__team-member-channel'), el => el.textContent)
    expect(memberMetas).toEqual([
      'Codex · gpt-6.2-sol',
      'Antigravity · gemini-4-hydrogen-high',
      'Codex · gpt-6.2-sol',
    ])
    const teamTitles = Array.from(team.container.querySelectorAll('.cw-shell__team-member-channel'), el => el.getAttribute('title'))
    expect(teamTitles).toEqual(['Codex 订阅', 'Antigravity 订阅', 'Codex 订阅'])
    team.unmount()

    const empInspector = render(
      <UiProvider>
        <Inspector project={project} selection={{ kind: 'employee', id: project.employees[0].id }} activePage="employees" />
      </UiProvider>,
    )
    expect(empInspector.container.querySelector('.cw-shell__channel-model')?.textContent).toBe('Codex · gpt-6.2-sol')
    expect(empInspector.getByTitle('Codex 订阅')).toHaveTextContent('Codex')
    empInspector.unmount()

    const chInspector = render(
      <UiProvider>
        <Inspector project={project} selection={{ kind: 'channel', id: project.channels[0].id }} activePage="home" />
      </UiProvider>,
    )
    expect(chInspector.container.querySelector('.cw-shell__inspector-header-title')?.textContent).toBe('Codex 订阅')
    chInspector.unmount()
  })
})

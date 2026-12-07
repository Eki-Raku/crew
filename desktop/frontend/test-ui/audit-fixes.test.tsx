import { afterEach, describe, expect, it, vi } from 'vitest'
import { cleanup, render, screen, within } from '@testing-library/react'
import type { SnapProject } from '../src/frame/chrome'
import type { TokenUsageHistory } from '../src/features/types'
import { trend } from '../src/features/usage'
import { FactTable, StatusBadge, UiProvider } from '../src/ui'
import { BarChart } from '../src/ui/charts/BarChart'
import { UsageOverview } from '../src/ui/usage/UsageOverview'
import { CaseInspector } from '../src/shell/CaseInspector'
import { HomePage } from '../src/shell/HomePage'
import { Inspector } from '../src/shell/Inspector'
import { LeftNav } from '../src/shell/LeftNav'
import { ManagerDesk } from '../src/shell/ManagerDesk'
import { ProjectsPage } from '../src/shell/ProjectsPage'
import { ShellApp } from '../src/shell/ShellApp'
import { workRows } from '../src/shell/deskData'
import { deriveEmployeeStatus } from '../src/shell/employeeStatus'
import { createDemoBridge } from '../src/shell/dev/demoBridge'

afterEach(() => {
  cleanup()
  delete window.go
  vi.restoreAllMocks()
})

const baseProject: SnapProject = {
  id: 'p1',
  name: '测试项目',
  positions: [{ id: 'pos-mgr', name: '项目经理' }, { id: 'pos-dev', name: '开发' }],
  channels: [
    { id: 'c1', name: 'Codex', enabled: true },
    { id: 'c2', name: 'DisabledCh', enabled: false },
  ],
  employees: [
    { id: 'e-run', name: '张三', positionId: 'pos-dev', channelId: 'c1', model: 'gpt-5', enabled: true },
    { id: 'e-idle', name: '李四', positionId: 'pos-dev', channelId: 'c1', model: 'gpt-5', enabled: true },
    { id: 'e-wait', name: '王五', positionId: 'pos-dev', channelId: 'c1', model: 'gpt-5', enabled: true },
    { id: 'e-fail', name: '赵六', positionId: 'pos-dev', channelId: 'c1', model: 'gpt-5', enabled: true },
    { id: 'e-off', name: '停用员', positionId: 'pos-dev', channelId: 'c1', model: 'gpt-5', enabled: false },
    { id: 'e-choff', name: '停用渠', positionId: 'pos-dev', channelId: 'c2', model: 'gpt-5', enabled: true },
  ],
  cases: [
    {
      id: 'case-1',
      title: '项目说明制作',
      state: 'discussing',
      lastTurn: { replied: true, failed: false, at: null },
      planVersion: 1,
      assignmentTaskIds: ['t-run', 't-wait', 't-fail', 't-deliv', 't-queue'],
      managerId: 'e-run',
      employeeIds: ['e-run'],
      turns: [{ id: 'turn-1', action: 'discuss', text: '请拆解', reply: '请确认范围', failed: false, at: null }],
    },
    {
      id: 'case-empty',
      title: '空沟通任务书',
      state: 'discussing',
      lastTurn: null,
      planVersion: null,
      assignmentTaskIds: [],
      turns: [],
    },
  ],
  tasks: [
    {
      id: 't-run',
      caseId: 'case-1',
      caseTitle: '项目说明制作',
      title: '进行中任务',
      state: 'running',
      latest: null,
      executions: [{ id: 'ex-1', ordinal: 1, employeeId: 'e-run', state: 'running', claim: { state: 'claimed', at: '2026-12-05T10:00:00Z' } }],
    },
    {
      id: 't-wait',
      caseId: 'case-1',
      caseTitle: '项目说明制作',
      title: '待签收任务',
      state: 'awaiting_review',
      latest: null,
      executions: [{ id: 'ex-2', ordinal: 1, employeeId: 'e-wait', state: 'awaiting_review', delivery: { at: '2026-12-05T09:00:00Z' } }],
    },
    {
      id: 't-fail',
      caseId: 'case-1',
      caseTitle: '项目说明制作',
      title: '失败任务',
      state: 'failed',
      latest: null,
      executions: [{ id: 'ex-3', ordinal: 1, employeeId: 'e-fail', state: 'failed', claim: { at: '2026-12-05T08:00:00Z', state: 'failed' } }],
    },
    {
      id: 't-deliv',
      caseId: 'case-1',
      caseTitle: '项目说明制作',
      title: '已交付任务',
      state: 'awaiting_review',
      latest: null,
      executions: [{ id: 'ex-4', ordinal: 2, employeeId: 'e-wait', state: 'delivered', artifactVersion: '2c40ea4240da', delivery: { at: '2026-12-05T07:00:00Z' } }],
    },
    {
      id: 't-queue',
      caseId: 'case-1',
      caseTitle: '项目说明制作',
      title: '待派发任务',
      state: 'queued',
      latest: null,
      executions: [],
    },
  ],
}

describe('盲审修复回归测试', () => {
  it('1. 智能体健康包含 running/idle/waiting，排除 failed/员工停用/渠道停用', () => {
    const { container } = render(
      <UiProvider>
        <HomePage project={baseProject} selection={null} tokenHistory={null} />
      </UiProvider>,
    )
    const cards = Array.from(container.querySelectorAll('.ui-stat-card'))
    const healthCard = cards.find((c) => c.textContent?.includes('智能体健康'))!
    expect(healthCard.querySelector('.ui-stat-card__value')?.textContent).toBe('3 / 6')
    expect(healthCard.querySelector('.ui-stat-card__subtitle')?.textContent).toBe('可用 / 总数')
  })

  it('2. 状态一致性：delivered 映射 waiting、空闲统一为 idle、员工头像用推导状态、任务 eyebrow 为「任务」', () => {
    // 2a: delivered -> waiting
    render(
      <UiProvider>
        <Inspector project={baseProject} selection={{ kind: 'task', id: 't-deliv' }} activePage="projects" />
      </UiProvider>,
    )
    expect(screen.getByLabelText('王五 · 等你')).toBeInTheDocument()
    expect(screen.getByText('分工子任务')).toBeInTheDocument()
    expect(screen.getAllByText(/项目说明制作/).length).toBeGreaterThan(0)
    expect(screen.queryByText('固定目标')).toBeNull()
    cleanup()

    // 2b: deriveEmployeeStatus default is idle
    const idleInfo = deriveEmployeeStatus(baseProject.employees![1], baseProject)
    expect(idleInfo).toEqual({ status: 'idle', statusLabel: '空闲', lastAt: null })

    // 2c: EmployeeInspector avatar corner uses derived status
    render(
      <UiProvider>
        <Inspector project={baseProject} selection={{ kind: 'employee', id: 'e-run' }} activePage="employees" />
      </UiProvider>,
    )
    expect(screen.getByLabelText('张三 · 在做')).toBeInTheDocument()
    expect(screen.queryByLabelText('张三 · 未知')).toBeNull()
    cleanup()

    // 2d: ModularCaseInspector shows 团队任务 modular view
    render(
      <UiProvider>
        <Inspector project={baseProject} selection={{ kind: 'case', id: 'case-1' }} activePage="projects" />
      </UiProvider>,
    )
    expect(screen.getByText('团队任务')).toBeInTheDocument()
  })

  it('3. FactTable 数字 0 显示「0」，仅 null/undefined/空串显示「未知」', () => {
    render(
      <FactTable
        facts={[
          { label: '计数', value: 0 },
          { label: '空串', value: '' },
          { label: '空值', value: null },
          { label: '未定义', value: undefined },
        ]}
      />,
    )
    expect(screen.getByText('0')).toBeInTheDocument()
    expect(screen.getAllByText('未知')).toHaveLength(3)
  })

  it('4. CaseInspector 最近沟通无时间戳时显示发言人 +「时间未知」，无轮次才显示「暂无沟通」', () => {
    render(
      <UiProvider>
        <CaseInspector project={baseProject} caseItem={baseProject.cases[0]} />
      </UiProvider>,
    )
    expect(screen.getByText('经理 · 时间未知')).toBeInTheDocument()
    cleanup()

    render(
      <UiProvider>
        <CaseInspector project={baseProject} caseItem={baseProject.cases[1]} />
      </UiProvider>,
    )
    expect(screen.getByText('暂无沟通')).toBeInTheDocument()
  })

  it('5. 全应用统一使用「待办」，左栏项目空间徽标与待办总数一致（含任务与任务书）', async () => {
    const { bridge } = createDemoBridge()
    window.history.replaceState({}, '', '/')
    window.go = { main: { Desktop: { CallMVP: (raw: string) => bridge.CallMVP!(raw) } } }

    const { container } = render(
      <UiProvider>
        <ShellApp />
      </UiProvider>,
    )
    const topBar = container.querySelector('.cw-shell__top') as HTMLElement
    expect(await within(topBar).findByRole('button', { name: '待办 5' })).toBeInTheDocument()

    const footBar = container.querySelector('.cw-shell__foot') as HTMLElement
    expect(within(footBar).getByText('待办 5')).toBeInTheDocument()

    const navProjects = screen.getByRole('button', { name: /项目空间/ })
    expect(navProjects.textContent).toBe('项目空间5')

    expect(screen.getByRole('table', { name: '待办' })).toBeInTheDocument()
    expect(screen.queryByText('等你处理')).toBeNull()
    expect(screen.queryByText('待你处理')).toBeNull()
    cleanup()

    // LeftNav standalone check with baseProject (case-1 discussing + case-empty 等你发起沟通 + t-wait + t-fail + t-deliv + t-queue = 6)
    render(<LeftNav activePage="home" onPageChange={() => {}} project={baseProject} />)
    expect(screen.getByRole('button', { name: /项目空间/ }).textContent).toBe('项目空间6')
  })

  it('6. 近 7 天任务事件读数为「当前进行中 N」「当前失败 N」，空状态隐藏图例', () => {
    render(
      <UiProvider>
        <HomePage project={baseProject} selection={null} tokenHistory={null} eventReadFailed />
      </UiProvider>,
    )
    // case-1（分工 t-run 在执行）与 case-empty（沟通中）都算进行中
    expect(screen.getByRole('button', { name: '当前进行中 2' })).toBeInTheDocument()
    expect(screen.getByRole('button', { name: '当前失败 1' })).toBeInTheDocument()
    expect(screen.getByText('任务事件未知')).toBeInTheDocument()
    expect(screen.queryByText('签收通过')).toBeNull()
  })

  it('7. 同名任务在首页待办表与项目空间显示任务书副标题；ManagerDesk 版本仅显示 v<n> 或「未知」', () => {
    render(
      <UiProvider>
        <HomePage project={baseProject} selection={null} tokenHistory={null} />
      </UiProvider>,
    )
    const homePending = screen.getByRole('table', { name: '待办' })
    expect(within(homePending).getAllByText('项目说明制作')).toHaveLength(5)
    cleanup()

    render(
      <UiProvider>
        <ProjectsPage project={baseProject} />
      </UiProvider>,
    )
    const waitTable = screen.getByRole('table', { name: '等你签收或处理' })
    expect(within(waitTable).getAllByText('项目说明制作').length).toBe(3)
    cleanup()

    const rows = workRows(baseProject)
    render(
      <UiProvider>
        <ManagerDesk name="项目经理" rows={rows} onSelect={() => {}} orphan={false} snapshot={false} />
      </UiProvider>,
    )
    const deskTable = screen.getByRole('table', { name: '管理岗待办' })
    expect(within(deskTable).getByText('v2')).toBeInTheDocument()
    expect(within(deskTable).queryByText('2c40ea4240da')).toBeNull()
    const queueRow = within(deskTable).getByRole('row', { name: /待派发任务/ })
    expect(within(queueRow).getAllByRole('cell')[4].textContent).toBe('未知')
  })

  it('8. 项目空间中待派发独立成组（非「其他」）且状态图标一致为 waiting', () => {
    render(
      <UiProvider>
        <ProjectsPage project={baseProject} />
      </UiProvider>,
    )
    const dispatchTable = screen.getByRole('table', { name: '待派发' })
    expect(within(dispatchTable).getByText('待派发任务')).toBeInTheDocument()
    expect(within(dispatchTable).getByLabelText('等你')).toBeInTheDocument()
    expect(screen.queryByRole('table', { name: '其他' })).toBeNull()
  })

  it('9. 无障碍：StatusBadge 有文字时图标 aria-hidden；BarChart 使用图例名称作为段标题', () => {
    const { container } = render(<StatusBadge status="running" />)
    const svg = container.querySelector('svg')!
    expect(svg).toHaveAttribute('aria-hidden', 'true')
    expect(svg).not.toHaveAttribute('aria-label')
    expect(screen.getByText('在做')).toBeInTheDocument()
    cleanup()

    const { container: chartContainer } = render(
      <UiProvider>
        <BarChart
          variant="stacked"
          data={[{ label: '12-05', value: [2, 1, 0, 0] }]}
          seriesLabels={['交付', '签收通过', '退回', '失败']}
        />
      </UiProvider>,
    )
    const titles = Array.from(chartContainer.querySelectorAll('rect title'), (el) => el.textContent)
    expect(titles).toEqual([
      '12-05 - 交付: 2',
      '12-05 - 签收通过: 1',
      '12-05 - 退回: 0',
      '12-05 - 失败: 0',
    ])
  })

  it('10. usage trend 7 天按从旧到新排序，当天按 00:00..23:00 排序', () => {
    const history: TokenUsageHistory = {
      tz: 'Asia/Taipei',
      granularity: 'hour',
      from: '2026-11-29T00:00:00+08:00',
      to: '2026-12-05T23:59:59+08:00',
      coverage: { status: 'complete', missing_fields: [], undated_sessions: 0, cache_write_unreported_channels: [] },
      buckets: [
        {
          start: '2026-12-05T10:00:00Z',
          channel_id: 'c1',
          model: 'gpt-5',
          requests: 1,
          fresh_input: 50000,
          output: 30000,
          cache_write: 0,
          cache_read: 0,
          input_semantics: 'excludes_cache',
          output_includes_reasoning: false,
          estimated: false,
        },
      ],
    }

    expect(trend(history, '7d', null).map((p) => p.label)).toEqual([
      '11-29',
      '11-30',
      '12-01',
      '12-02',
      '12-03',
      '12-04',
      '12-05',
    ])
    expect(trend(history, 'today', null).map((p) => p.label)).toEqual([
      '00:00', '01:00', '02:00', '03:00', '04:00', '05:00',
      '06:00', '07:00', '08:00', '09:00', '10:00', '11:00',
      '12:00', '13:00', '14:00', '15:00', '16:00', '17:00',
      '18:00', '19:00', '20:00', '21:00', '22:00', '23:00',
    ])
  })

  it('11. UsageOverview BarChart 使用紧凑格式化器，y 轴刻度为 80K..0', () => {
    const history: TokenUsageHistory = {
      tz: 'Asia/Taipei',
      granularity: 'hour',
      from: '2026-11-29T00:00:00+08:00',
      to: '2026-12-05T23:59:59+08:00',
      coverage: { status: 'complete', missing_fields: [], undated_sessions: 0, cache_write_unreported_channels: [] },
      buckets: [
        {
          start: '2026-12-05T10:00:00Z',
          channel_id: 'c1',
          model: 'gpt-5',
          requests: 1,
          fresh_input: 50000,
          output: 30000,
          cache_write: 0,
          cache_read: 0,
          input_semantics: 'excludes_cache',
          output_includes_reasoning: false,
          estimated: false,
        },
      ],
    }

    const { container } = render(
      <UiProvider>
        <UsageOverview variant="card" history={history} channels={[{ id: 'c1', name: 'Codex' }]} />
      </UiProvider>,
    )
    const ticks = Array.from(container.querySelectorAll('text[text-anchor="end"]'), (el) => el.textContent)
    expect(ticks).toEqual(['80K', '60K', '40K', '20K', '0'])
    const barTitles = Array.from(container.querySelectorAll('rect title'), (el) => el.textContent)
    expect(barTitles).toEqual(['12-05 · Codex: 80K · 总计: 80K'])
  })

  it('12. UsageOverview / Home(?data=snapshot&preview=tokens) 不触发 React 布尔属性空字符串警告', () => {
    const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => {})
    window.history.replaceState({}, '', '?data=snapshot&preview=tokens')

    render(
      <UiProvider>
        <ShellApp />
      </UiProvider>,
    )

    const boolWarnings = errorSpy.mock.calls.filter((args) =>
      args.some((a) => typeof a === 'string' && a.includes('Received an empty string for a boolean attribute')),
    )
    expect(boolWarnings).toEqual([])
  })
})

import { cleanup, render, screen, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, expect, it } from 'vitest'
import { UiProvider } from '../src/ui'
import { ShellApp } from '../src/shell/ShellApp'
import { UsagePage } from '../src/shell/UsagePage'
import { SettingsPage } from '../src/shell/SettingsPage'
import { createDemoBridge } from '../src/shell/dev/demoBridge'
import { createFixtureBridge } from '../src/shell/dev/fixtureBridge'
import type { MachineQuotaTool, TokenUsageHistory } from '../src/features/types'

afterEach(() => {
  cleanup()
  delete window.go
})

function openShell(call?: (raw: string) => Promise<string>) {
  if (call) window.go = { main: { Desktop: { CallMVP: call } } }
  render(<UiProvider><ShellApp /></UiProvider>)
}

it('空项目列表结束加载，保留本机来源并提供新建项目入口', async () => {
  const { bridge, state } = createDemoBridge()
  state.projects.length = 0
  openShell(raw => bridge.CallMVP!(raw))
  expect(screen.getByRole('button', { name: /加载中/ })).toBeVisible()
  expect(await screen.findByRole('button', { name: '新建项目' })).toBeEnabled()
  expect(screen.getByRole('button', { name: /本机还没有项目/ })).toBeVisible()
  expect(screen.getByText('创建项目并绑定本机工作目录后即可组建团队与派发任务')).toBeVisible()
  expect(screen.queryByRole('link', { name: '去旧工作台创建项目' })).toBeNull()
  expect(screen.getByText('无待办')).toBeVisible()
  expect(screen.getByText(/数据来源: 本机/)).toBeVisible()
  expect(screen.queryByText('加载中')).toBeNull()
  expect(screen.queryByText('未连接桌面宿主')).toBeNull()
})

it('宿主读取失败显示原始错误', async () => {
  openShell(async () => { throw new Error('读取工作区时权限不足') })
  expect(await screen.findByRole('alert')).toHaveTextContent('读取工作区时权限不足')
  expect(screen.getByRole('button', { name: /读取失败/ })).toBeVisible()
  expect(screen.queryByText('未连接桌面宿主')).toBeNull()
  expect(screen.queryByText('无待办')).toBeNull()
})

it('无宿主保留原提示', () => {
  openShell()
  expect(screen.getByTitle('未连接桌面宿主')).toBeVisible()
  expect(screen.getByText('在 Crew 桌面窗口中运行才能读取本机项目。')).toBeVisible()
  expect(screen.queryByRole('link', { name: /创建项目/ })).toBeNull()
})

it('正常读取后顶栏和首页显示项目数据', async () => {
  const { bridge } = createDemoBridge()
  openShell(raw => bridge.CallMVP!(raw))
  expect(await screen.findByRole('button', { name: /演示项目/ })).toBeVisible()
  expect(document.querySelector('.cw-shell__home-dashboard')).toHaveTextContent('待办')
})

it('零项目 + 无数据时显示紧凑提示条与如实的未知/空状态', async () => {
  const { bridge, state } = createDemoBridge()
  state.projects.length = 0
  openShell(raw => bridge.CallMVP!(raw))
  expect(await screen.findByRole('button', { name: '新建项目' })).toBeEnabled()
  expect(document.querySelector('.cw-shell__empty-project-banner')).toBeInTheDocument()
  expect(screen.getByText('暂无本机用量采样')).toBeVisible()
  expect(screen.getByText('额度预警')).toBeVisible()
  expect(screen.getByText('暂无预警')).toBeVisible()
  expect(screen.getByText('样本不足，未推算')).toBeVisible()
  // 项目相关块不显示
  expect(screen.queryByText('智能体健康')).toBeNull()
  expect(screen.queryByText('任务总数')).toBeNull()
  expect(screen.queryByText('进行中的任务')).toBeNull()
  expect(screen.queryByText('近 7 天任务事件')).toBeNull()
  expect(screen.queryByText('近 7 天动态')).toBeNull()
})

it('零项目 + 有 token 历史与机器级额度时首页、底栏及各页面正常显示机器级数据', async () => {
  const user = userEvent.setup()
  const now = new Date()
  const todayStr = now.toISOString().slice(0, 10)
  const tenMinsAgo = new Date(now.getTime() - 10 * 60 * 1000).toISOString()
  const fortyMinsAgo = new Date(now.getTime() - 40 * 60 * 1000).toISOString()
  const inThreeHours = new Date(now.getTime() + 3 * 60 * 60 * 1000).toISOString()

  const tokenHistory: TokenUsageHistory = {
    tz: 'UTC',
    from: `${todayStr}T00:00:00Z`,
    to: `${todayStr}T23:59:59Z`,
    granularity: 'hour',
    buckets: [
      {
        start: `${todayStr}T08:00:00Z`,
        channel_id: 'claude',
        model: 'claude-sonnet-4-5',
        requests: 10,
        fresh_input: 1000,
        cache_read: 2000,
        cache_write: 100,
        output: 500,
        input_semantics: 'excludes_cache',
        output_includes_reasoning: null,
        estimated: false,
      },
      {
        start: `${todayStr}T08:00:00Z`,
        channel_id: 'codex',
        model: 'gpt-5',
        requests: 5,
        fresh_input: 800,
        cache_read: 0,
        cache_write: 0,
        output: 400,
        input_semantics: 'excludes_cache',
        output_includes_reasoning: null,
        estimated: false,
      },
    ],
    coverage: {
      status: 'complete',
      undated_sessions: 0,
      missing_fields: [],
      cache_write_unreported_channels: [],
    },
  }

  const machineQuotaTools: MachineQuotaTool[] = [
    {
      channel_id: 'claude',
      detected: true,
      detection: 'credential_file',
      settings: { web_read_enabled: true, disabled_reason: null },
      readings: [
        {
          channel_id: 'claude',
          source: 'web',
          window: 'five_hour',
          label: 'Five hours',
          remaining_fraction: 0.2,
          sampled_at: tenMinsAgo,
          reset_time: inThreeHours,
        },
      ],
      channel_sample_state: [
        {
          source: 'web',
          latest_attempt_at: tenMinsAgo,
          last_success_at: tenMinsAgo,
          last_error_code: null,
          last_error_at: null,
        },
      ],
    },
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
          remaining_fraction: 0.68,
          sampled_at: tenMinsAgo,
          reset_time: inThreeHours,
        },
      ],
      channel_sample_state: [
        {
          source: 'web',
          latest_attempt_at: tenMinsAgo,
          last_success_at: tenMinsAgo,
          last_error_code: null,
          last_error_at: null,
        },
      ],
    },
    {
      channel_id: 'antigravity',
      detected: true,
      detection: 'cli',
      settings: { web_read_enabled: true, disabled_reason: null },
      readings: [],
      channel_sample_state: [],
    },
  ]

  const { bridge } = createFixtureBridge({
    projects: [],
    tokenHistory,
    machineQuotaTools,
    quotaHistoryByChannel: {
      claude: [
        {
          channel_id: 'claude',
          source: 'web',
          window: 'five_hour',
          label: 'Five hours',
          remaining_fraction: 0.7,
          sampled_at: fortyMinsAgo,
          reset_time: inThreeHours,
        },
        {
          channel_id: 'claude',
          source: 'web',
          window: 'five_hour',
          label: 'Five hours',
          remaining_fraction: 0.2,
          sampled_at: tenMinsAgo,
          reset_time: inThreeHours,
        },
      ],
    },
  })

  openShell(raw => bridge.CallMVP!(raw))

  // 紧凑提示条
  expect(await screen.findByRole('button', { name: '新建项目' })).toBeEnabled()
  expect(document.querySelector('.cw-shell__empty-project-banner')).toBeInTheDocument()

  // 首页渲染 token 消耗卡与额度预警卡
  const tokenSection = await screen.findByRole('region', { name: 'token 消耗' })
  expect(within(tokenSection).getByRole('button', { name: '查看明细' })).toBeVisible()
  expect(within(tokenSection).getByRole('button', { name: 'Claude' })).toBeVisible()
  expect(within(tokenSection).getByRole('button', { name: 'Codex' })).toBeVisible()

  expect(await screen.findByText('额度预警')).toBeVisible()
  expect(await screen.findByText(/Claude · 5 小时/)).toBeVisible()

  // 项目相关块不显示
  expect(screen.queryByText('智能体健康')).toBeNull()
  expect(screen.queryByText('任务总数')).toBeNull()

  // 底栏显示 Claude/Codex/Antigravity 读数、运行中、数据来源
  const footBar = document.querySelector('.cw-shell__foot') as HTMLElement
  expect(await within(footBar).findByText('Claude 20%')).toBeVisible()
  expect(within(footBar).getByText('Codex 68%')).toBeVisible()
  expect(within(footBar).getByText('Antigravity 未采样')).toBeVisible()
  expect(within(footBar).getByText('运行中 0')).toBeVisible()
  expect(within(footBar).getByText('数据来源: 本机')).toBeVisible()

  // 点击「查看明细」打开用量页
  await user.click(within(tokenSection).getByRole('button', { name: '查看明细' }))
  expect(await screen.findByRole('heading', { name: '用量' })).toBeVisible()
  expect(screen.getByText('本机全部用量')).toBeVisible()

  // 导航到员工、团队、项目空间、设置页，均不报错且无「未连接桌面宿主」
  await user.click(screen.getByRole('button', { name: '员工' }))
  expect(await screen.findByRole('heading', { name: '员工' })).toBeVisible()
  expect(screen.queryByText('未连接桌面宿主')).toBeNull()

  await user.click(screen.getByRole('button', { name: '团队' }))
  expect(await screen.findByRole('heading', { name: '团队' })).toBeVisible()
  expect(screen.queryByText('未连接桌面宿主')).toBeNull()

  await user.click(screen.getByRole('button', { name: '项目空间' }))
  expect(await screen.findByRole('heading', { name: '项目空间' })).toBeVisible()
  expect(screen.queryByText('未连接桌面宿主')).toBeNull()

  await user.click(screen.getByRole('button', { name: '更多功能' }))
  await user.click(await screen.findByRole('menuitem', { name: '设置' }))
  expect(await screen.findByRole('heading', { name: '设置' })).toBeVisible()
  expect(screen.getByText('本机工具额度采集')).toBeVisible()
})

it('UsagePage 与 SettingsPage 在零项目时直接渲染不抛错', () => {
  render(
    <UiProvider>
      <UsagePage history={null} channels={[]} machineQuotaTools={[]} />
      <SettingsPage
        channels={[]}
        quotaByChannel={{}}
        onUpdateQuotaSettings={async () => { throw new Error('unused') }}
        onRefreshQuota={async () => null}
        machineQuotaTools={[]}
      />
    </UiProvider>,
  )
  expect(screen.getByRole('heading', { name: '用量' })).toBeVisible()
  expect(screen.getByRole('heading', { name: '设置' })).toBeVisible()
  expect(screen.getByText('未配置渠道')).toBeVisible()
})

import { BarChart, ChartLegend, ChartPanel, QuotaBar, StatCard, Panel, DataTable, StatusBadge, StatusSquare, ActivityTime, EmptyState } from '@/ui'
import type { TaskEventPage, TokenUsagePage } from '@/features/types'
import type { SnapProject } from '@/frame/chrome'
import { eventLegend, quotaRow, snapshotWeeklyEvents, weeklyEvents, tokenUsageView } from './dashboardData'
import { latestOf, executionAt, employeeOf } from '@/frame/overview'
import type { Selection } from './ShellApp'
import { deskAgenda, workRows } from './deskData'
import { deriveEmployeeStatus } from './employeeStatus'

import { abbreviateLabel } from '@/ui/charts/fitCenterLabel'

function compactTokens(value: number) {
  return abbreviateLabel(String(value))
}

function tokenCell(value: number | null, missing: string[] = []) {
  const exact = value === null ? '—' : String(value)
  const title = missing.length ? `缺${missing.join('、')}分项 · ${exact}` : exact
  return <span title={title}>{value === null ? '—' : compactTokens(value)}{missing.length > 0 && '*'}</span>
}

interface HomePageProps {
  eventPage?: TaskEventPage
  eventReadFailed?: boolean
  tokenPage: TokenUsagePage | null
  tokenPreview?: boolean
  now?: Date
  project?: SnapProject
  selection: Selection
  onSelectTask?: (taskId: string) => void
  onPending?: (kind: 'case' | 'task', id: string) => void
  onSelectCase?: (caseId: string) => void
  onSelectEmployee?: (employeeId: string) => void
  onSelectChannel?: (channelId: string) => void
  onNavigate?: (page: 'employees' | 'team' | 'projects') => void
}

export function HomePage({
  project,
  selection,
  tokenPage,
  tokenPreview,
  eventPage,
  eventReadFailed,
  onSelectTask,
  onPending,
  now = new Date(),
  onNavigate,
}: HomePageProps) {
  if (!project) {
    return (
      <div className="cw-shell__page-content">
        <EmptyState
          title="未连接桌面宿主"
          message="在 Crew 桌面窗口中运行才能读取本机项目。"
        />
      </div>
    )
  }

  const agenda = deskAgenda(project)
  const employees = project.employees?.filter((e) => e.enabled) ?? []
  const channels = project.channels ?? []

  // 当前项目读数
  const stats = {
    pending: agenda.total,
    reply: agenda.groups.find((g) => g.kind === 'reply')?.items.length ?? 0,
    dispatch: agenda.groups.find((g) => g.kind === 'dispatch')?.items.length ?? 0,
    failed: agenda.groups.find((g) => g.kind === 'failed')?.items.length ?? 0,
    review: agenda.groups.find((g) => g.kind === 'review')?.items.length ?? 0,
    totalTasks: project.tasks.length,
    running: project.tasks.filter((t) => t.state === 'starting' || t.state === 'running').length,
    completed: project.tasks.filter((t) => t.state === 'accepted').length,
    failedTasks: project.tasks.filter((t) => t.state === 'stopped' || t.state === 'failed').length,
    channelCount: channels.length,
  }

  const available = employees.filter(emp => ['running', 'done'].includes(deriveEmployeeStatus(emp, project).status))
  const healthValue = employees.length ? `${available.length} / ${employees.length}` : '未知'
  const healthSubtitle = employees.length ? '可用 / 总数' : '未配置员工'
  const quotas = channels.map(channel => quotaRow(channel, now))
  const low = quotas.filter(row => row.window && row.window.pct <= 40).length
  const unsampled = quotas.filter(row => row.status === 'unsampled').length
  const tokens = tokenUsageView(tokenPage, channels, tokenPreview && tokenPage ? new Date(Date.parse(tokenPage.to) - 1) : now)
  // Keep the chart on the fetched calendar window if a refresh fails across midnight.
  const historyDay = eventPage ? new Date(Date.parse(eventPage.coverage.to) - 1) : now
  const weekly = eventPage ? weeklyEvents(eventPage.events, historyDay, eventPage.tz, eventPage.coverage.status)
    : eventReadFailed ? { data: [], activity: [] } : snapshotWeeklyEvents(project.tasks, now)
  const unknownHistory = eventReadFailed || (eventPage && eventPage.coverage.status !== 'complete')
  const pendingSubtitle = `待回复 ${stats.reply} · 待派发 ${stats.dispatch} · 失败 ${stats.failed} · 待签收 ${stats.review}`

  // 进行中的任务
  const runningTasks = project.tasks.filter(
    (t) => t.state === 'starting' || t.state === 'running'
  ).slice(0, 6)

  // 等你处理（取前 6 条）
  const pendingItems = agenda.groups.flatMap((g) => g.items).slice(0, 6)
  const KIND_LABEL: Record<string, string> = { reply: '待回复', dispatch: '待派发', failed: '失败', review: '待签收' }

  const syncTime: string | null = null

  const rows = workRows(project)
  function openPending(item?: typeof agenda.next) {
    if (item) onPending?.(item.targetType, item.targetId)
  }

  return (
    <div className="cw-shell__page-content">
      <div className="cw-shell__home-dashboard">
        <div className="cw-shell__home-header">
          <div>
            <h1 className="cw-shell__home-h1">首页</h1>
            {syncTime && <div className="cw-shell__home-timestamp">更新于 {syncTime}</div>}
          </div>
        </div>

        <div className="cw-shell__home-summary">
          <div className="cw-shell__home-stats-grid">
            <div className="cw-shell__pending-stat" title={pendingSubtitle}>
              <StatCard label="等你处理" value={stats.pending} subtitle={pendingSubtitle}
                onClick={agenda.next ? () => openPending(agenda.next) : undefined} />
            </div>
            <StatCard label="智能体健康" value={healthValue} subtitle={healthSubtitle}
              onClick={() => onNavigate?.('employees')} />
            <StatCard label="任务总数" value={stats.totalTasks}
              subtitle={`完成 ${stats.completed} · 失败 ${stats.failedTasks}`}
              onClick={() => onNavigate?.('projects')} />
            <StatCard label="待签收" value={stats.review}
              subtitle={stats.review > 0 ? '需核验' : '无'} onClick={() => openPending(agenda.groups.find(g => g.kind === 'review')?.items[0])} />
          </div>
          <section aria-label="token 消耗" className="cw-shell__token-card">
            <ChartPanel title="token 消耗" actions={<div className="cw-shell__token-head">
              <span>近 7 天</span>
              <strong title={tokens.total?.toString()}>{tokens.total === null ? '未知' : compactTokens(tokens.total)}</strong>
              {tokenPreview && <small>预览数据</small>}
            </div>}>
              {tokens.total === null ? <div className="cw-shell__token-note">暂无 Crew 员工用量采样</div> : <>
                <BarChart data={tokens.days} formatValue={compactTokens} variant="stacked" height={128} />
                <ChartLegend items={tokens.series} />
                <div className="cw-shell__token-table">
                  <DataTable items={tokens.models.slice(0, 5)} getRowId={row => row.key} aria-label="模型用量"
                    columns={[
                      { header: '模型', width: 'minmax(0, 1fr)', render: row =>
                        <span title={`${row.model} · ${row.channel}`}>{row.model}<small> · {row.channel}</small></span> },
                      { header: '输入', render: row => tokenCell(row.input), align: 'right', width: '44px' },
                      { header: '输出', render: row => tokenCell(row.output), align: 'right', width: '44px' },
                      { header: '缓存', render: row => tokenCell(row.cache), align: 'right', width: '44px' },
                      { header: '合计', render: row => tokenCell(row.total, row.missing), align: 'right', width: '50px' },
                    ]} />
                </div>
                {tokens.models.length > 5 && <small>另有 {tokens.models.length - 5} 个模型</small>}
              </>}
              {tokens.notes.length > 0 && <div className="cw-shell__token-note">{tokens.notes.join(' · ')}</div>}
            </ChartPanel>
          </section>
        </div>

        {/* 数据面板区（12 栅格：第一排 7+5，第二排 7+5）*/}
        <div className="cw-shell__home-panels">
          <Panel title="等你处理" className="cw-shell__home-panel-span-7"
            headerAction={agenda.total > 6 && (
              <button type="button" className="cw-shell__home-panel-link"
                onClick={() => onNavigate?.('projects')}>查看全部 {agenda.total} 件</button>
            )}>
            {pendingItems.length === 0 ? (
              <div className="cw-shell__home-empty-panel">现在没有需要你处理的事</div>
            ) : (
              <DataTable items={pendingItems}
                columns={[
                  { header: '对象', render: (item) => <span title={item.title}>{item.title}</span>, width: 'minmax(0, 1fr)' },
                  { header: '类型', render: (item) => KIND_LABEL[item.kind] ?? item.kind, width: '64px' },
                  { header: '状态', render: (item) => {
                      const statusMap: Record<string, 'running' | 'waiting' | 'done' | 'failed' | 'unknown'> = {
                        reply: 'waiting', dispatch: 'waiting', failed: 'failed', review: 'waiting' }
                      return <StatusBadge status={statusMap[item.kind] || 'unknown'} />
                    }, width: '60px', align: 'center' as const },
                  { header: '负责人', render: item => rows.find(row => row.id === item.targetId && row.kind === item.targetType)?.employee ?? '未知', width: '72px' },
                  { header: '时间', render: (item) => item.at ? <ActivityTime value={item.at} /> : '未知',
                    width: '88px', align: 'right' as const },
                ]}
                getRowId={(item) => item.targetId}
                selectedId={selection?.kind === 'task' ? selection.id
                  : selection?.kind === 'case' ? selection.id : undefined}
                onRowClick={openPending}
                aria-label="等你处理" />
            )}
          </Panel>

          <Panel title="额度预警" className="cw-shell__home-panel-span-5"
            headerAction={<span>渠道 {stats.channelCount} · 低额度 {low} · 未采样 {unsampled}</span>}>
            {quotas.length === 0 && <div className="cw-shell__home-empty-panel">未配置渠道</div>}
            {quotas.map(({ channel, window, description, status }) => (
              <div key={channel.id} className="cw-shell__quota-row" title={description}>
                <QuotaBar label={channel.name} value={window ? window.pct / 100 : null}
                  emptyLabel={description} showPercentage threshold={{ warning: 0.4, danger: 0.2 }} />
                <small>{window && `${window.label} · 重置 ${window.reset ?? '未知'} · `}
                  采样时间 {status === 'unsampled' ? '未知' : <ActivityTime value={channel.quota?.sampled_at ?? null} />}</small>
              </div>
            ))}
          </Panel>

          <Panel title="进行中的任务" className="cw-shell__home-panel-span-7">
            {runningTasks.length === 0 ? (
              <div className="cw-shell__home-empty-panel">现在没有执行中的任务</div>
            ) : (
              <DataTable items={runningTasks}
                columns={[
                  { header: '任务', render: (item) => item.title, width: '1fr' },
                  { header: '执行员工', render: (item) => {
                      const latest = latestOf(item)
                      const employee = latest ? employeeOf(project, latest.employeeId) : undefined
                      return employee ? (
                        <div style={{ display: 'flex', alignItems: 'center', gap: '8px' }}>
                          <StatusSquare employeeId={employee.id} employeeName={employee.name}
                            status="running" size={16} />
                          <span>{employee.name}</span>
                        </div>
                      ) : '未知'
                    }, width: '140px' },
                  { header: '开始时间', render: (item) => {
                      const latest = latestOf(item)
                      const at = executionAt(latest)
                      return at ? <ActivityTime value={at} /> : '未知'
                    }, width: '100px', align: 'right' as const },
                ]}
                getRowId={(item) => item.id}
                selectedId={selection?.kind === 'task' ? selection.id : undefined}
                onRowClick={(item) => {
                  onSelectTask?.(item.id)
                  onNavigate?.('projects')
                }}
                aria-label="进行中的任务" />
            )}
          </Panel>

          <section aria-label="近 7 天任务事件" className="cw-shell__home-panel-span-5">
            <Panel title="近 7 天任务事件" headerAction={<div className="cw-shell__chart-readings">
              {eventReadFailed && <small>{eventPage ? '刷新失败，显示上次事件记录' : '任务事件历史读取失败'}</small>}
              {!!eventPage?.coverage.undated_results && <small>另有 {eventPage.coverage.undated_results} 条结果缺时间</small>}
              <button onClick={() => onNavigate?.('projects')}>进行中 {stats.running}</button>
              <button onClick={() => {
                const failed = agenda.groups.find(g => g.kind === 'failed')?.items[0]
                if (failed) openPending(failed)
                else onNavigate?.('projects')
              }}>失败 {stats.failedTasks}</button>
            </div>}>
              <div className="cw-shell__event-chart">
                <BarChart data={weekly.data} variant="stacked" height={136} emptyLabel={unknownHistory ? '任务事件未知' : '近 7 天没有任务事件'} />
                <ChartLegend items={eventLegend} />
              </div>
            </Panel>
          </section>

          <Panel title="近 7 天动态" className="cw-shell__home-panel-span-12">
            {weekly.activity.length ? weekly.activity.slice(0, 6).map((event, index) =>
              <div key={index} className="cw-shell__activity-row">
                <span>{event.label}</span><span title={event.title}>{event.title}</span><ActivityTime value={event.at} />
              </div>) : <div className="cw-shell__home-empty-panel">{unknownHistory ? '执行记录未知' : '近 7 天没有执行记录'}</div>}
          </Panel>
        </div>
      </div>
    </div>
  )
}

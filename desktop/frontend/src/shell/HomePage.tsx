import { useState } from 'react'
import { BarChart, Button, ChannelIcon, channelShortName, ChartLegend, formatCompactCount, QuotaBar, StatCard, Panel, DataTable, StatusSquare, ActivityTime, EmptyState } from '@/ui'
import { UsageOverview } from '@/ui/usage/UsageOverview'
import type {
  MachineQuotaTool,
  OnboardingStatus,
  QuotaHistoryResult,
  QuotaStatusResult,
  TaskEventPage,
  TokenUsageHistory,
} from '@/features/types'
import { OnboardingBanner } from './OnboardingBanner'
import { evaluateMachineQuotaAlerts } from '@/features/quotaAlerts'
import type { SnapProject } from '@/frame/chrome'
import { eventLegend, snapshotWeeklyEvents, weeklyEvents } from './dashboardData'
import { createdCases, homeWork } from './homeWork'
import type { Selection } from './ShellApp'
import { deskAgenda, workRows } from './deskData'
import { deriveEmployeeStatus } from './employeeStatus'
import { HandlingPopover } from './HandlingPopover'
import type { HandlingContext } from './ProjectsPage'

interface HomePageProps {
  eventPage?: TaskEventPage
  eventReadFailed?: boolean
  tokenHistory: TokenUsageHistory | null
  tokenPreview?: boolean
  quotaByChannel?: Record<string, QuotaStatusResult | null>
  machineQuotaTools?: MachineQuotaTool[]
  machineQuotaHistoryByChannel?: Record<string, QuotaHistoryResult | null>
  now?: Date
  project?: SnapProject
  emptyProject?: boolean
  selection: Selection
  onSelectTask?: (taskId: string) => void
  onPending?: (kind: 'case' | 'task', id: string) => void
  onSelectCase?: (caseId: string) => void
  onSelectEmployee?: (employeeId: string) => void
  onSelectChannel?: (channelId: string) => void
  onNavigate?: (page: 'employees' | 'team' | 'projects' | 'usage' | 'settings') => void
  onGoChannels?: () => void
  onCreateProject?: () => void
  onCreateEmployee?: () => void
  onboarding?: OnboardingStatus | null
  vacantCount?: number
  canWrite?: boolean
  handling?: HandlingContext
  confirmed?: Record<string, string>
  onHandled?: (targetKey: string, message: string) => void
}

export function HomePage({
  project,
  emptyProject,
  selection,
  tokenHistory,
  tokenPreview,
  machineQuotaTools,
  machineQuotaHistoryByChannel,
  eventPage,
  eventReadFailed,
  onSelectTask,
  onPending,
  now = new Date(),
  onNavigate,
  onGoChannels,
  onCreateProject,
  onCreateEmployee,
  onboarding,
  vacantCount = 7,
  canWrite = true,
  handling,
  confirmed,
  onHandled,
}: HomePageProps) {
  const [openKey, setOpenKey] = useState<string | null>(null)
  if (!project && !emptyProject) {
    return (
      <div className="cw-shell__page-content">
        <EmptyState
          title="未连接桌面宿主"
          message="在 Crew 桌面窗口中运行才能读取本机项目。"
        />
      </div>
    )
  }

  const alertSummary = evaluateMachineQuotaAlerts(
    machineQuotaTools ?? [],
    machineQuotaHistoryByChannel ?? {},
    now,
  )
  const hasTokenData = !!tokenHistory && tokenHistory.buckets.length > 0
  const channels = project?.channels ?? []
  const syncTime: string | null = null

  const tokenCard = (
    <section aria-label="token 消耗" className="cw-shell__token-card">
      <Panel
        title={hasTokenData ? 'token 消耗' : undefined}
        headerAction={tokenPreview ? <small className="cw-shell__preview-badge">预览数据</small> : undefined}
      >
        <UsageOverview
          variant="card"
          history={tokenHistory}
          channels={channels}
          onOpenDetails={() => onNavigate?.('usage')}
        />
      </Panel>
    </section>
  )

  const quotaAlertPanel = (
    <Panel
      title="额度预警"
      className={project ? 'cw-shell__home-panel-span-5' : 'cw-shell__home-panel-span-12'}
      headerAction={
        alertSummary.alerts.length > 0 ? (
          <span>预警 {formatCompactCount(alertSummary.alerts.length)}</span>
        ) : undefined
      }
    >
      {alertSummary.alerts.length === 0 ? (
        <div className="cw-shell__home-empty-panel">
          <div>暂无预警</div>
          <small className="cw-shell__quota-alert-summary">{alertSummary.emptySummary}</small>
        </div>
      ) : (
        alertSummary.alerts.map((alert) => {
          const pct = Math.max(0, Math.min(100, Math.round((alert.remainingPct ?? 0) * 10) / 10))
          const shortName = channelShortName({ id: alert.channelId, provider: alert.channelId })
          const label = `${shortName} · ${alert.windowLabel}`
          return (
            <div
              key={`${alert.channelId}:${alert.windowKey}`}
              className="cw-shell__quota-row"
              title={alert.detailText ?? label}
            >
              <QuotaBar
                label={label}
                labelTitle={label}
                labelIcon={<ChannelIcon id={alert.channelId} provider={alert.channelId} size={14} />}
                value={pct / 100}
                showPercentage
                threshold={{ warning: 0.4, danger: 0.1 }}
              />
              <div className="cw-shell__quota-alert-meta">
                <small>{alert.detailText}</small>
                {alert.alsoLow && (
                  <span className="cw-shell__quota-low-badge">低额度</span>
                )}
              </div>
            </div>
          )
        })
      )}
    </Panel>
  )

  if (!project) {
    return (
      <div className="cw-shell__page-content">
        <div className="cw-shell__home-dashboard">
          <div className="cw-shell__home-header">
            <div>
              <h1 className="cw-shell__home-h1">首页</h1>
            </div>
          </div>

          <OnboardingBanner
            onboarding={onboarding}
            vacantCount={vacantCount}
            onGoChannels={() => (onGoChannels ? onGoChannels() : onNavigate?.('settings'))}
            onCreateEmployee={() => onCreateEmployee?.()}
            onGoTeam={() => onNavigate?.('team')}
          />

          <div className="cw-shell__empty-project-banner" role="status">
            <div className="cw-shell__empty-project-banner-text">
              <strong>本机还没有项目</strong>
              <span>创建项目并绑定本机工作目录后即可在项目内建任务</span>
            </div>
            <Button
              variant="primary"
              size="sm"
              disabled={!canWrite}
              title={!canWrite ? '只读预览模式，无法修改' : undefined}
              onClick={onCreateProject}
            >
              新建项目
            </Button>
          </div>

          <div className="cw-shell__home-summary">
            {tokenCard}
          </div>

          <div className="cw-shell__home-panels">
            {quotaAlertPanel}
          </div>
        </div>
      </div>
    )
  }

  const agenda = deskAgenda(project)
  const work = homeWork(project)
  const employees = project.employees ?? []

  // 当前项目读数
  const stats = {
    pending: agenda.total,
    reply: agenda.groups.find((g) => g.kind === 'reply')?.items.length ?? 0,
    dispatch: agenda.groups.find((g) => g.kind === 'dispatch')?.items.length ?? 0,
    failed: agenda.groups.find((g) => g.kind === 'failed')?.items.length ?? 0,
    review: agenda.groups.find((g) => g.kind === 'review')?.items.length ?? 0,
    totalTasks: work.total,
    running: work.running,
    completed: work.completed,
    failedTasks: work.failed,
    channelCount: channels.length,
  }

  const available = employees.filter(
    (emp) =>
      emp.enabled &&
      channels.find((c) => c.id === emp.channelId)?.enabled !== false &&
      ['running', 'done', 'idle', 'waiting'].includes(deriveEmployeeStatus(emp, project).status),
  )
  const healthValue = employees.length ? `${formatCompactCount(available.length)} / ${formatCompactCount(employees.length)}` : '未知'
  const healthSubtitle = employees.length ? '可用 / 总数' : '未配置员工'
  // Keep the chart on the fetched calendar window if a refresh fails across midnight.
  const historyDay = eventPage ? new Date(Date.parse(eventPage.coverage.to) - 1) : now
  const created = createdCases(project)
  const weekly = eventPage ? weeklyEvents(eventPage.events, historyDay, eventPage.tz, eventPage.coverage.status, created)
    : eventReadFailed ? { data: [], activity: [] } : snapshotWeeklyEvents(project.tasks, now, created)
  const unknownHistory = eventReadFailed || (eventPage && eventPage.coverage.status !== 'complete')
  const totalSubtitle = `进行中 ${formatCompactCount(stats.running)} · 完成 ${formatCompactCount(stats.completed)} · 失败 ${formatCompactCount(stats.failedTasks)}`
  const pendingSubtitle = `待回复 ${formatCompactCount(stats.reply)} · 待派发 ${formatCompactCount(stats.dispatch)} · 失败 ${formatCompactCount(stats.failed)} · 待签收 ${formatCompactCount(stats.review)}`

  // 进行中的任务
  const runningTasks = work.runningRows.slice(0, 6)

  // 等你处理（取前 6 条）
  const pendingItems = agenda.groups.flatMap((g) => g.items).slice(0, 6)
  const KIND_LABEL: Record<string, string> = { reply: '待回复', dispatch: '待派发', failed: '失败', review: '待签收' }

  const rows = workRows(project)
  const confirmedList = confirmed ? Object.values(confirmed) : []
  const confirmedBadge = confirmedList[confirmedList.length - 1]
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

        <OnboardingBanner
          onboarding={onboarding}
          vacantCount={vacantCount}
          onGoChannels={() => (onGoChannels ? onGoChannels() : onNavigate?.('settings'))}
          onCreateEmployee={() => onCreateEmployee?.()}
          onGoTeam={() => onNavigate?.('team')}
        />

        <div className="cw-shell__home-summary">
          <div className="cw-shell__home-stats-grid">
            <div className="cw-shell__pending-stat" title={pendingSubtitle}>
              <StatCard label="待办" value={formatCompactCount(stats.pending)} subtitle={pendingSubtitle}
                onClick={agenda.next ? () => openPending(agenda.next) : undefined} />
            </div>
            <StatCard label="智能体健康" value={healthValue} subtitle={healthSubtitle}
              onClick={() => onNavigate?.('employees')} />
            <div className="cw-shell__pending-stat" title={totalSubtitle}>
              <StatCard label="任务总数" value={formatCompactCount(stats.totalTasks)} subtitle={totalSubtitle}
                onClick={() => onNavigate?.('projects')} />
            </div>
            <StatCard label="待签收" value={formatCompactCount(stats.review)}
              subtitle={stats.review > 0 ? '需核验' : '无'} onClick={() => openPending(agenda.groups.find(g => g.kind === 'review')?.items[0])} />
          </div>
          {tokenCard}
        </div>

        {/* 数据面板区（12 栅格：第一排 7+5，第二排 7+5）*/}
        <div className="cw-shell__home-panels">
          <Panel title="待办" className="cw-shell__home-panel-span-7"
            headerAction={<>
              {confirmedBadge && <span role="status" className="cw-shell__handled-badge">{confirmedBadge}</span>}
              {agenda.total > 6 && (
                <button type="button" className="cw-shell__home-panel-link"
                  onClick={() => onNavigate?.('projects')}>查看全部 {formatCompactCount(agenda.total)} 件</button>
              )}
            </>}>
            {pendingItems.length === 0 ? (
              <div className="cw-shell__home-empty-panel">现在没有需要你处理的事</div>
            ) : (
              <DataTable items={pendingItems}
                columns={[
                  {
                    header: '对象',
                    render: (item) => {
                      const caseTitle = rows.find(row => row.id === item.targetId && row.kind === item.targetType)?.caseTitle
                      return (
                        <span title={caseTitle ? `${item.title} · ${caseTitle}` : item.title}>
                          {item.title}
                          {caseTitle && (
                            <span style={{ color: 'var(--cw-text-3)', marginLeft: '6px', fontSize: '12px' }}>
                              {caseTitle}
                            </span>
                          )}
                        </span>
                      )
                    },
                    width: 'minmax(120px, 1fr)',
                  },
                  { header: '类型', render: (item) => KIND_LABEL[item.kind] ?? item.kind, width: '56px' },
                  { header: '负责人', render: item => rows.find(row => row.id === item.targetId && row.kind === item.targetType)?.employee ?? '未知', width: '64px' },
                  { header: '时间', render: (item) => item.at ? <ActivityTime value={item.at} /> : '未知',
                    width: '72px', align: 'right' as const },
                  { header: '', width: '64px', align: 'right' as const, render: (item) => {
                      const key = item.targetType + ':' + item.targetId
                      const confirmedText = confirmed?.[key]
                      if (confirmedText) {
                        return <span role="status" className="cw-shell__handled-badge">{confirmedText}</span>
                      }
                      if (!handling) return null
                      return (
                        <span onClick={e => e.stopPropagation()} onKeyDown={e => e.stopPropagation()}>
                          <HandlingPopover
                            project={project}
                            raw={handling.raw}
                            client={handling.client}
                            snapshot={handling.snapshot}
                            refresh={handling.refresh}
                            target={{ kind: item.targetType, id: item.targetId, pending: item.kind }}
                            open={openKey === key}
                            onOpenChange={nextOpen => setOpenKey(nextOpen ? key : null)}
                            onHandled={onHandled}
                            trigger={
                              <button
                                type="button"
                                className="ui-button ui-button--secondary ui-button--sm cw-shell__handle-btn"
                              >
                                办理
                              </button>
                            }
                          />
                        </span>
                      )
                    },
                  },
                ]}
                getRowId={(item) => item.targetId}
                selectedId={selection?.kind === 'task' ? selection.id
                  : selection?.kind === 'case' ? selection.id : undefined}
                onRowClick={openPending}
                aria-label="待办" />
            )}
          </Panel>

          {quotaAlertPanel}

          <Panel title="进行中的任务" className="cw-shell__home-panel-span-7">
            {runningTasks.length === 0 ? (
              <div className="cw-shell__home-empty-panel">现在没有执行中的任务</div>
            ) : (
              <DataTable items={runningTasks}
                columns={[
                  { header: '任务', render: (item) => item.title, width: '1fr' },
                  { header: '负责人', render: (item) => {
                      const employee = item.owner
                      const ch = employee ? project?.channels?.find((c) => c.id === employee.channelId) : undefined
                      return employee ? (
                        <div style={{ display: 'flex', alignItems: 'center', gap: '8px' }}>
                          <StatusSquare
                            employeeId={employee.id}
                            employeeName={employee.name}
                            model={employee.model ?? undefined}
                            provider={ch?.provider}
                            channelId={employee.channelId ?? undefined}
                            status="running"
                            size={16}
                          />
                          <span>{employee.name}</span>
                        </div>
                      ) : '未知'
                    }, width: '140px' },
                  { header: '开始时间', render: (item) =>
                      item.at ? <ActivityTime value={item.at} /> : <span title="创建于记录时间之前">—</span>,
                    width: '100px', align: 'right' as const },
                ]}
                getRowId={(item) => item.kind + ':' + item.id}
                selectedId={selection?.kind === 'task' ? 'task:' + selection.id : undefined}
                onRowClick={(item) => {
                  if (item.kind === 'case') {
                    onPending?.('case', item.id)
                    return
                  }
                  onSelectTask?.(item.id)
                  onNavigate?.('projects')
                }}
                aria-label="进行中的任务" />
            )}
          </Panel>

          <section aria-label="近 7 天任务事件" className="cw-shell__home-panel-span-5">
            <Panel title="近 7 天任务事件" headerAction={<div className="cw-shell__chart-readings">
              {eventReadFailed && <small>{eventPage ? '刷新失败，显示上次事件记录' : '任务事件历史读取失败'}</small>}
              {!!eventPage?.coverage.undated_results && <small>另有 {formatCompactCount(eventPage.coverage.undated_results)} 条结果缺时间</small>}
              <button type="button" onClick={() => onNavigate?.('projects')}>当前进行中 {formatCompactCount(stats.running)}</button>
              <button type="button" onClick={() => {
                const failed = agenda.groups.find(g => g.kind === 'failed')?.items[0]
                if (failed) openPending(failed)
                else onNavigate?.('projects')
              }}>当前失败 {formatCompactCount(stats.failedTasks)}</button>
            </div>}>
              <div className="cw-shell__event-chart">
                <BarChart
                  data={weekly.data}
                  variant="stacked"
                  height={136}
                  emptyLabel={unknownHistory ? '任务事件未知' : '近 7 天没有任务事件'}
                  seriesLabels={eventLegend.map(item => item.label)}
                />
                {weekly.data.length > 0 && <ChartLegend items={eventLegend} />}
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

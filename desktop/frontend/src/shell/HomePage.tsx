/** 首页：等你处理、智能体健康、低额度预警、进行中的任务、统计（0.4.0）*/
import { List, Row, StatusSquare, StageBar, Button, EmptyState } from '@/ui'
import type { StageStatus } from '@/ui'
import type { SnapProject } from '@/frame/chrome'
import { buildAgenda, channelQuota } from '@/frame/chrome'
import { latestOf, executionAt, employeeOf } from '@/frame/overview'
import { ActivityTime } from '@/ui'
import { joinMeta } from './meta'

interface HomePageProps {
  project?: SnapProject
  selectedTaskId?: string
  onSelectTask?: (taskId: string) => void
  onSelectEmployee?: (employeeId: string) => void
  onSelectChannel?: (channelId: string) => void
  onOpenProjects?: () => void
}

export function HomePage({
  project,
  selectedTaskId,
  onSelectTask,
  onSelectEmployee,
  onSelectChannel,
  onOpenProjects,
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

  const agenda = buildAgenda(project)
  const employees = project.employees?.filter((e) => e.enabled) ?? []
  const channels = project.channels ?? []

  // 1. 等你处理
  const pendingItems = agenda.groups.flatMap((g) => g.items).slice(0, 5)
  const nextVerb =
    agenda.next?.kind === 'review' ? '签收'
    : agenda.next?.kind === 'dispatch' ? '派发'
    : agenda.next?.kind === 'failed' ? '处理'
    : '回复'
  const KIND_LABEL: Record<string, string> = { reply: '待回复', dispatch: '待派发', failed: '失败待处理', review: '待签收' }
  const kindSummary = agenda.groups
    .filter((g) => g.items.length > 0)
    .map((g) => `${KIND_LABEL[g.kind] ?? g.kind} ${g.items.length}`)
    .join(' · ')

  // 2. 智能体健康：推导每位员工当前状态
  const employeeStatus = employees.map((emp) => {
    // 从该员工最近一次执行推导状态
    const empTasks = project.tasks.filter((t) => {
      const latest = latestOf(t)
      return latest?.employeeId === emp.id || latest?.employee === emp.name
    })
    let status: StageStatus = 'done'
    let statusLabel = '空闲'
    let lastAt: string | null = null

    if (empTasks.length > 0) {
      // 取最新任务
      const sortedTasks = empTasks.sort((a, b) => {
        const aAt = executionAt(latestOf(a))
        const bAt = executionAt(latestOf(b))
        if (!aAt) return 1
        if (!bAt) return -1
        return bAt.localeCompare(aAt)
      })
      const latestTask = sortedTasks[0]
      const latest = latestOf(latestTask)
      lastAt = executionAt(latest)

      if (latest?.state === 'starting' || latest?.state === 'running') {
        status = 'running'
        statusLabel = '执行中'
      } else if (latestTask.state === 'awaiting_review') {
        status = 'waiting'
        statusLabel = '等你签收'
      } else if (latestTask.state === 'failed' || latestTask.state === 'stopped') {
        status = 'failed'
        statusLabel = '失败'
      } else if (latestTask.state === 'accepted') {
        status = 'done'
        statusLabel = '已完成'
      }
    }

    // 渠道额度状态
    const channel = channels.find((c) => c.id === emp.channelId)
    const quota = channel ? channelQuota(channel as any, new Date()) : null
    let quotaText = '未知'
    if (quota) {
      if (quota.status === 'measured' && quota.windows.length > 0) {
        const w = quota.windows[0]
        quotaText = `${w.label || w.pct} 剩余 ${w.pct}%`
      } else if (quota.status === 'failed') {
        quotaText = '读取失败'
      } else if (quota.status === 'stale') {
        quotaText = '已过期'
      } else if (quota.status === 'estimated') {
        quotaText = '仅有估算'
      } else if (quota.status === 'unsampled') {
        quotaText = '未采样'
      }
    }

    return {
      employee: emp,
      status,
      statusLabel,
      lastAt,
      quotaText,
    }
  })

  // 3. 低额度预警
  const lowQuotaChannels = channels
    .map((ch) => {
      const q = channelQuota(ch as any, new Date())
      if (!q) return null
      const isLow = q.status === 'measured' && q.windows.some((w: any) => w.pct <= 40)
      const isFailed = q.status === 'failed' || q.status === 'stale'
      if (!isLow && !isFailed) return null
      return { channel: ch, quota: q }
    })
    .filter((x): x is { channel: any; quota: any } => x !== null)

  const allUnsampled = channels.length > 0 && channels.every((ch) => {
    const q = channelQuota(ch as any, new Date())
    return q?.status === 'unsampled'
  })

  // 4. 进行中的任务
  const runningTasks = project.tasks.filter(
    (t) => t.state === 'starting' || t.state === 'running'
  )

  // 5. 统计
  const stats = {
    total: project.tasks.length,
    pending: project.tasks.filter(
      (t) => t.state === 'awaiting_review'
    ).length,
    done: project.tasks.filter((t) => t.state === 'accepted').length,
    failed: project.tasks.filter((t) => t.state === 'failed' || t.state === 'stopped').length,
    employees: employees.length,
    channels: channels.length,
  }

  return (
    <>
      {/* 操作条 */}
      <div className="cw-shell__page-header">
        <div className="cw-shell__page-header-status">
          <span className="cw-shell__meta">首页</span>
        </div>
        <div className="cw-shell__page-header-actions">
          <Button
            variant="primary"
            size="sm"
            disabled
            aria-label="处理第一件待办（办理功能迁入中）"
          >
            {agenda.next ? nextVerb : '无待办'}
          </Button>
        </div>
      </div>

      <div className="cw-shell__page-content">
        <div className="cw-shell__home-container">
          {/* 页面标题 */}
          <h1 className="cw-shell__page-title">首页</h1>

          {/* 1. 等你处理 */}
          <section className="cw-shell__home-section">
            <h2 className="cw-shell__home-section-title">等你处理</h2>
            {agenda.total === 0 ? (
              <p className="cw-shell__home-empty">现在没有需要你处理的事</p>
            ) : (
              <>
                <div className="cw-shell__home-hero">
                  现在最需要你处理：{nextVerb}「{agenda.next?.title}」
                </div>
                <p className="cw-shell__home-summary">
                  {agenda.total > 1 ? `还有 ${agenda.total - 1} 件在等你` : '只有这一件在等你'}
                  {kindSummary ? `（共 ${agenda.total} 件：${kindSummary}）` : ''}
                </p>
                {pendingItems.length > 0 && (
                  <List aria-label="等你处理">
                    {pendingItems.map((item) => (
                      <Row
                        key={item.targetId}
                        id={item.targetId}
                        selected={item.targetType === 'task' && item.targetId === selectedTaskId}
                        onClick={() => (item.targetType === 'task' ? onSelectTask?.(item.targetId) : onOpenProjects?.())}
                        title={item.title}
                        twoLine
                        secondary={
                          <div className="cw-shell__meta">
                            {joinMeta([
                              <span className="cw-shell__meta-kind">{KIND_LABEL[item.kind] ?? item.kind}</span>,
                              item.source,
                              item.at && <ActivityTime value={item.at} />,
                            ])}
                          </div>
                        }
                      />
                    ))}
                  </List>
                )}
                {agenda.total > 5 && (
                  <button type="button" className="cw-shell__home-more" onClick={() => onOpenProjects?.()}>
                    查看全部 {agenda.total} 件
                  </button>
                )}
              </>
            )}
          </section>

          {/* 2. 智能体健康 */}
          <section className="cw-shell__home-section">
            <h2 className="cw-shell__home-section-title">智能体健康</h2>
            {employees.length === 0 ? (
              <p className="cw-shell__home-empty">这个项目还没有员工</p>
            ) : (
              <List aria-label="智能体健康">
                {employeeStatus.map((item) => {
                  const position = project.positions?.find(
                    (p) => p.id === item.employee.positionId
                  )
                  return (
                    <Row
                      key={item.employee.id}
                      id={item.employee.id}
                      onClick={() => onSelectEmployee?.(item.employee.id)}
                      twoLine
                      title={
                        <div className="cw-shell__meta">
                          <StatusSquare
                            employeeId={item.employee.id}
                            employeeName={item.employee.name}
                            status={item.status}
                            size={16}
                          />
                          <span>{item.employee.name}</span>
                        </div>
                      }
                      secondary={
                        <div className="cw-shell__meta">
                          {joinMeta([
                            position?.name ?? '未知岗位',
                            item.statusLabel,
                            item.lastAt && <ActivityTime value={item.lastAt} />,
                            item.quotaText,
                            '连通性 未知',
                          ])}
                        </div>
                      }
                    />
                  )
                })}
              </List>
            )}
          </section>

          {/* 3. 低额度预警 */}
          <section className="cw-shell__home-section">
            <h2 className="cw-shell__home-section-title">低额度预警</h2>
            {allUnsampled ? (
              <p className="cw-shell__home-empty">
                {channels.length} 个渠道都还没有采样额度，无法判断是否偏低
              </p>
            ) : lowQuotaChannels.length === 0 ? (
              <p className="cw-shell__home-empty">所有渠道额度充足</p>
            ) : (
              <List aria-label="低额度预警">
                {lowQuotaChannels.map((item) => {
                  const ch = item.channel
                  const q = item.quota
                  const window = q.windows[0]
                  const tone = window && window.pct <= 20 ? 'failed' : 'waiting'
                  return (
                    <Row
                      key={ch.id}
                      id={ch.id}
                      onClick={() => onSelectChannel?.(ch.id)}
                      title={ch.name}
                      twoLine
                      secondary={
                        <div className="cw-shell__meta">
                          {q.status === 'measured' && window ? (
                            joinMeta([
                              window.label || window.window,
                              <span
                                style={{ color: tone === 'failed' ? 'var(--cw-status-failed)' : 'var(--cw-status-waiting)' }}
                              >
                                剩余 {window.pct}%
                              </span>
                            ])
                          ) : q.status === 'failed' ? (
                            <span style={{ color: 'var(--cw-status-failed)' }}>读取失败</span>
                          ) : q.status === 'stale' ? (
                            <span style={{ color: 'var(--cw-status-waiting)' }}>已过重置时间，需重新采样</span>
                          ) : (
                            <span>未采样</span>
                          )}
                        </div>
                      }
                    />
                  )
                })}
              </List>
            )}
          </section>

          {/* 4. 进行中的任务 */}
          <section className="cw-shell__home-section">
            <h2 className="cw-shell__home-section-title">进行中的任务</h2>
            {runningTasks.length === 0 ? (
              <p className="cw-shell__home-empty">现在没有正在执行的任务</p>
            ) : (
              <List aria-label="进行中的任务">
                {runningTasks.map((task) => {
                  const latest = latestOf(task)
                  const employee = latest ? employeeOf(project, latest.employeeId) : undefined
                  const at = executionAt(latest)
                  return (
                    <Row
                      key={task.id}
                      id={task.id}
                      onClick={() => onSelectTask?.(task.id)}
                      title={task.title}
                      twoLine
                      secondary={
                        <div className="cw-shell__meta">
                          {joinMeta([
                            employee && (
                              <>
                                <StatusSquare
                                  employeeId={employee.id}
                                  employeeName={employee.name}
                                  status="running"
                                  size={16}
                                />
                                <span>{employee.name}</span>
                              </>
                            ),
                            at ? (
                              <>
                                <span>开始于</span>
                                <ActivityTime value={at} />
                              </>
                            ) : (
                              <span>开始时间 未知</span>
                            ),
                            <span style={{ color: 'var(--cw-text-2)' }}>暂无进度汇报</span>
                          ])}
                        </div>
                      }
                      trailing={<StageBar current={2} status="running" />}
                    />
                  )
                })}
              </List>
            )}
          </section>

          {/* 5. 统计 */}
          <section className="cw-shell__home-section">
            <div className="cw-shell__home-stats">
              <span>任务 {stats.total}</span>
              <span className="cw-shell__home-stats-sep">·</span>
              <span>等你签收 {stats.pending}</span>
              <span className="cw-shell__home-stats-sep">·</span>
              <span>完成 {stats.done}</span>
              <span className="cw-shell__home-stats-sep">·</span>
              <span>失败 {stats.failed}</span>
              <span className="cw-shell__home-stats-sep">·</span>
              <span>员工 {stats.employees}</span>
              <span className="cw-shell__home-stats-sep">·</span>
              <span>渠道 {stats.channels}</span>
            </div>
          </section>
        </div>
      </div>
    </>
  )
}

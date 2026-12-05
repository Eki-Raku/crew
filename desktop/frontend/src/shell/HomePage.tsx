/** 首页：应用式仪表盘（0.6.0 修正轮）— 8 张数字卡片（4×2）+ 12 栅格面板 */
import { StatCard, Panel, DataTable, StatusBadge, StatusSquare, ActivityTime, EmptyState } from '@/ui'
import type { SnapProject } from '@/frame/chrome'
import { channelQuota } from '@/frame/chrome'
import { latestOf, executionAt, employeeOf } from '@/frame/overview'
import type { Selection } from './ShellApp'
import { deskAgenda, workRows } from './deskData'
import { deriveEmployeeStatus } from './employeeStatus'

interface HomePageProps {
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
  onSelectTask,
  onPending,
  onSelectEmployee,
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

  // 统计（8 张卡片）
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

  // 智能体健康状态
  const employeeStatus = employees.map((emp) => {
    const { status, statusLabel } = deriveEmployeeStatus(emp, project)
    const channel = channels.find((c) => c.id === emp.channelId)
    const quota = channel ? channelQuota(channel as any, new Date()) : null
    let quotaText = '未知'
    if (quota) {
      if (quota.status === 'measured' && quota.windows.length > 0) {
        const w = quota.windows[0]
        const windowLabel = (w as any).label || (w as any).window || '当前窗口'
        quotaText = `${windowLabel} 剩余 ${w.pct}%`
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
    const position = project.positions?.find((p) => p.id === emp.positionId)
    return { employee: emp, status, statusLabel, quotaText, channel, position }
  })

  // 在线/可用数
  const availableCount = employeeStatus.filter((e) => e.status === 'running' || e.status === 'done').length
  const totalCount = employees.length
  const healthValue = totalCount > 0 ? `${availableCount} / ${totalCount}` : '未知'
  const healthSubtitle = totalCount > 0 ? '可用 / 总数' : '未配置员工'

  // 低额度预警
  const lowQuotaChannels = channels.filter((ch) => {
    const q = channelQuota(ch as any, new Date())
    if (!q) return false
    const isLow = q.status === 'measured' && q.windows.some((w: any) => w.pct <= 40)
    const isFailed = q.status === 'failed' || q.status === 'stale'
    return isLow || isFailed
  })

  const allUnsampled = channels.length > 0 && channels.every((ch) => {
    const q = channelQuota(ch as any, new Date())
    return q?.status === 'unsampled'
  })

  const lowQuotaValue = allUnsampled ? '未知' : lowQuotaChannels.length.toString()
  const lowQuotaSubtitle = allUnsampled ? `${channels.length} 个渠道未采样` : lowQuotaChannels.length > 0 ? '需关注' : '充足'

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

        {/* 数字卡片网格（4×2，8 张卡片，有边框、有底色、圆角）*/}
        <div className="cw-shell__home-stats-grid">
          <StatCard label="等你处理" value={stats.pending}
            subtitle={`待回复 ${stats.reply} · 待派发 ${stats.dispatch} · 失败 ${stats.failed} · 待签收 ${stats.review}`}
            onClick={agenda.next ? () => openPending(agenda.next) : undefined} />
          <StatCard label="智能体健康" value={healthValue} subtitle={healthSubtitle}
            onClick={() => onNavigate?.('employees')} />
          <StatCard label="低额度预警" value={lowQuotaValue} subtitle={lowQuotaSubtitle}
            onClick={() => onNavigate?.('employees')} />
          <StatCard label="进行中的任务" value={stats.running}
            subtitle={stats.running > 0 ? '正在执行' : '无'} onClick={() => onNavigate?.('projects')} />
          <StatCard label="任务总数" value={stats.totalTasks}
            subtitle={`完成 ${stats.completed} · 失败 ${stats.failedTasks}`}
            onClick={() => onNavigate?.('projects')} />
          <StatCard label="待签收" value={stats.review}
            subtitle={stats.review > 0 ? '需核验' : '无'} onClick={() => openPending(agenda.groups.find(g => g.kind === 'review')?.items[0])} />
          <StatCard label="失败" value={stats.failedTasks}
            subtitle={stats.failedTasks > 0 ? '需处理' : '无'} onClick={() => openPending(agenda.groups.find(g => g.kind === 'failed')?.items[0])} />
          <StatCard label="渠道数" value={stats.channelCount}
            subtitle={employees.length > 0 ? `员工 ${employees.length}` : '未配置员工'}
            onClick={() => onNavigate?.('employees')} />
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

          <Panel title="智能体健康" className="cw-shell__home-panel-span-5">
            {employees.length === 0 ? (
              <div className="cw-shell__home-empty-panel">这个项目还没有员工</div>
            ) : (
              <DataTable items={employeeStatus.slice(0, 6)}
                columns={[
                  { header: '员工', render: (item) => (
                      <div style={{ display: 'flex', alignItems: 'center', gap: '8px' }}>
                        <StatusSquare employeeId={item.employee.id} employeeName={item.employee.name}
                          status={item.status} size={16} />
                        <span className="cw-shell__health-name" title={[item.position?.name, item.channel?.name, item.employee.model, item.quotaText].filter(Boolean).join(' · ')}>
                          {item.employee.name}<small className="cw-shell__employee-icon-meta">{item.channel?.name} · {item.employee.model ?? '未知'}</small></span>
                      </div>
                    ), width: '1fr' },
                  { header: '状态', render: item => <StatusBadge status={item.statusLabel === '空闲' ? 'idle' : item.status} />, width: '62px' },
                ]}
                getRowId={(item) => item.employee.id}
                selectedId={selection?.kind === 'employee' ? selection.id : undefined}
                onRowClick={(item) => {
                  onSelectEmployee?.(item.employee.id)
                  onNavigate?.('employees')
                }}
                aria-label="智能体健康" />
            )}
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

          <Panel title="近 7 天动态" className="cw-shell__home-panel-span-5">
            <div className="cw-shell__home-empty-panel">近 7 天没有执行记录</div>
          </Panel>
        </div>
      </div>
    </div>
  )
}

/** 主控对话 v1：只读跨团队与跨项目态势总览（§19.3-六，无假对话/输入框） */
import type { Employee, MasterOverview, Position } from '@/features/types'
import {
  ActivityTime,
  Button,
  DataTable,
  EmptyState,
  Panel,
  StatCard,
  formatCompactCount,
} from '@/ui'
import type { DataTableColumn } from '@/ui'
import { IconAlertCircle, MessageSquare } from '@/ui/icons'
import { employeeGroup } from './labels'

export interface MasterOverviewPageProps {
  hasBridge: boolean
  overview?: MasterOverview | null
  employees?: Employee[]
  positions?: Position[]
  loading?: boolean
  error?: string
  selectedId?: string
  selectedKind?: 'team' | 'project'
  onRefresh: () => void
  onSelectTeam?: (teamId: string) => void
  onSelectProject?: (projectId: string) => void
  onEnterTeam: (teamId: string) => void
  onEnterProject: (projectId: string) => void
  onCreateProject?: () => void
}

export function MasterOverviewPage({
  hasBridge,
  overview,
  employees = [],
  positions = [],
  loading = false,
  error = '',
  selectedId,
  selectedKind,
  onRefresh,
  onSelectTeam,
  onSelectProject,
  onEnterTeam,
  onEnterProject,
  onCreateProject,
}: MasterOverviewPageProps) {
  if (!hasBridge && !overview) {
    return (
      <div className="cw-shell__master-page">
        <div className="cw-shell__page-header-row">
          <h1 className="cw-shell__page-title">主控对话</h1>
        </div>
        <EmptyState
          icon={<MessageSquare size={16} />}
          title="未连接桌面宿主"
          message="请在 Crew 桌面窗口中打开以查看跨团队态势总览。"
        />
      </div>
    )
  }

  const teams = overview?.teams ?? []
  const projects = overview?.projects ?? []

  const totalVacant = teams.reduce((sum, t) => sum + t.roles_unfilled.length, 0)

  const posMap = new Map(positions.map((p) => [p.id, p]))
  let mgmtEmployees = 0
  let execEmployees = 0
  for (const emp of employees) {
    const grp = employeeGroup(emp, posMap)
    if (grp === 'management') mgmtEmployees += 1
    else if (grp === 'execution') execEmployees += 1
  }
  const employeesTotal =
    employees.length > 0
      ? employees.length
      : teams.reduce((sum, t) => sum + t.management.members + t.execution.members, 0)

  const tasksTotal =
    projects.reduce((sum, p) => sum + p.tasks.total, 0) ||
    teams.reduce((sum, t) => sum + t.tasks.total, 0) + (overview?.solo.tasks.total ?? 0)
  const tasksActive =
    projects.reduce((sum, p) => sum + p.tasks.active, 0) ||
    teams.reduce((sum, t) => sum + t.tasks.active, 0) + (overview?.solo.tasks.active ?? 0)
  const tasksWaiting =
    projects.reduce((sum, p) => sum + p.tasks.waiting_review, 0) ||
    teams.reduce((sum, t) => sum + t.tasks.waiting_review, 0) +
      (overview?.solo.tasks.waiting_review ?? 0)
  const tasksDone =
    projects.reduce((sum, p) => sum + p.tasks.done, 0) ||
    teams.reduce((sum, t) => sum + t.tasks.done, 0) + (overview?.solo.tasks.done ?? 0)

  type TeamRow = MasterOverview['teams'][number]
  const teamColumns: DataTableColumn<TeamRow>[] = [
    {
      header: '团队名称',
      render: (t) => <span className="cw-shell__master-name">{t.name}</span>,
    },
    {
      header: '管理',
      align: 'right',
      width: '76px',
      render: (t) => (
        <span className="cw-shell__tabular">{formatCompactCount(t.management.enabled)} 人</span>
      ),
    },
    {
      header: '执行',
      align: 'right',
      width: '76px',
      render: (t) => (
        <span className="cw-shell__tabular">{formatCompactCount(t.execution.enabled)} 人</span>
      ),
    },
    {
      header: '空缺',
      align: 'right',
      width: '68px',
      render: (t) => {
        const count = t.roles_unfilled.length
        return (
          <span className={count > 0 ? 'cw-shell__status-waiting cw-shell__tabular' : 'cw-shell__tabular'}>
            {formatCompactCount(count)}
          </span>
        )
      },
    },
    {
      header: '总/进行/待验/完成',
      align: 'right',
      width: '148px',
      render: (t) => (
        <span className="cw-shell__tabular">
          {formatCompactCount(t.tasks.total)} / {formatCompactCount(t.tasks.active)} /{' '}
          {formatCompactCount(t.tasks.waiting_review)} / {formatCompactCount(t.tasks.done)}
        </span>
      ),
    },
    {
      header: '项目',
      align: 'right',
      width: '64px',
      render: (t) => (
        <span className="cw-shell__tabular">{formatCompactCount(t.projects.length)}</span>
      ),
    },
    {
      header: '',
      align: 'right',
      width: '96px',
      render: (t) => (
        <span onClick={(e) => e.stopPropagation()}>
          <Button
            variant="ghost"
            size="sm"
            onClick={() => onEnterTeam(t.id)}
          >
            进入团队
          </Button>
        </span>
      ),
    },
  ]

  type ProjectRow = MasterOverview['projects'][number]
  const projectColumns: DataTableColumn<ProjectRow>[] = [
    {
      header: '项目名称',
      render: (p) => <span className="cw-shell__master-name">{p.name}</span>,
    },
    {
      header: '总/进行/待验/完成',
      align: 'right',
      width: '164px',
      render: (p) => (
        <span className="cw-shell__tabular">
          {formatCompactCount(p.tasks.total)} / {formatCompactCount(p.tasks.active)} /{' '}
          {formatCompactCount(p.tasks.waiting_review)} / {formatCompactCount(p.tasks.done)}
        </span>
      ),
    },
    {
      header: '',
      align: 'right',
      width: '96px',
      render: (p) => (
        <span onClick={(e) => e.stopPropagation()}>
          <Button
            variant="ghost"
            size="sm"
            onClick={() => onEnterProject(p.id)}
          >
            进入项目
          </Button>
        </span>
      ),
    },
  ]

  return (
    <div className="cw-shell__master-page">
      <div className="cw-shell__page-header-row">
        <div>
          <h1 className="cw-shell__page-title">主控对话</h1>
          <div className="cw-shell__page-subtitle">
            每机跨团队只读总览 · 对话能力后续开放
            {overview?.generated_at ? (
              <>
                {' · 更新于 '}
                <ActivityTime value={overview.generated_at} />
              </>
            ) : null}
          </div>
        </div>
        <div className="cw-shell__page-header-actions">
          <Button variant="ghost" size="sm" onClick={onRefresh} disabled={loading}>
            刷新
          </Button>
        </div>
      </div>

      {error && (
        <div className="cw-shell__inline-error-row" role="alert">
          <IconAlertCircle size={14} className="cw-shell__status-failed-icon" />
          <span className="cw-shell__inline-error-text">{error}</span>
          <Button variant="secondary" size="sm" onClick={onRefresh}>
            重试
          </Button>
        </div>
      )}

      <div className="cw-shell__master-stats">
        <StatCard
          label="团队总数"
          value={formatCompactCount(teams.length)}
          subtitle={`空缺岗位 ${formatCompactCount(totalVacant)}`}
        />
        <StatCard
          label="全局员工"
          value={formatCompactCount(employeesTotal)}
          subtitle={
            employees.length > 0
              ? `管理 ${formatCompactCount(mgmtEmployees)} · 执行 ${formatCompactCount(execEmployees)}`
              : '全局成员总数'
          }
        />
        <StatCard
          label="任务总数"
          value={formatCompactCount(tasksTotal)}
          subtitle={`进行 ${formatCompactCount(tasksActive)} · 待验 ${formatCompactCount(tasksWaiting)}`}
        />
        <StatCard
          label="涉及项目"
          value={formatCompactCount(projects.length)}
          subtitle={`已完成 ${formatCompactCount(tasksDone)}`}
        />
      </div>

      <Panel
        title="各团队态势"
        headerAction={
          <span className="cw-shell__panel-count">{formatCompactCount(teams.length)} 个</span>
        }
      >
        {teams.length === 0 ? (
          <div className="cw-shell__empty-inline">
            <span>暂无团队模板</span>
          </div>
        ) : (
          <DataTable
            columns={teamColumns}
            items={teams}
            getRowId={(t) => t.id}
            selectedId={selectedKind === 'team' ? selectedId : undefined}
            onRowClick={onSelectTeam ? (t) => onSelectTeam(t.id) : undefined}
          />
        )}
      </Panel>

      <Panel
        title="各项目任务概况"
        headerAction={
          <span className="cw-shell__panel-count">{formatCompactCount(projects.length)} 个</span>
        }
      >
        {projects.length === 0 ? (
          <div className="cw-shell__empty-inline">
            <span>本机还没有项目</span>
            {onCreateProject && (
              <Button variant="ghost" size="sm" onClick={onCreateProject}>
                新建项目
              </Button>
            )}
          </div>
        ) : (
          <DataTable
            columns={projectColumns}
            items={projects}
            getRowId={(p) => p.id}
            selectedId={selectedKind === 'project' ? selectedId : undefined}
            onRowClick={onSelectProject ? (p) => onSelectProject(p.id) : undefined}
          />
        )}
      </Panel>
    </div>
  )
}

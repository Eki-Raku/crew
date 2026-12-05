/** 新外壳 — 左栏导航组件 */
import { StatusSquare } from '@/ui'
import { FileText, Users, Package, MessageSquare, FolderOpen } from '@/ui/icons'
import type { SnapProject, SnapEmployee } from '@/frame/chrome'
import { latestOf } from '@/frame/overview'

type Page = 'overview' | 'briefs' | 'team' | 'dialogs' | 'delivery'

interface LeftNavProps {
  activePage: Page
  onPageChange: (page: Page) => void
  project?: SnapProject
}

export function LeftNav({ activePage, onPageChange, project }: LeftNavProps) {
  // 计算页面数量（真实数据，算不出不显示）
  const briefsCount = project?.cases.length ?? 0
  const teamCount = project?.employees?.filter((e) => e.enabled).length ?? 0

  // 团队员工列表，推导状态
  const employees = project?.employees?.filter((e) => e.enabled) ?? []

  return (
    <div className="cw-shell__nav" data-collapsed={false}>
      {/* 页面导航 */}
      <div className="cw-shell__nav-pages">
        <NavRow
          icon={FileText}
          label="总览"
          active={activePage === 'overview'}
          onClick={() => onPageChange('overview')}
        />
        <NavRow
          icon={MessageSquare}
          label="任务书"
          count={briefsCount || undefined}
          active={activePage === 'briefs'}
          onClick={() => onPageChange('briefs')}
        />
        <NavRow
          icon={Users}
          label="团队"
          count={teamCount || undefined}
          active={activePage === 'team'}
          onClick={() => onPageChange('team')}
        />
        <NavRow
          icon={Package}
          label="对话"
          active={activePage === 'dialogs'}
          onClick={() => onPageChange('dialogs')}
        />
        <NavRow
          icon={FolderOpen}
          label="交付"
          active={activePage === 'delivery'}
          onClick={() => onPageChange('delivery')}
        />
      </div>

      {/* 团队分组 */}
      {project && employees.length > 0 && (
        <div className="cw-shell__nav-team">
          <div className="cw-shell__nav-group">团队</div>
          {employees.map((emp) => (
            <EmployeeRow key={emp.id} employee={emp} project={project} />
          ))}
        </div>
      )}
    </div>
  )
}

interface NavRowProps {
  icon: React.ElementType
  label: string
  count?: number
  active: boolean
  onClick: () => void
}

function NavRow({ icon: Icon, label, count, active, onClick }: NavRowProps) {
  return (
    <div
      className="cw-shell__nav-row"
      data-active={active}
      onClick={onClick}
      role="button"
      tabIndex={0}
      onKeyDown={(e) => {
        if (e.key === 'Enter' || e.key === ' ') {
          e.preventDefault()
          onClick()
        }
      }}
    >
      <Icon />
      <span className="cw-shell__nav-label">{label}</span>
      {count !== undefined && <span className="cw-shell__nav-count">{count}</span>}
    </div>
  )
}

interface EmployeeRowProps {
  employee: SnapEmployee
  project?: SnapProject
}

function EmployeeRow({ employee, project }: EmployeeRowProps) {
  // 推导员工状态：从该员工最新执行推导
  let status: 'running' | 'waiting' | 'done' | 'failed' | 'unknown' = 'unknown'
  if (project) {
    const tasks = project.tasks.filter((t) => {
      const latest = latestOf(t)
      return latest?.employeeId === employee.id || latest?.employee === employee.name
    })
    if (tasks.length > 0) {
      const latestTask = tasks[tasks.length - 1]
      const latest = latestOf(latestTask)
      if (latest) {
        if (latest.state === 'starting' || latest.state === 'running') status = 'running'
        else if (latestTask.state === 'awaiting_review') status = 'waiting'
        else if (latestTask.state === 'accepted') status = 'done'
        else if (latestTask.state === 'failed' || latestTask.state === 'stopped') status = 'failed'
      }
    }
  }

  const statusWord =
    status === 'running' ? '执行中'
    : status === 'waiting' ? '待签收'
    : status === 'done' ? '已完成'
    : status === 'failed' ? '失败'
    : '未知'

  return (
    <div className="cw-shell__nav-row" role="button" tabIndex={0}>
      <StatusSquare employeeId={employee.id} employeeName={employee.name} status={status} size={16} />
      <span className="cw-shell__nav-label">{employee.name}</span>
      <span className="cw-shell__nav-count">{statusWord}</span>
    </div>
  )
}

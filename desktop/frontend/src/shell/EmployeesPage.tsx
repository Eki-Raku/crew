/** 员工页：员工列表，选中后 Inspector 显示员工详情（0.4.0）*/
import { List, Row, StatusSquare, EmptyState } from '@/ui'
import type { StageStatus } from '@/ui'
import type { SnapProject } from '@/frame/chrome'
import { latestOf, executionAt } from '@/frame/overview'
import { ActivityTime } from '@/ui'
import { joinMeta } from './meta'

interface EmployeesPageProps {
  project?: SnapProject
  onSelectEmployee?: (employeeId: string) => void
}

export function EmployeesPage({ project, onSelectEmployee }: EmployeesPageProps) {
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

  const employees = project.employees?.filter((e) => e.enabled) ?? []

  // 推导每位员工状态
  const employeeRows = employees.map((emp) => {
    const empTasks = project.tasks.filter((t) => {
      const latest = latestOf(t)
      return latest?.employeeId === emp.id || latest?.employee === emp.name
    })

    let status: StageStatus = 'done'
    let lastAt: string | null = null

    if (empTasks.length > 0) {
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
      } else if (latestTask.state === 'awaiting_review') {
        status = 'waiting'
      } else if (latestTask.state === 'failed' || latestTask.state === 'stopped') {
        status = 'failed'
      } else if (latestTask.state === 'accepted') {
        status = 'done'
      }
    }

    const position = project.positions?.find((p) => p.id === emp.positionId)
    const channel = project.channels?.find((c) => c.id === emp.channelId)

    return {
      employee: emp,
      status,
      lastAt,
      position,
      channel,
    }
  })

  return (
    <>
      {/* 操作条 */}
      <div className="cw-shell__page-header">
        <div className="cw-shell__page-header-status">
          <span className="cw-shell__meta">员工</span>
        </div>
      </div>

      <div className="cw-shell__page-content">
        <div className="cw-shell__list-container">
          <h1 className="cw-shell__page-title">员工</h1>

          {employees.length === 0 ? (
            <EmptyState message="这个项目还没有员工" />
          ) : (
            <List aria-label="员工列表">
              {employeeRows.map((item) => (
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
                        item.position?.name ?? '未知岗位',
                        `${item.channel?.name ?? '未知渠道'} · ${item.employee.model ?? '未知模型'}`,
                        item.employee.enabled ? '启用' : '禁用',
                        item.lastAt && <ActivityTime value={item.lastAt} />,
                      ])}
                    </div>
                  }
                />
              ))}
            </List>
          )}
        </div>
      </div>
    </>
  )
}

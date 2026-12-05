/** 团队页：按岗位分组列员工 + 共享上下文空间（0.4.0）*/
import { List, Row, StatusSquare, EmptyState, Button } from '@/ui'
import type { StageStatus } from '@/ui'
import type { SnapProject } from '@/frame/chrome'
import { latestOf, executionAt } from '@/frame/overview'

interface TeamPageProps {
  project?: SnapProject
  onSelectEmployee?: (employeeId: string) => void
}

export function TeamPage({ project, onSelectEmployee }: TeamPageProps) {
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
  const positions = project.positions ?? []

  // 按岗位分组
  const groups = positions.map((pos) => {
    const posEmployees = employees
      .filter((e) => e.positionId === pos.id)
      .map((emp) => {
        // 推导状态
        const empTasks = project.tasks.filter((t) => {
          const latest = latestOf(t)
          return latest?.employeeId === emp.id || latest?.employee === emp.name
        })

        let status: StageStatus = 'done'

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

        return { employee: emp, status }
      })

    return { position: pos, employees: posEmployees }
  })

  return (
    <>
      {/* 操作条 */}
      <div className="cw-shell__page-header">
        <div className="cw-shell__page-header-status">
          <span className="cw-shell__meta">团队</span>
        </div>
        <div className="cw-shell__page-header-actions">
          <Button
            variant="secondary"
            size="sm"
            disabled
            aria-label="调整组织架构（功能迁入中）"
          >
            调整组织架构
          </Button>
        </div>
      </div>

      <div className="cw-shell__page-content">
        <div className="cw-shell__list-container">
          <h1 className="cw-shell__page-title">团队</h1>

          {/* 共享上下文空间提示 */}
          <div className="cw-shell__meta" style={{ marginBottom: '24px' }}>
            共享上下文空间：待接入
          </div>

          {employees.length === 0 ? (
            <EmptyState message="这个项目还没有员工" />
          ) : (
            <>
              {groups.map((group) =>
                group.employees.length > 0 ? (
                  <div key={group.position.id} style={{ marginBottom: '24px' }}>
                    <div className="cw-shell__home-section-title">
                      {group.position.name} ({group.employees.length})
                    </div>
                    <List aria-label={group.position.name}>
                      {group.employees.map((item) => (
                        <Row
                          key={item.employee.id}
                          id={item.employee.id}
                          onClick={() => onSelectEmployee?.(item.employee.id)}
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
                        />
                      ))}
                    </List>
                  </div>
                ) : null
              )}
            </>
          )}
        </div>
      </div>
    </>
  )
}

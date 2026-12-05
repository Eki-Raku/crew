/** 团队页：按岗位分组列员工 + 共享上下文空间（0.4.0）*/
import { List, Row, StatusSquare, EmptyState, Button } from '@/ui'
import type { SnapProject } from '@/frame/chrome'
import { deriveEmployeeStatus } from './employeeStatus'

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
  const materials = project.materials ?? []
  const channels = project.channels ?? []

  // 标记项目经理（任务书的 managerId）
  const managerIds = new Set(
    project.cases?.map((c) => c.managerId).filter(Boolean) ?? []
  )

  // 按岗位分组
  const groups = positions.map((pos) => {
    const posEmployees = employees
      .filter((e) => e.positionId === pos.id)
      .map((emp) => {
        const { status } = deriveEmployeeStatus(emp, project)
        const isManager = managerIds.has(emp.id)

        // 渠道·模型
        const channel = channels.find((c) => c.id === emp.channelId)
        const channelModel = [channel?.name, emp.model].filter(Boolean).join(' · ')

        // 当前状态标签
        let statusLabel = '空闲'
        if (status === 'running') statusLabel = '执行中'
        else if (status === 'waiting') statusLabel = '等你签收'
        else if (status === 'failed') statusLabel = '失败'
        else if (status === 'done') statusLabel = '空闲'

        return { employee: emp, status, isManager, channelModel, statusLabel }
      })

    return { position: pos, employees: posEmployees }
  })

  return (
    <>
      {/* 操作条空，页面标题在内容区 */}
      <div className="cw-shell__page-header">
        <div className="cw-shell__page-header-status" />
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

          {/* 共享上下文空间 */}
          <section className="cw-shell__team-context">
            <p className="cw-shell__team-context-intro">
              项目成员共享的资料与记忆会放在这里
            </p>
            <div className="cw-shell__team-context-title">
              项目材料（只读）
            </div>
            {materials.length === 0 ? (
              <p className="cw-shell__team-materials">暂无</p>
            ) : (
              <div className="cw-shell__team-materials">
                {materials.map((m) => (
                  <div key={m.path} className="cw-shell__team-material-item">
                    {m.path} · {m.bytes} 字节 · {m.version.substring(0, 8)}
                  </div>
                ))}
              </div>
            )}
          </section>

          {employees.length === 0 ? (
            <EmptyState message="这个项目还没有员工" />
          ) : (
            <>
              {groups.map((group) =>
                group.employees.length > 0 ? (
                  <div key={group.position.id} className="cw-shell__group-block">
                    <div className="cw-shell__home-section-title">
                      <span>{group.position.name} · {group.employees.length} 人</span>
                    </div>
                    <List aria-label={group.position.name}>
                      {group.employees.map((item) => (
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
                              {item.isManager && (
                                <span className="cw-shell__employee-badge">
                                  项目经理
                                </span>
                              )}
                            </div>
                          }
                          secondary={
                            <div className="cw-shell__meta">
                              <span>{item.channelModel}</span>
                              <span>·</span>
                              <span>{item.statusLabel}</span>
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

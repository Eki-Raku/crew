import { Button, ChannelIcon, channelShortName, DataTable, EmptyState, formatCompactCount, IconCompass, IconTerminal, Menu, Panel, SettingsGroup, SettingsRow, StatusBadge, StatusSquare } from '@/ui'
import type { PositionDimension } from '@/features/types'
import type { SnapProject } from '@/frame/chrome'
import { deriveEmployeeStatus } from './employeeStatus'
import { type WorkRow, unassigned } from './deskData'

const DIMENSION_SECTIONS: Array<{
  dimension: PositionDimension
  title: string
  description: string
  emptyMessage: string
  emptyActionLabel: string
  createAriaLabel: string
}> = [
  {
    dimension: 'coordination',
    title: '管理协调',
    description: '负责沟通、派发与验收',
    emptyMessage: '还没有管理协调岗位（如项目经理、PMO）',
    emptyActionLabel: '新建管理协调岗位',
    createAriaLabel: '新建管理协调岗位',
  },
  {
    dimension: 'execution',
    title: '控制执行',
    description: '负责领取、执行与交付',
    emptyMessage: '还没有控制执行岗位（如后端开发、架构师、运维）',
    emptyActionLabel: '新建控制执行岗位',
    createAriaLabel: '新建控制执行岗位',
  },
]

export function TeamPage({
  project,
  emptyProject,
  rows = [],
  onDesk,
  onSelectEmployee,
  onCreateProject,
  onCreatePosition,
  onEditPosition,
  onArchivePosition,
  onCreateEmployeeInPosition,
  onEditEmployee,
  onMoveEmployee,
  onToggleEmployeeEnabled,
  canWrite = true,
}: {
  project?: SnapProject
  emptyProject?: boolean
  rows?: WorkRow[]
  onDesk?: (id: string) => void
  onSelectEmployee?: (id: string) => void
  onCreateProject?: () => void
  onCreatePosition?: (dimension?: PositionDimension) => void
  onEditPosition?: (positionId: string) => void
  onArchivePosition?: (positionId: string) => void
  onCreateEmployeeInPosition?: (positionId: string) => void
  onEditEmployee?: (employeeId: string) => void
  onMoveEmployee?: (employeeId: string) => void
  onToggleEmployeeEnabled?: (employeeId: string, enabled: boolean) => void
  canWrite?: boolean
}) {
  if (!project) {
    return emptyProject ? (
      <div className="cw-shell__page-content">
        <div className="cw-shell__list-container">
          <h1 className="cw-shell__page-title">团队</h1>
          <EmptyState
            title="本机还没有项目"
            message="创建或导入项目后，可在这里查看团队与岗位分工。"
            action={
              onCreateProject ? (
                <Button
                  variant="primary"
                  disabled={!canWrite}
                  title={!canWrite ? '只读预览模式，无法修改' : undefined}
                  onClick={onCreateProject}
                >
                  新建项目
                </Button>
              ) : undefined
            }
          />
        </div>
      </div>
    ) : <EmptyState message="未连接桌面宿主" />
  }
  const employees = project.employees ?? []
  const positions = project.positions ?? []
  const managers = new Set(project.cases.map(c => c.managerId))
  const pending = rows.filter(row => row.pending)
  function entry(id: string) {
    return <span className="cw-shell__desk-entry"><Button size="sm" variant="secondary" onClick={() => onDesk?.(id)}>
      待办 {formatCompactCount(pending.filter(row => row.owner === id).length)}</Button></span>
  }
  return <div className="cw-shell__page-content"><div className="cw-shell__list-container">
    <div className="cw-shell__page-header-row">
      <h1 className="cw-shell__page-title">团队</h1>
      {onCreatePosition && positions.length > 0 && (
        <Button
          variant="primary"
          size="sm"
          disabled={!canWrite}
          title={!canWrite ? '只读预览模式，无法修改' : undefined}
          onClick={() => onCreatePosition()}
        >
          新建岗位
        </Button>
      )}
    </div>
    {positions.length === 0 ? (
      <EmptyState
        title="这个项目还没有岗位"
        message="先创建岗位分组，再往岗位里添加员工。"
        action={
          onCreatePosition ? (
            <Button
              variant="primary"
              disabled={!canWrite}
              title={!canWrite ? '只读预览模式，无法修改' : undefined}
              onClick={() => onCreatePosition()}
            >
              新建岗位
            </Button>
          ) : undefined
        }
      />
    ) : (
      <>
        {DIMENSION_SECTIONS.map((section, sectionIdx) => {
          const dimPositions = positions.filter((p) =>
            section.dimension === 'coordination'
              ? p.dimension === 'coordination'
              : p.dimension !== 'coordination',
          )
          const dimPositionIds = new Set(dimPositions.map((p) => p.id))
          const dimEmpCount = employees.filter((e) => dimPositionIds.has(e.positionId)).length
          const isCoordination = section.dimension === 'coordination'
          const DimIcon = isCoordination ? IconCompass : IconTerminal
          return (
            <div
              key={section.dimension}
              className={`cw-shell__dimension-section${sectionIdx > 0 ? ' cw-shell__dimension-section--divided' : ''}`}
              data-dimension={section.dimension}
            >
              <div className="cw-shell__dimension-header">
                <div className="cw-shell__dimension-title-group">
                  <DimIcon size={14} className="cw-shell__dimension-icon" aria-hidden="true" />
                  <span className="cw-shell__dimension-title">{section.title}</span>
                  <span className="cw-shell__dimension-count">
                    {formatCompactCount(dimPositions.length)} 个岗位 · {formatCompactCount(dimEmpCount)} 人
                  </span>
                  <span className="cw-shell__dimension-desc">{section.description}</span>
                </div>
                {onCreatePosition && (
                  <Button
                    variant="ghost"
                    size="sm"
                    disabled={!canWrite}
                    title={!canWrite ? '只读预览模式，无法修改' : undefined}
                    aria-label={section.createAriaLabel}
                    onClick={() => onCreatePosition(section.dimension)}
                  >
                    新建岗位
                  </Button>
                )}
              </div>
              {dimPositions.length === 0 ? (
                <div className="cw-shell__dimension-empty">
                  <span className="cw-shell__dimension-empty-text">{section.emptyMessage}</span>
                  {onCreatePosition && (
                    <Button
                      variant="ghost"
                      size="sm"
                      disabled={!canWrite}
                      title={!canWrite ? '只读预览模式，无法修改' : undefined}
                      onClick={() => onCreatePosition(section.dimension)}
                    >
                      {section.emptyActionLabel}
                    </Button>
                  )}
                </div>
              ) : (
                dimPositions.map((position) => {
                  const members = employees.filter((e) => e.positionId === position.id)
                  const sortedMembers = [...members].sort((a, b) => Number(!a.enabled) - Number(!b.enabled))
                  const enabledCount = members.filter((e) => e.enabled).length
                  const disabledCount = members.length - enabledCount
                  const groupTitle = disabledCount > 0
                    ? `${position.name} · ${formatCompactCount(enabledCount)} 人 · ${formatCompactCount(disabledCount)} 已停用`
                    : `${position.name} · ${formatCompactCount(enabledCount)} 人`
                  const positionMenu =
                    onEditPosition || onArchivePosition || onCreateEmployeeInPosition ? (
                      <Menu
                        align="end"
                        trigger={
                          <button
                            type="button"
                            aria-label={`${position.name} 岗位操作`}
                            className="cw-shell__menu-trigger"
                            disabled={!canWrite}
                          >
                            ⋯
                          </button>
                        }
                        items={[
                          ...(onEditPosition
                            ? [{ id: 'edit-position', label: '编辑岗位', onSelect: () => onEditPosition(position.id) }]
                            : []),
                          ...(onCreateEmployeeInPosition
                            ? [{ id: 'add-employee', label: '在此岗位新建员工', onSelect: () => onCreateEmployeeInPosition(position.id) }]
                            : []),
                          ...(onArchivePosition
                            ? [{ id: 'archive-position', label: '归档岗位', danger: true, onSelect: () => onArchivePosition(position.id) }]
                            : []),
                        ]}
                      />
                    ) : null

                  return (
                    <section key={position.id} className="cw-shell__position">
                      <SettingsGroup
                        title={groupTitle}
                        headerAction={
                          isCoordination || positionMenu ? (
                            <>
                              {isCoordination && entry(position.id)}
                              {positionMenu}
                            </>
                          ) : undefined
                        }
                      >
                        {sortedMembers.length === 0 ? (
                          <div className="cw-shell__position-empty">
                            <span>该岗位暂无员工</span>
                            {onCreateEmployeeInPosition && (
                              <Button
                                variant="ghost"
                                size="sm"
                                disabled={!canWrite}
                                onClick={() => onCreateEmployeeInPosition(position.id)}
                              >
                                添加员工
                              </Button>
                            )}
                          </div>
                        ) : (
                          sortedMembers.map((person) => {
                            const { status } = deriveEmployeeStatus(person, project)
                            const channel = project.channels.find((c) => c.id === person.channelId)
                            const channelFullName = channel?.name ?? '未知渠道'
                            return (
                              <SettingsRow key={person.id} label="" className="cw-shell__member">
                                <div className="cw-shell__member-row" data-disabled={!person.enabled || undefined}>
                                  <button onClick={() => onSelectEmployee?.(person.id)}>
                                    <StatusSquare employeeId={person.id} employeeName={person.name} status={status} size={16} />
                                    <strong>{person.name}</strong>{managers.has(person.id) && <span className="cw-shell__role-badge">项目经理</span>}{!person.enabled && <span className="cw-shell__disabled-badge">已停用</span>}
                                    <span className="cw-shell__member-status"><StatusBadge status={status} /></span>
                                    <span className="cw-shell__member-meta">
                                      <span className="cw-shell__channel-inline" title={channelFullName}>
                                        {channel && <ChannelIcon id={channel.id} provider={channel.provider} size={14} />}
                                        {channel ? channelShortName(channel) : '未知渠道'}
                                      </span>
                                      {' · '}
                                      {person.model || '未知模型'}
                                    </span>
                                  </button>
                                  {(onEditEmployee || onMoveEmployee || onToggleEmployeeEnabled) && (
                                    <Menu
                                      align="end"
                                      trigger={
                                        <button
                                          type="button"
                                          aria-label={`${person.name} 成员操作`}
                                          className="cw-shell__menu-trigger"
                                          disabled={!canWrite}
                                        >
                                          ⋯
                                        </button>
                                      }
                                      items={[
                                        ...(onEditEmployee
                                          ? [{
                                              id: 'edit',
                                              label: '编辑员工',
                                              onSelect: () => {
                                                onSelectEmployee?.(person.id)
                                                onEditEmployee(person.id)
                                              },
                                            }]
                                          : []),
                                        ...(onMoveEmployee
                                          ? [{
                                              id: 'move',
                                              label: '移至其他岗位',
                                              disabled: positions.length <= 1,
                                              onSelect: () => onMoveEmployee(person.id),
                                            }]
                                          : []),
                                        ...(onToggleEmployeeEnabled
                                          ? [{
                                              id: 'toggle',
                                              label: person.enabled ? '停用' : '启用',
                                              onSelect: () => onToggleEmployeeEnabled(person.id, !person.enabled),
                                            }]
                                          : []),
                                      ]}
                                    />
                                  )}
                                </div>
                              </SettingsRow>
                            )
                          })
                        )}
                      </SettingsGroup>
                    </section>
                  )
                })
              )}
            </div>
          )
        })}
      </>
    )}
    {pending.some(row => row.owner === unassigned) && (() => {
      const unassignedRows = pending.filter(row => row.owner === unassigned)
      const hasExec = unassignedRows.some(row => row.unassignedReason === 'execution_dimension')
      const hasNoMgr = unassignedRows.some(row => row.unassignedReason !== 'execution_dimension')
      const reasonText = hasExec && !hasNoMgr
        ? '负责人员所在岗位属于控制执行维度'
        : hasExec && hasNoMgr
          ? '部分待办缺少负责的项目经理，或负责人员所在岗位属于控制执行维度'
          : '数据里没有负责的项目经理'
      return (
        <section className="cw-shell__position">
          <SettingsGroup title="未归属管理岗"><SettingsRow label="归属原因">{reasonText}</SettingsRow></SettingsGroup>
          {entry(unassigned)}
        </section>
      )
    })()}
    <Panel title="项目材料（只读）"><DataTable items={project.materials ?? []} aria-label="项目材料（只读）"
      getRowId={m => m.path} columns={[{ header: '路径', render: m => m.path, width: '2fr' },
        { header: '大小', render: m => m.bytes + ' 字节' }, { header: '版本', render: m => m.version.slice(0, 8) }]} /></Panel>
  </div></div>
}

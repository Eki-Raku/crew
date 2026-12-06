import { Button, ChannelIcon, channelShortName, DataTable, EmptyState, formatCompactCount, IconCompass, IconTerminal, Menu, Panel, SettingsGroup, SettingsRow, StatusBadge, StatusSquare } from '@/ui'
import type { EmployeeGroup } from '@/features/types'
import type { SnapProject } from '@/frame/chrome'
import { deriveEmployeeStatus } from './employeeStatus'
import { groupLabel } from './labels'
import { type WorkRow, unassigned } from './deskData'

const GROUP_SECTIONS: Array<{
  group: EmployeeGroup
  title: string
  description: string
  emptyMessage: string
  addAriaLabel: string
}> = [
  {
    group: 'management',
    title: '管理组',
    description: '负责沟通、派发与验收',
    emptyMessage: '管理组暂无成员',
    addAriaLabel: '向管理组添加员工',
  },
  {
    group: 'execution',
    title: '执行组',
    description: '负责领取、执行与交付',
    emptyMessage: '执行组暂无成员',
    addAriaLabel: '向执行组添加员工',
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
  onCreateEmployee,
  onCreateEmployeeInGroup,
  onEditEmployee,
  onChangeEmployeeGroup,
  onToggleEmployeeEnabled,
  canWrite = true,
}: {
  project?: SnapProject
  emptyProject?: boolean
  rows?: WorkRow[]
  onDesk?: (id: string) => void
  onSelectEmployee?: (id: string) => void
  onCreateProject?: () => void
  onCreatePosition?: (defaultGroup?: EmployeeGroup) => void
  onEditPosition?: (positionId: string) => void
  onArchivePosition?: (positionId: string) => void
  onCreateEmployee?: () => void
  onCreateEmployeeInGroup?: (group: EmployeeGroup) => void
  onEditEmployee?: (employeeId: string) => void
  onChangeEmployeeGroup?: (employeeId: string, targetGroup: EmployeeGroup) => void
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
            message="创建或导入项目后，可在这里管理团队成员与岗位库。"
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
  const positions = (project.positions ?? []).filter((p) => !p.archived)
  const pending = rows.filter((row) => row.pending)

  const scrollToPositionLibrary = () => {
    const el = document.getElementById('position-library')
    if (el && typeof el.scrollIntoView === 'function') {
      el.scrollIntoView({ behavior: 'smooth', block: 'start' })
    }
  }

  return (
    <div className="cw-shell__page-content">
      <div className="cw-shell__list-container">
        <div className="cw-shell__page-header-row">
          <h1 className="cw-shell__page-title">团队</h1>
          <div className="cw-shell__page-header-actions">
            <Button variant="ghost" size="sm" onClick={scrollToPositionLibrary}>
              岗位库
            </Button>
            {onCreateEmployee && (
              <Button
                variant="primary"
                size="sm"
                disabled={!canWrite}
                title={!canWrite ? '只读预览模式，无法修改' : undefined}
                onClick={onCreateEmployee}
              >
                新建员工
              </Button>
            )}
          </div>
        </div>

        {GROUP_SECTIONS.map((section, sectionIdx) => {
          const isManagement = section.group === 'management'
          const GroupIcon = isManagement ? IconCompass : IconTerminal
          const groupMembers = employees.filter((e) =>
            isManagement ? e.group === 'management' : e.group !== 'management',
          )
          const sortedMembers = [...groupMembers].sort((a, b) => Number(!a.enabled) - Number(!b.enabled))
          const enabledCount = groupMembers.filter((e) => e.enabled).length
          const disabledCount = groupMembers.length - enabledCount

          return (
            <section
              key={section.group}
              className={`cw-shell__group-section${sectionIdx > 0 ? ' cw-shell__group-section--divided' : ''}`}
              data-group={section.group}
            >
              <div className="cw-shell__group-header">
                <div className="cw-shell__group-title-group">
                  <GroupIcon size={14} className="cw-shell__group-icon" aria-hidden="true" />
                  <span className="cw-shell__group-title">{section.title}</span>
                  <span className="cw-shell__group-count">
                    {formatCompactCount(enabledCount)} 人
                    {disabledCount > 0 ? ` · ${formatCompactCount(disabledCount)} 已停用` : ''}
                  </span>
                  <span className="cw-shell__group-desc">{section.description}</span>
                </div>
                {onCreateEmployeeInGroup && (
                  <Button
                    variant="ghost"
                    size="sm"
                    disabled={!canWrite}
                    title={!canWrite ? '只读预览模式，无法修改' : undefined}
                    aria-label={section.addAriaLabel}
                    onClick={() => onCreateEmployeeInGroup(section.group)}
                  >
                    添加员工
                  </Button>
                )}
              </div>

              {sortedMembers.length === 0 ? (
                <div className="cw-shell__group-empty">
                  <span className="cw-shell__group-empty-text">{section.emptyMessage}</span>
                  {onCreateEmployeeInGroup && (
                    <Button
                      variant="ghost"
                      size="sm"
                      disabled={!canWrite}
                      title={!canWrite ? '只读预览模式，无法修改' : undefined}
                      onClick={() => onCreateEmployeeInGroup(section.group)}
                    >
                      添加员工
                    </Button>
                  )}
                </div>
              ) : (
                <SettingsGroup>
                  {sortedMembers.map((person) => {
                    const { status } = deriveEmployeeStatus(person, project)
                    const pos = positions.find((p) => p.id === person.positionId) ??
                      project.positions?.find((p) => p.id === person.positionId)
                    const channel = project.channels.find((c) => c.id === person.channelId)
                    const channelFullName = channel?.name ?? '未知渠道'
                    const memberPendingCount = pending.filter((row) => row.owner === person.id).length
                    const targetGroup: EmployeeGroup = person.group === 'management' ? 'execution' : 'management'

                    return (
                      <SettingsRow key={person.id} label="" className="cw-shell__member">
                        <div className="cw-shell__member-row" data-disabled={!person.enabled || undefined}>
                          <button type="button" onClick={() => onSelectEmployee?.(person.id)}>
                            <StatusSquare employeeId={person.id} employeeName={person.name} status={status} size={16} />
                            <strong>{person.name}</strong>
                            {pos && (
                              <span
                                className="cw-shell__tag"
                                title={pos.prompt?.trim() ? pos.prompt.trim().split('\n')[0] : pos.name}
                              >
                                {pos.name}
                              </span>
                            )}
                            {!person.enabled && <span className="cw-shell__disabled-badge">已停用</span>}
                            <span className="cw-shell__member-status">
                              <StatusBadge status={status} />
                            </span>
                            <span className="cw-shell__member-meta" title={`${channelFullName} · ${person.model || '未知模型'}`}>
                              <span className="cw-shell__channel-inline" title={channelFullName}>
                                {channel && <ChannelIcon id={channel.id} provider={channel.provider} size={14} />}
                                {channel ? channelShortName(channel) : '未知渠道'}
                              </span>
                              {' · '}
                              {person.model || '未知模型'}
                            </span>
                          </button>

                          <div
                            className="cw-shell__member-actions"
                            onClick={(e) => e.stopPropagation()}
                            onKeyDown={(e) => e.stopPropagation()}
                          >
                            {isManagement && (
                              <span className="cw-shell__desk-entry">
                                <Button size="sm" variant="secondary" onClick={() => onDesk?.(person.id)}>
                                  待办 {formatCompactCount(memberPendingCount)}
                                </Button>
                              </span>
                            )}
                            {(onEditEmployee || onChangeEmployeeGroup || onToggleEmployeeEnabled) && (
                              <Menu
                                align="end"
                                trigger={
                                  <button
                                    type="button"
                                    aria-label={`${person.name} 成员操作`}
                                    className="cw-shell__menu-trigger"
                                    disabled={!canWrite}
                                    title={!canWrite ? '只读预览模式，无法修改' : undefined}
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
                                  ...(onChangeEmployeeGroup
                                    ? [{
                                        id: 'switch-group',
                                        label: `移至${groupLabel(targetGroup)}`,
                                        onSelect: () => onChangeEmployeeGroup(person.id, targetGroup),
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
                        </div>
                      </SettingsRow>
                    )
                  })}
                </SettingsGroup>
              )}
            </section>
          )
        })}

        {pending.some((row) => row.owner === unassigned) && (() => {
          const unassignedRows = pending.filter((row) => row.owner === unassigned)
          const hasExec = unassignedRows.some((row) => row.unassignedReason === 'execution_group')
          const hasNoMgr = unassignedRows.some((row) => row.unassignedReason !== 'execution_group')
          const reasonText = hasExec && !hasNoMgr
            ? '负责成员当前属于执行组'
            : hasExec && hasNoMgr
              ? '部分待办缺少负责的管理组成员，或负责成员当前属于执行组'
              : '数据里没有负责的管理组成员'
          return (
            <section className="cw-shell__position">
              <SettingsGroup
                title="未归属管理组"
                headerAction={
                  <Button size="sm" variant="secondary" onClick={() => onDesk?.(unassigned)}>
                    待办 {formatCompactCount(unassignedRows.length)}
                  </Button>
                }
              >
                <SettingsRow label="归属原因">{reasonText}</SettingsRow>
              </SettingsGroup>
            </section>
          )
        })()}

        <section id="position-library" className="cw-shell__position-library">
          <SettingsGroup
            title={`岗位库 · ${formatCompactCount(positions.length)} 个岗位`}
            headerAction={
              onCreatePosition ? (
                <Button
                  variant="ghost"
                  size="sm"
                  disabled={!canWrite}
                  title={!canWrite ? '只读预览模式，无法修改' : undefined}
                  onClick={() => onCreatePosition()}
                >
                  新建岗位
                </Button>
              ) : undefined
            }
          >
            {positions.length === 0 ? (
              <div className="cw-shell__group-empty cw-shell__group-empty--inline">
                <span className="cw-shell__group-empty-text">
                  还没有岗位，点击新建岗位或在新建员工时就地创建
                </span>
                {onCreatePosition && (
                  <Button
                    variant="ghost"
                    size="sm"
                    disabled={!canWrite}
                    title={!canWrite ? '只读预览模式，无法修改' : undefined}
                    onClick={() => onCreatePosition()}
                  >
                    新建岗位
                  </Button>
                )}
              </div>
            ) : (
              positions.map((position) => {
                const posMembers = employees.filter((e) => e.positionId === position.id)
                const enabledCount = posMembers.filter((e) => e.enabled).length
                const disabledCount = posMembers.length - enabledCount
                const promptText = position.prompt?.trim() ?? ''
                return (
                  <SettingsRow key={position.id} label="" className="cw-shell__position-lib-row">
                    <div className="cw-shell__position-lib-inner">
                      <div className="cw-shell__position-lib-left">
                        <strong className="cw-shell__position-lib-name">{position.name}</strong>
                        <span className="cw-shell__tag">建议：{groupLabel(position.defaultGroup)}</span>
                      </div>
                      <span
                        className="cw-shell__position-lib-prompt"
                        title={promptText || '未填写岗位提示词'}
                      >
                        {promptText || '未填写岗位提示词'}
                      </span>
                      <div className="cw-shell__position-lib-right">
                        <span className="cw-shell__position-lib-count">
                          {formatCompactCount(enabledCount)} 人
                          {disabledCount > 0 ? ` · ${formatCompactCount(disabledCount)} 停用` : ''}
                        </span>
                        {onEditPosition && (
                          <Button
                            variant="ghost"
                            size="sm"
                            disabled={!canWrite}
                            title={!canWrite ? '只读预览模式，无法修改' : undefined}
                            onClick={() => onEditPosition(position.id)}
                          >
                            编辑
                          </Button>
                        )}
                        {(onEditPosition || onArchivePosition) && (
                          <Menu
                            align="end"
                            trigger={
                              <button
                                type="button"
                                aria-label={`${position.name} 岗位操作`}
                                className="cw-shell__menu-trigger"
                                disabled={!canWrite}
                                title={!canWrite ? '只读预览模式，无法修改' : undefined}
                              >
                                ⋯
                              </button>
                            }
                            items={[
                              ...(onEditPosition
                                ? [{ id: 'edit-position', label: '编辑岗位', onSelect: () => onEditPosition(position.id) }]
                                : []),
                              ...(onArchivePosition
                                ? [{ id: 'archive-position', label: '归档岗位', danger: true, onSelect: () => onArchivePosition(position.id) }]
                                : []),
                            ]}
                          />
                        )}
                      </div>
                    </div>
                  </SettingsRow>
                )
              })
            )}
          </SettingsGroup>
        </section>

        <Panel title="项目材料（只读）">
          <DataTable
            items={project.materials ?? []}
            aria-label="项目材料（只读）"
            getRowId={(m) => m.path}
            columns={[
              { header: '路径', render: (m) => m.path, width: '2fr' },
              { header: '大小', render: (m) => m.bytes + ' 字节' },
              { header: '版本', render: (m) => m.version.slice(0, 8) },
            ]}
          />
        </Panel>
      </div>
    </div>
  )
}

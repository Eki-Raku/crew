import { Button, ChannelIcon, channelShortName, DataTable, EmptyState, formatCompactCount, Menu, Panel, SettingsGroup, SettingsRow, StatusBadge, StatusSquare } from '@/ui'
import type { SnapProject } from '@/frame/chrome'
import { deriveEmployeeStatus } from './employeeStatus'
import { type WorkRow, unassigned } from './deskData'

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
  onCreatePosition?: () => void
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
          onClick={onCreatePosition}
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
              onClick={onCreatePosition}
            >
              新建岗位
            </Button>
          ) : undefined
        }
      />
    ) : (
      <>
        {positions.map(position => {
          const members = employees.filter(e => e.positionId === position.id)
          const sortedMembers = [...members].sort((a, b) => Number(!a.enabled) - Number(!b.enabled))
          const enabledCount = members.filter(e => e.enabled).length
          const disabledCount = members.length - enabledCount
          const groupTitle = disabledCount > 0
            ? `${position.name} · ${formatCompactCount(enabledCount)} 人 · ${formatCompactCount(disabledCount)} 已停用`
            : `${position.name} · ${formatCompactCount(enabledCount)} 人`
          const management = members.some(e => managers.has(e.id)) || /项目经理|协调员/.test(position.name)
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

          return <section key={position.id} className="cw-shell__position">
            <SettingsGroup
              title={groupTitle}
              headerAction={
                management || positionMenu ? (
                  <>
                    {management && entry(position.id)}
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
                sortedMembers.map(person => {
                  const { status } = deriveEmployeeStatus(person, project)
                  const channel = project.channels.find(c => c.id === person.channelId)
                  const channelFullName = channel?.name ?? '未知渠道'
                  return <SettingsRow key={person.id} label="" className="cw-shell__member">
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
                })
              )}
            </SettingsGroup>
          </section>
        })}
      </>
    )}
    {pending.some(row => row.owner === unassigned) && <section className="cw-shell__position">
      <SettingsGroup title="未归属管理岗"><SettingsRow label="归属原因">数据里没有负责的项目经理</SettingsRow></SettingsGroup>
      {entry(unassigned)}</section>}
    <Panel title="项目材料（只读）"><DataTable items={project.materials ?? []} aria-label="项目材料（只读）"
      getRowId={m => m.path} columns={[{ header: '路径', render: m => m.path, width: '2fr' },
        { header: '大小', render: m => m.bytes + ' 字节' }, { header: '版本', render: m => m.version.slice(0, 8) }]} />
      {!project.materials?.length && <p>暂无</p>}</Panel>
  </div></div>
}

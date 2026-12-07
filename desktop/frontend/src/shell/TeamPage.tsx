/** 全局团队页（§19.3-四，多团队切换 + 管理组/执行组自动分栏 + 空缺槽位一键建人） */
import { useMemo, useState } from 'react'
import {
  Button,
  ChannelIcon,
  channelShortName,
  DataTable,
  EmptyState,
  Menu,
  Panel,
  Popover,
  SearchInput,
  StatusBadge,
  StatusSquare,
  formatCompactCount,
} from '@/ui'
import type { DataTableColumn } from '@/ui'
import type { SnapProject } from '@/frame/chrome'
import type {
  Channel,
  Employee,
  MasterOverview,
  OnboardingStatus,
  Position,
  Team,
} from '@/features/types'
import { IconCircle, IconMoreHorizontal, Users } from '@/ui/icons'
import { deriveEmployeeStatus } from './employeeStatus'
import { employeeGroup } from './labels'
import { OnboardingBanner } from './OnboardingBanner'

export interface TeamPageProps {
  hasBridge?: boolean
  canWrite?: boolean
  project?: SnapProject
  teams: Team[]
  positions: Position[]
  employees: Employee[]
  channels: Channel[]
  onboarding?: OnboardingStatus | null
  overview?: MasterOverview | null
  selectedTeamId?: string
  selectedEmployeeId?: string
  pendingCountByEmployee?: Record<string, number>
  onSelectTeam: (teamId: string) => void
  onSelectEmployee?: (employeeId: string) => void
  onOpenDesk?: (employeeId: string) => void
  onCreateTeam?: () => void
  onEditTeam?: (teamId: string) => void
  onArchiveTeam?: (teamId: string) => void
  onAddExistingMember?: (teamId: string, employeeId: string) => void
  onRemoveMember?: (teamId: string, employeeId: string) => void
  onCreateEmployeeForRole?: (positionId: string, teamId: string) => void
  onEditEmployee?: (employeeId: string) => void
  onGoChannels?: () => void
  onCreateEmployee?: () => void
}

export function TeamPage({
  hasBridge = true,
  canWrite = true,
  project,
  teams,
  positions,
  employees,
  channels,
  onboarding,
  overview,
  selectedTeamId,
  selectedEmployeeId,
  pendingCountByEmployee = {},
  onSelectTeam,
  onSelectEmployee,
  onOpenDesk,
  onCreateTeam,
  onEditTeam,
  onArchiveTeam,
  onAddExistingMember,
  onRemoveMember,
  onCreateEmployeeForRole,
  onEditEmployee,
  onGoChannels,
  onCreateEmployee,
}: TeamPageProps) {
  const [addMemberOpen, setAddMemberOpen] = useState(false)
  const [memberSearch, setMemberSearch] = useState('')
  const [vacantPopoverPosId, setVacantPopoverPosId] = useState<string | null>(null)

  const activeTeams = useMemo(() => teams.filter((t) => !t.archived), [teams])
  const posMap = useMemo(() => new Map(positions.map((p) => [p.id, p])), [positions])
  const empMap = useMemo(() => new Map(employees.map((e) => [e.id, e])), [employees])
  const channelMap = useMemo(() => new Map(channels.map((c) => [c.id, c])), [channels])

  const selectedTeam =
    activeTeams.find((t) => t.id === selectedTeamId) ?? activeTeams[0]

  const getTeamStats = (team: Team) => {
    let mgmtCount = 0
    let execCount = 0
    const filledPosIds = new Set<string>()
    for (const m of team.members) {
      const emp = empMap.get(m.employee_id)
      if (!emp) continue
      const grp = employeeGroup(emp, posMap) ?? m.group ?? 'execution'
      if (grp === 'management') mgmtCount += 1
      else execCount += 1
      if (emp.enabled) filledPosIds.add(emp.position_id)
    }
    const vacantCount = team.roles.filter((r) => !filledPosIds.has(r.position_id)).length
    const ovTeam = overview?.teams.find((ot) => ot.id === team.id)
    return {
      mgmtCount,
      execCount,
      vacantCount,
      tasksCount: ovTeam?.tasks.total ?? 0,
    }
  }

  const firstTeamVacant = activeTeams[0] ? getTeamStats(activeTeams[0]).vacantCount : 7

  if (!hasBridge && activeTeams.length === 0) {
    return (
      <div className="cw-shell__team-page">
        <div className="cw-shell__page-header-row">
          <h1 className="cw-shell__page-title">团队</h1>
        </div>
        <EmptyState
          icon={<Users size={16} />}
          title="未连接桌面宿主"
          message="请在 Crew 桌面窗口中打开以管理团队模板。"
        />
      </div>
    )
  }

  if (activeTeams.length === 0) {
    return (
      <div className="cw-shell__team-page">
        <div className="cw-shell__page-header-row">
          <h1 className="cw-shell__page-title">团队</h1>
        </div>
        <OnboardingBanner
          onboarding={onboarding}
          vacantCount={7}
          onGoChannels={() => onGoChannels?.()}
          onCreateEmployee={() => onCreateEmployee?.()}
          onGoTeam={() => undefined}
        />
        <EmptyState
          icon={<Users size={16} />}
          title="还没有团队"
          message="创建团队模板并配置岗位槽位，即可在项目任务中整体调用。"
          action={
            onCreateTeam ? (
              <Button
                variant="primary"
                disabled={!canWrite}
                title={!canWrite ? '只读预览模式，无法修改' : undefined}
                onClick={onCreateTeam}
              >
                新建团队
              </Button>
            ) : undefined
          }
        />
      </div>
    )
  }

  const teamColumns: DataTableColumn<Team>[] = [
    {
      header: '团队名称',
      render: (t) => (
        <span className="cw-shell__team-name-cell">
          <span className="cw-shell__team-name-text">{t.name}</span>
          {t.preset && <span className="cw-shell__tag">预置</span>}
        </span>
      ),
    },
    {
      header: '管理组',
      align: 'right',
      width: '84px',
      render: (t) => (
        <span className="cw-shell__tabular">{formatCompactCount(getTeamStats(t).mgmtCount)} 人</span>
      ),
    },
    {
      header: '执行组',
      align: 'right',
      width: '84px',
      render: (t) => (
        <span className="cw-shell__tabular">{formatCompactCount(getTeamStats(t).execCount)} 人</span>
      ),
    },
    {
      header: '空缺岗位',
      align: 'right',
      width: '92px',
      render: (t) => {
        const vacant = getTeamStats(t).vacantCount
        return (
          <span className={vacant > 0 ? 'cw-shell__status-waiting cw-shell__tabular' : 'cw-shell__tabular'}>
            {vacant > 0 ? `${formatCompactCount(vacant)} 空缺` : '0'}
          </span>
        )
      },
    },
    {
      header: '关联任务',
      align: 'right',
      width: '84px',
      render: (t) => (
        <span className="cw-shell__tabular">{formatCompactCount(getTeamStats(t).tasksCount)}</span>
      ),
    },
  ]

  const memberIdsInSelected = new Set(selectedTeam.members.map((m) => m.employee_id))
  const teamMembers = selectedTeam.members
    .map((m) => empMap.get(m.employee_id))
    .filter((e): e is Employee => Boolean(e))
    .sort((a, b) => Number(!a.enabled) - Number(!b.enabled))

  const mgmtMembers = teamMembers.filter(
    (e) => (employeeGroup(e, posMap) ?? 'execution') === 'management',
  )
  const execMembers = teamMembers.filter(
    (e) => (employeeGroup(e, posMap) ?? 'execution') === 'execution',
  )

  const filledEnabledPositions = new Set(
    teamMembers.filter((e) => e.enabled).map((e) => e.position_id),
  )

  const mgmtVacants = selectedTeam.roles
    .map((r) => posMap.get(r.position_id))
    .filter((p): p is Position => p !== undefined && !p.archived && p.group === 'management' && !filledEnabledPositions.has(p.id))

  const execVacants = selectedTeam.roles
    .map((r) => posMap.get(r.position_id))
    .filter((p): p is Position => p !== undefined && !p.archived && p.group === 'execution' && !filledEnabledPositions.has(p.id))

  const unjoinedEnabledEmployees = employees.filter(
    (e) => e.enabled && !memberIdsInSelected.has(e.id),
  )

  const filteredUnjoined = unjoinedEnabledEmployees.filter((e) => {
    const q = memberSearch.trim().toLowerCase()
    if (!q) return true
    const pos = posMap.get(e.position_id)
    return (
      e.name.toLowerCase().includes(q) ||
      (pos?.name.toLowerCase().includes(q) ?? false)
    )
  })

  const renderMemberRow = (emp: Employee, isManagement: boolean) => {
    const pos = posMap.get(emp.position_id)
    const ch = channelMap.get(emp.channel_id)
    const chShort = ch ? channelShortName(ch) : emp.channel_id || '未知'
    const snapEmp = project?.employees?.find((se) => se.id === emp.id)
    const activity = snapEmp && project ? deriveEmployeeStatus(snapEmp, project) : undefined
    const pendingCount = pendingCountByEmployee[emp.id] ?? 0

    return (
      <div
        key={emp.id}
        className="cw-shell__team-member-row"
        data-selected={selectedEmployeeId === emp.id || undefined}
        data-disabled={!emp.enabled || undefined}
        onClick={() => onSelectEmployee?.(emp.id)}
      >
        <div className="cw-shell__team-member-main">
          <StatusSquare
            employeeId={emp.id}
            employeeName={emp.name}
            model={emp.model || undefined}
            provider={ch?.provider}
            channelId={emp.channel_id}
            status={activity ? activity.status : emp.enabled ? 'idle' : 'unknown'}
            size={16}
          />
          <span className="cw-shell__team-member-name">{emp.name}</span>
          <span className="cw-shell__tag">{pos?.name ?? emp.position_name ?? '未知岗位'}</span>
          {!emp.enabled && <span className="cw-shell__disabled-badge">已停用</span>}
          {activity && <StatusBadge status={activity.status} />}
          <span className="cw-shell__team-member-channel" title={ch?.name ?? chShort}>
            {ch && <ChannelIcon id={ch.id} provider={ch.provider} size={14} />}
            <span>
              {chShort}
              {emp.model ? ` · ${emp.model}` : ''}
            </span>
          </span>
        </div>

        <div className="cw-shell__team-member-actions" onClick={(e) => e.stopPropagation()}>
          {isManagement && onOpenDesk && (
            <Button
              variant="secondary"
              size="sm"
              onClick={() => onOpenDesk(emp.id)}
            >
              待办 {formatCompactCount(pendingCount)}
            </Button>
          )}
          <Menu
            align="end"
            trigger={
              <button
                type="button"
                className="ui-icon-button ui-icon-button--sm"
                aria-label={`${emp.name} 团队操作`}
                disabled={!canWrite}
              >
                <IconMoreHorizontal size={14} />
              </button>
            }
            groups={[
              {
                items: [
                  ...(onEditEmployee
                    ? [
                        {
                          id: 'edit',
                          label: '编辑员工',
                          onSelect: () => onEditEmployee(emp.id),
                        },
                      ]
                    : []),
                  ...(onRemoveMember
                    ? [
                        {
                          id: 'remove',
                          label: '移出团队',
                          onSelect: () => onRemoveMember(selectedTeam.id, emp.id),
                        },
                      ]
                    : []),
                ],
              },
            ]}
          />
        </div>
      </div>
    )
  }

  const renderVacantRow = (pos: Position) => {
    const candidatesForRole = unjoinedEnabledEmployees.filter((e) => e.position_id === pos.id)
    return (
      <div key={`vacant-${pos.id}`} className="cw-shell__team-vacant-row">
        <div className="cw-shell__team-vacant-main">
          <IconCircle size={14} className="cw-shell__status-muted-icon" />
          <span className="cw-shell__team-vacant-name">{pos.name}</span>
          <span className="cw-shell__tag">空缺</span>
        </div>
        <div className="cw-shell__team-vacant-actions">
          {candidatesForRole.length > 0 && onAddExistingMember && (
            <Popover
              open={vacantPopoverPosId === pos.id}
              onOpenChange={(nextOpen) => setVacantPopoverPosId(nextOpen ? pos.id : null)}
              align="end"
              trigger={
                <Button variant="ghost" size="sm" disabled={!canWrite}>
                  选已有员工
                </Button>
              }
            >
              <div className="cw-shell__popover-picker">
                <div className="cw-shell__popover-picker-title">选择「{pos.name}」加入团队</div>
                {candidatesForRole.map((cand) => (
                  <button
                    key={cand.id}
                    type="button"
                    className="cw-shell__popover-picker-item"
                    onClick={() => {
                      onAddExistingMember(selectedTeam.id, cand.id)
                      setVacantPopoverPosId(null)
                    }}
                  >
                    <span>{cand.name}</span>
                    <span className="cw-shell__popover-picker-meta">
                      {channelMap.get(cand.channel_id)?.name ?? cand.channel_id}
                    </span>
                  </button>
                ))}
              </div>
            </Popover>
          )}
          {onCreateEmployeeForRole && (
            <Button
              variant="ghost"
              size="sm"
              disabled={!canWrite}
              aria-label={`用「${pos.name}」岗位创建员工并加入「${selectedTeam.name}」`}
              onClick={() => onCreateEmployeeForRole(pos.id, selectedTeam.id)}
            >
              创建员工并加入
            </Button>
          )}
        </div>
      </div>
    )
  }

  return (
    <div className="cw-shell__team-page">
      <div className="cw-shell__page-header-row">
        <h1 className="cw-shell__page-title">团队</h1>
        {onCreateTeam && (
          <Button
            variant="primary"
            size="sm"
            disabled={!canWrite}
            title={!canWrite ? '只读预览模式，无法修改' : undefined}
            onClick={onCreateTeam}
          >
            新建团队
          </Button>
        )}
      </div>

      <OnboardingBanner
        onboarding={onboarding}
        vacantCount={firstTeamVacant}
        onGoChannels={() => onGoChannels?.()}
        onCreateEmployee={() => onCreateEmployee?.()}
        onGoTeam={() => onSelectTeam(activeTeams[0].id)}
      />

      <Panel
        title="全部团队"
        headerAction={
          <span className="cw-shell__panel-count">{formatCompactCount(activeTeams.length)} 个</span>
        }
      >
        <DataTable
          columns={teamColumns}
          items={activeTeams}
          getRowId={(t) => t.id}
          selectedId={selectedTeam.id}
          onRowClick={(t) => onSelectTeam(t.id)}
        />
      </Panel>

      <div className="cw-shell__team-detail">
        <div className="cw-shell__team-detail-header">
          <div>
            <div className="cw-shell__team-detail-title-row">
              <h2 className="cw-shell__team-detail-title">{selectedTeam.name}</h2>
              {selectedTeam.preset && <span className="cw-shell__tag">预置</span>}
            </div>
            {selectedTeam.description && (
              <div className="cw-shell__team-detail-desc">{selectedTeam.description}</div>
            )}
          </div>
          <div className="cw-shell__team-detail-actions">
            {onAddExistingMember && (
              <Popover
                open={addMemberOpen}
                onOpenChange={(nextOpen) => {
                  setAddMemberOpen(nextOpen)
                  if (!nextOpen) setMemberSearch('')
                }}
                align="end"
                trigger={
                  <Button variant="secondary" size="sm" disabled={!canWrite}>
                    添加已有员工
                  </Button>
                }
              >
                <div className="cw-shell__popover-picker">
                  <SearchInput
                    value={memberSearch}
                    onChange={setMemberSearch}
                    placeholder="搜索全局员工"
                  />
                  {filteredUnjoined.length === 0 ? (
                    <div className="cw-shell__panel-muted-line">暂无可添加的启用员工</div>
                  ) : (
                    filteredUnjoined.map((cand) => {
                      const pos = posMap.get(cand.position_id)
                      return (
                        <button
                          key={cand.id}
                          type="button"
                          className="cw-shell__popover-picker-item"
                          onClick={() => {
                            onAddExistingMember(selectedTeam.id, cand.id)
                            setAddMemberOpen(false)
                            setMemberSearch('')
                          }}
                        >
                          <span>{cand.name}</span>
                          <span className="cw-shell__popover-picker-meta">
                            {pos?.name ?? '未知岗位'} ·{' '}
                            {pos?.group === 'management' ? '管理组' : '执行组'}
                          </span>
                        </button>
                      )
                    })
                  )}
                </div>
              </Popover>
            )}
            {onEditTeam && (
              <Button
                variant="ghost"
                size="sm"
                disabled={!canWrite}
                onClick={() => onEditTeam(selectedTeam.id)}
              >
                编辑团队
              </Button>
            )}
            {onArchiveTeam && (
              <Menu
                align="end"
                trigger={
                  <button
                    type="button"
                    className="ui-icon-button ui-icon-button--sm"
                    aria-label="团队更多操作"
                    disabled={!canWrite}
                  >
                    <IconMoreHorizontal size={14} />
                  </button>
                }
                groups={[
                  {
                    items: [
                      ...(onEditTeam
                        ? [{ id: 'edit', label: '编辑团队', onSelect: () => onEditTeam(selectedTeam.id) }]
                        : []),
                      { id: 'archive', label: '归档团队', onSelect: () => onArchiveTeam(selectedTeam.id) },
                    ],
                  },
                ]}
              />
            )}
          </div>
        </div>

        {/* 管理组分区 */}
        <section className="cw-shell__team-group-section" aria-label="管理组">
          <div className="cw-shell__team-group-header">
            <span className="cw-shell__team-group-title">
              管理组 · {formatCompactCount(mgmtMembers.length)} 人 ·{' '}
              {formatCompactCount(mgmtVacants.length)} 空缺
            </span>
            <span className="cw-shell__team-group-hint">
              用户仅与管理组成员对话并由其统筹分派
            </span>
          </div>
          <div className="cw-shell__team-group-rows">
            {mgmtMembers.map((emp) => renderMemberRow(emp, true))}
            {mgmtVacants.map((pos) => renderVacantRow(pos))}
            {mgmtMembers.length === 0 && mgmtVacants.length === 0 && (
              <div className="cw-shell__empty-inline">
                <span>管理组暂无成员或岗位槽位</span>
                {onEditTeam && (
                  <Button variant="ghost" size="sm" onClick={() => onEditTeam(selectedTeam.id)}>
                    编辑团队配置槽位
                  </Button>
                )}
              </div>
            )}
          </div>
        </section>

        {/* 执行组分区 */}
        <section className="cw-shell__team-group-section" aria-label="执行组">
          <div className="cw-shell__team-group-header">
            <span className="cw-shell__team-group-title">
              执行组 · {formatCompactCount(execMembers.length)} 人 ·{' '}
              {formatCompactCount(execVacants.length)} 空缺
            </span>
            <span className="cw-shell__team-group-hint">
              接收管理组负责人派活，独立领取执行并交付
            </span>
          </div>
          <div className="cw-shell__team-group-rows">
            {execMembers.map((emp) => renderMemberRow(emp, false))}
            {execVacants.map((pos) => renderVacantRow(pos))}
            {execMembers.length === 0 && execVacants.length === 0 && (
              <div className="cw-shell__empty-inline">
                <span>执行组暂无成员或岗位槽位</span>
                {onEditTeam && (
                  <Button variant="ghost" size="sm" onClick={() => onEditTeam(selectedTeam.id)}>
                    编辑团队配置槽位
                  </Button>
                )}
              </div>
            )}
          </div>
        </section>
      </div>
    </div>
  )
}

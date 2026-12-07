/** 全局员工页（§19.3-三） */
import { useMemo, useState } from 'react'
import {
  ActivityTime,
  Button,
  ChannelIcon,
  channelShortName,
  EmptyState,
  FilterChips,
  formatCompactCount,
  GroupBySelect,
  GroupedList,
  Menu,
  SearchInput,
  SegmentedControl,
  Select,
  StatusBadge,
  StatusSquare,
  Toolbar,
} from '@/ui'
import { channelQuotaText, type SnapProject } from '@/frame/chrome'
import type {
  Channel,
  Employee,
  EmployeePage,
  OnboardingStatus,
  Position,
  PositionGroup,
  QuotaStatusResult,
  Team,
} from '@/features/types'
import { lowestPctFromStatus } from '@/features/quota'
import { deriveEmployeeStatus } from './employeeStatus'
import { employeeGroup, groupLabel } from './labels'
import { OnboardingBanner } from './OnboardingBanner'
import { modelLabel } from '@/frame/modelLabel'

const groupOptions = [
  { value: 'none', label: '不分组' },
  { value: 'position', label: '按岗位' },
  { value: 'team', label: '按团队' },
  { value: 'group', label: '按分组' },
  { value: 'channel', label: '按渠道' },
]

export interface EmployeesPageProps {
  hasBridge?: boolean
  project?: SnapProject
  employees?: Employee[]
  positions?: Position[]
  teams?: Team[]
  channels?: Channel[]
  onboarding?: OnboardingStatus | null
  directory?: EmployeePage | null
  quotaByChannel?: Record<string, QuotaStatusResult | null>
  preview?: boolean
  onSelectEmployee?: (id: string) => void
  onCreateEmployee?: () => void
  onEditEmployee?: (id: string) => void
  onToggleEmployeeEnabled?: (id: string, enabled?: boolean) => void
  onGoChannels?: () => void
  onGoTeam?: () => void
  canWrite?: boolean
  selectedId?: string
  now?: Date
}

export function EmployeesPage({
  hasBridge = true,
  project,
  employees = [],
  positions = [],
  teams = [],
  channels = [],
  onboarding,
  directory,
  quotaByChannel,
  preview,
  onSelectEmployee,
  onCreateEmployee,
  onEditEmployee,
  onToggleEmployeeEnabled,
  onGoChannels,
  onGoTeam,
  canWrite = true,
  selectedId,
  now = new Date(),
}: EmployeesPageProps) {
  const [groupBy, setGroupBy] = useState('none')
  const [query, setQuery] = useState('')
  const [groupFilter, setGroupFilter] = useState<'all' | PositionGroup>('all')
  const [positionFilter, setPositionFilter] = useState('all')
  const [teamFilter, setTeamFilter] = useState('all')
  const [models, setModels] = useState(new Set<string>())

  const posMap = useMemo(() => new Map(positions.map((p) => [p.id, p])), [positions])
  const channelMap = useMemo(() => new Map(channels.map((c) => [c.id, c])), [channels])
  const activeTeams = useMemo(() => teams.filter((t) => !t.archived), [teams])

  const people = useMemo(() => {
    if (directory) {
      return directory.employees
        .map((person) => {
          const ch = channelMap.get(person.channel_id)
          const channelFullName = person.channel_name || ch?.name || '未知'
          const channelProvider = ch?.provider
          const channelShort =
            channelFullName === '未知' && !person.channel_id
              ? '未知'
              : channelShortName({ id: person.channel_id, name: channelFullName, provider: channelProvider })
          const pos = posMap.get(person.position_id)
          const grp: PositionGroup | undefined = pos?.group ?? person.teams[0]?.group
          const empTeams = person.teams.map((t) => ({ id: t.team_id, name: t.team_name }))
          return {
            id: person.id,
            name: person.name,
            enabled: person.enabled,
            positionId: person.position_id,
            positionName: pos?.name || person.position_name || '未知',
            group: grp,
            groupText: groupLabel(grp),
            teams: empTeams,
            channelId: person.channel_id,
            channelKey: person.channel_key,
            channelName: channelFullName,
            channelShort,
            channelProvider,
            modelLabel: modelLabel(person.model, ch),
            rawModel: person.model || '',
          }
        })
        .sort((a, b) => Number(!a.enabled) - Number(!b.enabled))
    }

    const sourceList: Employee[] =
      employees.length > 0
        ? employees
        : (project?.employees ?? []).map((pe) => ({
            id: pe.id,
            name: pe.name,
            position_id: pe.positionId,
            channel_id: pe.channelId,
            model: pe.model ?? '',
            effort: '',
            instructions: pe.duty ?? '',
            enabled: pe.enabled,
          }))

    return sourceList
      .map((emp) => {
        const pos = posMap.get(emp.position_id)
        const snapPos = project?.positions?.find((p) => p.id === emp.position_id)
        const grp = employeeGroup(emp, posMap) ?? snapPos?.group
        const ch =
          channelMap.get(emp.channel_id) ??
          project?.channels.find((c) => c.id === emp.channel_id)
        const channelFullName = ch?.name || '未知'
        const channelProvider = ch?.provider
        const channelShort =
          channelFullName === '未知' && !emp.channel_id
            ? '未知'
            : channelShortName({ id: emp.channel_id, name: channelFullName, provider: channelProvider })
        const empTeams = activeTeams
          .filter((t) => t.members.some((m) => m.employee_id === emp.id))
          .map((t) => ({ id: t.id, name: t.name }))

        return {
          id: emp.id,
          name: emp.name,
          enabled: emp.enabled,
          positionId: emp.position_id,
          positionName: pos?.name || snapPos?.name || emp.position_name || '未知',
          group: grp,
          groupText: groupLabel(grp),
          teams: empTeams,
          channelId: emp.channel_id,
          channelKey: emp.channel_id,
          channelName: channelFullName,
          channelShort,
          channelProvider,
          modelLabel: modelLabel(emp.model, ch),
          rawModel: emp.model || '',
        }
      })
      .sort((a, b) => Number(!a.enabled) - Number(!b.enabled))
  }, [directory, employees, project, posMap, channelMap, activeTeams])

  const positionOptions = useMemo(() => {
    const seen = new Map<string, string>()
    for (const pos of positions) {
      if (!pos.archived && !seen.has(pos.id)) {
        seen.set(pos.id, pos.name)
      }
    }
    for (const person of people) {
      if (person.positionId && !seen.has(person.positionId)) {
        seen.set(person.positionId, person.positionName)
      }
    }
    return [
      { value: 'all', label: '全部岗位' },
      ...Array.from(seen.entries()).map(([id, name]) => ({ value: id, label: name })),
    ]
  }, [positions, people])

  const teamOptions = useMemo(
    () => [
      { value: 'all', label: '全部团队' },
      ...activeTeams.map((t) => ({ value: t.id, label: t.name })),
      { value: '__unassigned__', label: '未加入团队' },
    ],
    [activeTeams],
  )

  const chips = useMemo(
    () => [...new Set(people.map((person) => person.modelLabel))].map((id) => ({ id, label: id })),
    [people],
  )

  const filtered = useMemo(
    () =>
      people.filter((person) => {
        if (query.trim() && !person.name.toLowerCase().includes(query.trim().toLowerCase())) {
          return false
        }
        if (groupFilter !== 'all' && person.group !== groupFilter) {
          return false
        }
        if (positionFilter !== 'all' && person.positionId !== positionFilter) {
          return false
        }
        if (teamFilter === '__unassigned__') {
          if (person.teams.length > 0) return false
        } else if (teamFilter !== 'all') {
          if (!person.teams.some((t) => t.id === teamFilter)) return false
        }
        if (models.size > 0 && !models.has(person.modelLabel)) {
          return false
        }
        return true
      }),
    [people, query, groupFilter, positionFilter, teamFilter, models],
  )

  type PersonItem = (typeof people)[number]
  const groups = useMemo(() => {
    const map = new Map<
      string,
      { items: PersonItem[]; channelId?: string; channelProvider?: string; channelName?: string }
    >()
    if (groupBy === 'group') {
      for (const label of ['管理组', '执行组', '未知']) {
        const items = filtered.filter((person) => person.groupText === label)
        if (items.length > 0) map.set(label, { items })
      }
      return map
    }
    if (groupBy === 'team') {
      for (const person of filtered) {
        if (person.teams.length === 0) {
          const entry = map.get('未加入团队')
          if (entry) entry.items.push(person)
          else map.set('未加入团队', { items: [person] })
        } else {
          for (const t of person.teams) {
            const entry = map.get(t.name)
            if (entry) entry.items.push(person)
            else map.set(t.name, { items: [person] })
          }
        }
      }
      return map
    }
    for (const person of filtered) {
      let label = '全部员工'
      if (groupBy === 'channel') label = person.channelShort
      if (groupBy === 'position') label = person.positionName
      const entry = map.get(label)
      if (entry) entry.items.push(person)
      else {
        map.set(label, {
          items: [person],
          channelId: person.channelId,
          channelProvider: person.channelProvider,
          channelName: person.channelName,
        })
      }
    }
    return map
  }, [filtered, groupBy])

  const teamVacantCount = useMemo(() => {
    const firstTeam = activeTeams[0]
    if (!firstTeam) return 7
    const memberPosIds = new Set(
      firstTeam.members
        .map((m) => people.find((e) => e.id === m.employee_id)?.positionId)
        .filter(Boolean),
    )
    return firstTeam.roles.filter((r) => !memberPosIds.has(r.position_id)).length
  }, [activeTeams, people])

  const showNotConnected = !hasBridge && people.length === 0 && !directory

  return (
    <div className="cw-shell__page-content">
      <div className="cw-shell__list-container">
        <div className="cw-shell__page-header-row">
          <h1 className="cw-shell__page-title">员工</h1>
          {preview && <small className="cw-shell__preview-badge">预览数据</small>}
        </div>

        <OnboardingBanner
          onboarding={onboarding}
          vacantCount={teamVacantCount}
          onGoChannels={() => onGoChannels?.()}
          onCreateEmployee={() => onCreateEmployee?.()}
          onGoTeam={() => onGoTeam?.()}
        />

        {showNotConnected ? (
          <EmptyState message="未连接桌面宿主" />
        ) : (
          <>
            <Toolbar
              filters={
                <>
                  <GroupBySelect value={groupBy} options={groupOptions} onChange={setGroupBy} />
                  <SearchInput value={query} onChange={setQuery} placeholder="按名字搜索" />
                  <SegmentedControl
                    aria-label="按分组筛选"
                    value={groupFilter}
                    options={[
                      { value: 'all', label: '全部' },
                      { value: 'management', label: '管理组' },
                      { value: 'execution', label: '执行组' },
                    ]}
                    onChange={(val) => {
                      if (val === 'all' || val === 'management' || val === 'execution') {
                        setGroupFilter(val)
                      }
                    }}
                  />
                  <div className="cw-shell__compact-select">
                    <Select
                      aria-label="按岗位筛选"
                      value={positionFilter}
                      options={positionOptions}
                      onChange={setPositionFilter}
                    />
                  </div>
                  <div className="cw-shell__compact-select">
                    <Select
                      aria-label="按团队筛选"
                      value={teamFilter}
                      options={teamOptions}
                      onChange={setTeamFilter}
                    />
                  </div>
                  <FilterChips chips={chips} selected={models} onChange={setModels} />
                </>
              }
              actions={
                <div className="cw-shell__toolbar-actions">
                  <span className="cw-shell__tabular">
                    {formatCompactCount(filtered.length)} / {formatCompactCount(directory?.total ?? people.length)}
                  </span>
                  {onCreateEmployee && (people.length > 0 || Boolean(directory)) && (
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
              }
            />

            {people.length === 0 && !directory ? (
              <EmptyState
                title="还没有员工"
                message="可直接使用预置的敏捷开发岗位创建第一位员工。"
                action={
                  onCreateEmployee ? (
                    <Button
                      variant="primary"
                      disabled={!canWrite}
                      title={!canWrite ? '只读预览模式，无法修改' : undefined}
                      onClick={onCreateEmployee}
                    >
                      新建员工
                    </Button>
                  ) : undefined
                }
              />
            ) : (
              <GroupedList
                itemKey={(person) => person.id}
                groups={Array.from(groups, ([label, entry]) => ({
                  key: label,
                  label,
                  labelIcon:
                    groupBy === 'channel' && entry.channelId ? (
                      <ChannelIcon
                        id={entry.channelId}
                        provider={entry.channelProvider}
                        size={14}
                      />
                    ) : undefined,
                  labelTitle: groupBy === 'channel' ? entry.channelName : undefined,
                  items: entry.items,
                }))}
                className="cw-shell__employees-icon-list"
                emptyLabel="没有匹配的员工"
                renderItem={(person) => {
                  const snapEmp = project?.employees?.find((e) => e.id === person.id)
                  const activity = snapEmp && project ? deriveEmployeeStatus(snapEmp, project) : undefined
                  const ch = channelMap.get(person.channelId) ?? project?.channels.find((c) => c.id === person.channelId)
                  const liveQuota = quotaByChannel?.[person.channelKey] ?? quotaByChannel?.[person.channelId]
                  const livePct = lowestPctFromStatus(liveQuota)
                  const teamSummary =
                    person.teams.length === 0
                      ? '未加入团队'
                      : person.teams.length === 1
                        ? person.teams[0].name
                        : `${person.teams[0].name} 等 ${formatCompactCount(person.teams.length)} 个团队`

                  return (
                    <div
                      className="cw-shell__employee-row-wrap"
                      data-disabled={!person.enabled || undefined}
                    >
                      <button
                        type="button"
                        className="cw-shell__employee-icon-item"
                        aria-pressed={person.id === selectedId}
                        onClick={() => onSelectEmployee?.(person.id)}
                      >
                        <StatusSquare
                          employeeId={person.id}
                          employeeName={person.name}
                          model={person.rawModel || undefined}
                          provider={channels.find((c) => c.id === person.channelId)?.provider}
                          channelId={person.channelId}
                          status={activity ? activity.status : person.enabled ? 'idle' : 'unknown'}
                          size={16}
                        />
                        <span className="cw-shell__employee-icon-info">
                          <span className="cw-shell__employee-name-row">
                            <strong className="cw-shell__employee-icon-name">{person.name}</strong>
                            <span className="cw-shell__tag">{person.positionName}</span>
                            {!person.enabled && <span className="cw-shell__disabled-badge">已停用</span>}
                          </span>
                          <span className="cw-shell__employee-icon-meta" title={person.channelName}>
                            <span>{teamSummary}</span>
                            {' · '}
                            {groupBy !== 'group' && (
                              <>
                                <span>{person.groupText}</span>
                                {' · '}
                              </>
                            )}
                            {person.channelId && (
                              <ChannelIcon
                                id={person.channelId}
                                provider={person.channelProvider}
                                size={14}
                              />
                            )}
                            {person.channelShort}
                            {' · '}
                            {person.modelLabel}
                          </span>
                        </span>
                        {activity ? (
                          <>
                            <small>
                              最近活动 <ActivityTime value={activity.lastAt} />
                            </small>
                            <small>
                              额度{' '}
                              {livePct !== null
                                ? `${livePct}%`
                                : ch
                                  ? channelQuotaText(ch, now)
                                  : '未知'}
                            </small>
                            <StatusBadge status={activity.status} />
                          </>
                        ) : (
                          <>
                            <small>{livePct !== null ? `额度 ${livePct}%` : '额度未知'}</small>
                            {ch?.enabled === false && <small>渠道已停用</small>}
                          </>
                        )}
                      </button>
                      {(onEditEmployee || onToggleEmployeeEnabled) && (
                        <div
                          className="cw-shell__employee-row-actions"
                          onClick={(e) => e.stopPropagation()}
                          onKeyDown={(e) => e.stopPropagation()}
                        >
                          {onEditEmployee && (
                            <Button
                              variant="ghost"
                              size="sm"
                              disabled={!canWrite}
                              title={!canWrite ? '只读预览模式，无法修改' : undefined}
                              onClick={() => {
                                onSelectEmployee?.(person.id)
                                onEditEmployee(person.id)
                              }}
                            >
                              编辑
                            </Button>
                          )}
                          <Menu
                            align="end"
                            trigger={
                              <button
                                type="button"
                                aria-label={`${person.name} 操作`}
                                className="cw-shell__menu-trigger"
                                disabled={!canWrite}
                              >
                                ⋯
                              </button>
                            }
                            items={[
                              ...(onEditEmployee
                                ? [
                                    {
                                      id: 'edit',
                                      label: '编辑',
                                      onSelect: () => {
                                        onSelectEmployee?.(person.id)
                                        onEditEmployee(person.id)
                                      },
                                    },
                                  ]
                                : []),
                              ...(onToggleEmployeeEnabled
                                ? [
                                    {
                                      id: 'toggle',
                                      label: person.enabled ? '停用' : '启用',
                                      onSelect: () =>
                                        onToggleEmployeeEnabled(person.id, !person.enabled),
                                    },
                                  ]
                                : []),
                            ]}
                          />
                        </div>
                      )}
                    </div>
                  )
                }}
              />
            )}
          </>
        )}
      </div>
    </div>
  )
}

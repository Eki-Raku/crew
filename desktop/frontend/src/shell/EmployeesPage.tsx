import { useState } from 'react'
import { ActivityTime, Button, ChannelIcon, channelShortName, EmptyState, FilterChips, formatCompactCount, GroupBySelect, GroupedList, Menu, SearchInput, SegmentedControl, StatusBadge, StatusSquare, Toolbar } from '@/ui'
import { channelQuotaText, type SnapProject } from '@/frame/chrome'
import type { EmployeePage, PositionDimension, QuotaStatusResult } from '@/features/types'
import { lowestPctFromStatus, physicalChannelId } from '@/features/quota'
import { deriveEmployeeStatus } from './employeeStatus'
import { dimensionLabel } from './labels'

const groupOptions = [
  { value: 'none', label: '不分组' },
  { value: 'dimension', label: '按维度' },
  { value: 'position', label: '按岗位' },
  { value: 'project', label: '按项目' },
  { value: 'channel', label: '按渠道' },
]

export function EmployeesPage({
  project,
  emptyProject,
  directory,
  quotaByChannel,
  preview,
  onSelectEmployee,
  onCreateProject,
  onCreateEmployee,
  onEditEmployee,
  onToggleEmployeeEnabled,
  canWrite = true,
  selectedId,
  now = new Date(),
}: {
  project?: SnapProject
  emptyProject?: boolean
  directory?: EmployeePage | null
  quotaByChannel?: Record<string, QuotaStatusResult | null>
  preview?: boolean
  onSelectEmployee?: (id: string, projectId?: string) => void
  onCreateProject?: () => void
  onCreateEmployee?: () => void
  onEditEmployee?: (id: string, projectId?: string) => void
  onToggleEmployeeEnabled?: (id: string, projectId?: string, enabled?: boolean) => void
  canWrite?: boolean
  selectedId?: string
  now?: Date
}) {
  const [group, setGroup] = useState('none')
  const [query, setQuery] = useState('')
  const [dimensionFilter, setDimensionFilter] = useState<'all' | PositionDimension>('all')
  const [models, setModels] = useState(new Set<string>())
  const people = directory ? directory.employees.map(person => {
    const channel = person.project_id === project?.id
      ? project?.channels.find(c => c.id === person.channel_id)
      : undefined
    const channelFullName = person.channel_name || channel?.name || '未知'
    const channelProvider = channel?.provider
    const channelShort = channelFullName === '未知' && !person.channel_id
      ? '未知'
      : channelShortName({ id: person.channel_id, name: channelFullName, provider: channelProvider })
    const positionDimension = person.position_dimension
    return {
      ...person, projectName: person.project_name, projectId: person.project_id,
      channelId: person.channel_id, channelName: channelFullName, channelShort, channelProvider,
      positionName: person.position_name, positionDimension, dimensionText: dimensionLabel(positionDimension),
      modelLabel: person.model || '未知模型', snapshot: undefined,
    }
  }) : (project?.employees ?? []).map(person => {
    const channel = project?.channels.find(c => c.id === person.channelId)
    const channelFullName = channel?.name || '未知'
    const channelProvider = channel?.provider
    const channelShort = channelFullName === '未知' && !person.channelId
      ? '未知'
      : channelShortName({ id: person.channelId, name: channelFullName, provider: channelProvider })
    const pos = project?.positions?.find(p => p.id === person.positionId)
    const positionDimension = pos?.dimension
    return {
      ...person, projectName: project?.name || '未知', projectId: project?.id,
      channelName: channelFullName, channelShort, channelProvider,
      positionName: pos?.name || '未知', positionDimension, dimensionText: dimensionLabel(positionDimension),
      modelLabel: person.model || '未知', snapshot: person,
    }
  })
  people.sort((a, b) => Number(!a.enabled) - Number(!b.enabled))
  const chips = [...new Set(people.map(person => person.modelLabel))].map(id => ({ id, label: id }))
  const filtered = people.filter(person => person.name.toLowerCase().includes(query.trim().toLowerCase())
    && (dimensionFilter === 'all' || person.positionDimension === dimensionFilter)
    && (!models.size || models.has(person.modelLabel)))
  const groups = new Map<string, { items: (typeof people)[number][]; channelId?: string; channelProvider?: string; channelName?: string }>()
  if (group === 'dimension') {
    for (const label of ['管理协调', '控制执行', '未知']) {
      const items = filtered.filter(person => person.dimensionText === label)
      if (items.length > 0) groups.set(label, { items })
    }
  } else {
    for (const person of filtered) {
      let label = '全部员工'
      if (group === 'project') label = person.projectName
      if (group === 'channel') label = person.channelShort
      if (group === 'position') label = person.positionName
      const entry = groups.get(label)
      if (entry) entry.items.push(person)
      else groups.set(label, {
        items: [person],
        channelId: person.channelId,
        channelProvider: person.channelProvider,
        channelName: person.channelName,
      })
    }
  }
  return <div className="cw-shell__page-content"><div className="cw-shell__list-container">
    <div className="cw-shell__page-header-row">
      <h1 className="cw-shell__page-title">员工</h1>
      {preview && <small className="cw-shell__preview-badge">预览数据</small>}
    </div>
    {!project && !directory ? (
      <EmptyState
        title={emptyProject ? '本机还没有项目' : undefined}
        message={emptyProject ? '创建或导入项目后，员工目录会显示在这里。' : '未连接桌面宿主'}
        action={
          emptyProject && onCreateProject ? (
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
    ) : <>
      <Toolbar filters={<>
        <GroupBySelect value={group} options={groupOptions} onChange={setGroup} />
        <SearchInput value={query} onChange={setQuery} placeholder="按名字搜索" />
        <SegmentedControl
          aria-label="按维度筛选"
          value={dimensionFilter}
          options={[
            { value: 'all', label: '全部' },
            { value: 'coordination', label: '管理协调' },
            { value: 'execution', label: '控制执行' },
          ]}
          onChange={(val) => {
            if (val === 'all' || val === 'coordination' || val === 'execution') {
              setDimensionFilter(val)
            }
          }}
        />
        <FilterChips chips={chips} selected={models} onChange={setModels} />
      </>} actions={<div className="cw-shell__toolbar-actions">
        <span>{formatCompactCount(filtered.length)} / {formatCompactCount(directory?.total ?? people.length)}</span>
        {onCreateEmployee && project && (people.length > 0 || Boolean(directory)) && (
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
      </div>} />
      {people.length === 0 && !directory && onCreateEmployee ? (
        <EmptyState
          message="这个项目还没有员工"
          action={
            <Button
              variant="primary"
              disabled={!canWrite}
              title={!canWrite ? '只读预览模式，无法修改' : undefined}
              onClick={onCreateEmployee}
            >
              新建员工
            </Button>
          }
        />
      ) : (
      <GroupedList itemKey={person => person.id} groups={Array.from(groups, ([label, entry]) => ({
        key: label,
        label,
        labelIcon: group === 'channel' && entry.channelId ? <ChannelIcon id={entry.channelId} provider={entry.channelProvider} size={14} /> : undefined,
        labelTitle: group === 'channel' ? entry.channelName : undefined,
        items: entry.items,
      }))}
        className="cw-shell__employees-icon-list" emptyLabel={people.length ? '没有匹配的员工' : directory ? '员工目录为空' : '这个项目还没有员工'}
        renderItem={person => {
          const local = person.snapshot
          const activity = local && project ? deriveEmployeeStatus(local, project) : undefined
          const channel = person.projectId === project?.id
            ? project?.channels.find(c => c.id === person.channelId)
            : undefined
          const channelKey = 'channel_key' in person && typeof person.channel_key === 'string' ? person.channel_key : undefined
          const liveQuota =
            (channelKey ? quotaByChannel?.[channelKey] : undefined) ??
            quotaByChannel?.[person.channelId] ??
            (person.projectId ? quotaByChannel?.[physicalChannelId(person.projectId, person.channelId)] : undefined)
          const livePct = lowestPctFromStatus(liveQuota)
          return <div className="cw-shell__employee-row-wrap" data-disabled={!person.enabled || undefined}>
            <button className="cw-shell__employee-icon-item" aria-pressed={person.id === selectedId}
              onClick={() => onSelectEmployee?.(person.id, person.projectId)}>
              {activity && <StatusSquare employeeId={person.id} employeeName={person.name} status={activity.status} size={16} />}
              <span className="cw-shell__employee-icon-info">
                <span className="cw-shell__employee-name-row">
                  <strong className="cw-shell__employee-icon-name">{person.name}</strong>
                  {!person.enabled && <span className="cw-shell__disabled-badge">已停用</span>}
                </span>
                <span className="cw-shell__employee-icon-meta" title={person.channelName}>
                  {person.positionName}
                  {group !== 'dimension' && (
                    <>
                      {' · '}
                      <span className="cw-shell__dimension-badge">{person.dimensionText}</span>
                    </>
                  )}
                  {' · '}
                  {person.channelId && <ChannelIcon id={person.channelId} provider={person.channelProvider} size={14} />}
                  {person.channelShort}
                  {' · '}
                  {person.modelLabel}
                  {directory && group !== 'project' ? ` · ${person.projectName}` : null}
                </span></span>
              {activity && <><small>最近活动 <ActivityTime value={activity.lastAt} /></small>
              <small>额度 {livePct !== null ? `${livePct}%` : channel ? channelQuotaText(channel, now) : '未知'}</small>
              <StatusBadge status={activity.status} /></>}
              {directory && <><small>{livePct !== null ? `额度 ${livePct}%` : '额度未知'}</small>{channel?.enabled === false && <small>渠道已停用</small>}</>}
            </button>
            {(onEditEmployee || onToggleEmployeeEnabled) && (
              <div className="cw-shell__employee-row-actions" onClick={e => e.stopPropagation()} onKeyDown={e => e.stopPropagation()}>
                {onEditEmployee && (
                  <Button
                    variant="ghost"
                    size="sm"
                    disabled={!canWrite}
                    title={!canWrite ? '只读预览模式，无法修改' : undefined}
                    onClick={() => {
                      onSelectEmployee?.(person.id, person.projectId)
                      onEditEmployee(person.id, person.projectId)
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
                      ? [{
                          id: 'edit',
                          label: '编辑',
                          onSelect: () => {
                            onSelectEmployee?.(person.id, person.projectId)
                            onEditEmployee(person.id, person.projectId)
                          },
                        }]
                      : []),
                    ...(onToggleEmployeeEnabled
                      ? [{
                          id: 'toggle',
                          label: person.enabled ? '停用' : '启用',
                          onSelect: () => onToggleEmployeeEnabled(person.id, person.projectId, !person.enabled),
                        }]
                      : []),
                  ]}
                />
              </div>
            )}
          </div>
        }} />
      )}
    </>}
  </div></div>
}

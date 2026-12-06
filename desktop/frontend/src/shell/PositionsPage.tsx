/** 全局岗位池页（§19.3-二） */
import { useMemo, useState } from 'react'
import type { Employee, Position, PositionGroup, Team } from '@/features/types'
import {
  Button,
  EmptyState,
  Menu,
  Panel,
  SearchInput,
  SegmentedControl,
  formatCompactCount,
} from '@/ui'
import { IconCompass, IconMoreHorizontal } from '@/ui/icons'
import { groupLabel } from './labels'

export interface PositionsPageProps {
  hasBridge: boolean
  canWrite: boolean
  positions: Position[]
  employees: Employee[]
  teams: Team[]
  selectedPositionId?: string
  onSelectPosition?: (positionId: string) => void
  onCreatePosition?: (initialGroup?: PositionGroup) => void
  onEditPosition?: (positionId: string) => void
  onArchivePosition?: (positionId: string) => void
}

type GroupFilter = 'all' | PositionGroup

export function PositionsPage({
  hasBridge,
  canWrite,
  positions,
  employees,
  teams,
  selectedPositionId,
  onSelectPosition,
  onCreatePosition,
  onEditPosition,
  onArchivePosition,
}: PositionsPageProps) {
  const [groupFilter, setGroupFilter] = useState<GroupFilter>('all')
  const [search, setSearch] = useState('')

  const activePositions = useMemo(
    () => positions.filter((p) => !p.archived),
    [positions],
  )

  const empCountByPos = useMemo(() => {
    const map = new Map<string, number>()
    for (const emp of employees) {
      map.set(emp.position_id, (map.get(emp.position_id) ?? 0) + 1)
    }
    return map
  }, [employees])

  const teamCountByPos = useMemo(() => {
    const map = new Map<string, number>()
    for (const team of teams) {
      if (team.archived) continue
      for (const role of team.roles) {
        map.set(role.position_id, (map.get(role.position_id) ?? 0) + 1)
      }
    }
    return map
  }, [teams])

  const filtered = useMemo(() => {
    const q = search.trim().toLowerCase()
    return activePositions.filter((p) => {
      if (groupFilter !== 'all' && p.group !== groupFilter) return false
      if (q) {
        const inName = p.name.toLowerCase().includes(q)
        const inPrompt = (p.prompt ?? '').toLowerCase().includes(q)
        if (!inName && !inPrompt) return false
      }
      return true
    })
  }, [activePositions, groupFilter, search])

  const mgmtPositions = useMemo(
    () => filtered.filter((p) => p.group === 'management'),
    [filtered],
  )
  const execPositions = useMemo(
    () => filtered.filter((p) => p.group === 'execution'),
    [filtered],
  )

  if (!hasBridge && activePositions.length === 0) {
    return (
      <div className="cw-shell__positions-page">
        <div className="cw-shell__page-header-row">
          <h1 className="cw-shell__page-title">岗位池</h1>
        </div>
        <EmptyState
          icon={<IconCompass size={16} />}
          title="未连接桌面宿主"
          message="请在 Crew 桌面窗口中打开以管理全局岗位池。"
        />
      </div>
    )
  }

  if (activePositions.length === 0) {
    return (
      <div className="cw-shell__positions-page">
        <div className="cw-shell__page-header-row">
          <h1 className="cw-shell__page-title">岗位池</h1>
        </div>
        <EmptyState
          icon={<IconCompass size={16} />}
          title="岗位池为空"
          message="创建岗位并定义固定分组与岗位提示词，供员工和团队复用。"
          action={
            onCreatePosition ? (
              <Button
                variant="primary"
                disabled={!canWrite}
                title={!canWrite ? '只读预览模式，无法修改' : undefined}
                onClick={() => onCreatePosition('execution')}
              >
                新建岗位
              </Button>
            ) : undefined
          }
        />
      </div>
    )
  }

  const renderGroupSection = (title: string, items: Position[]) => {
    if (items.length === 0) return null
    return (
      <Panel
        title={`${title} · ${formatCompactCount(items.length)} 个岗位`}
      >
        <div className="cw-shell__positions-list">
          {items.map((pos) => {
            const empCount = empCountByPos.get(pos.id) ?? 0
            const teamCount = teamCountByPos.get(pos.id) ?? 0
            const isSelected = selectedPositionId === pos.id
            return (
              <div
                key={pos.id}
                className="cw-shell__position-row"
                data-selected={isSelected || undefined}
                onClick={() => onSelectPosition?.(pos.id)}
              >
                <div className="cw-shell__position-main">
                  <span className="cw-shell__position-name">{pos.name}</span>
                  <span className="cw-shell__tag">{groupLabel(pos.group)}</span>
                  <span className="cw-shell__position-prompt" title={pos.prompt || undefined}>
                    {pos.prompt ? pos.prompt : '未填写岗位提示词'}
                  </span>
                </div>
                <div className="cw-shell__position-trailing">
                  <span className="cw-shell__position-counts cw-shell__tabular">
                    {formatCompactCount(empCount)} 人 · {formatCompactCount(teamCount)} 团队
                  </span>
                  {onEditPosition && (
                    <span onClick={(e) => e.stopPropagation()}>
                      <Button
                        variant="ghost"
                        size="sm"
                        disabled={!canWrite}
                        title={!canWrite ? '只读预览模式，无法修改' : undefined}
                        onClick={() => {
                          onSelectPosition?.(pos.id)
                          onEditPosition(pos.id)
                        }}
                      >
                        编辑
                      </Button>
                    </span>
                  )}
                  {(onEditPosition || onArchivePosition) && (
                    <span onClick={(e) => e.stopPropagation()}>
                      <Menu
                        trigger={
                          <button
                            type="button"
                            className="ui-icon-button ui-icon-button--sm"
                            aria-label={`更多操作：${pos.name}`}
                            disabled={!canWrite}
                          >
                            <IconMoreHorizontal size={14} />
                          </button>
                        }
                        groups={[
                          {
                            items: [
                              ...(onEditPosition
                                ? [
                                    {
                                      id: 'edit',
                                      label: '编辑岗位',
                                      onSelect: () => {
                                        onSelectPosition?.(pos.id)
                                        onEditPosition(pos.id)
                                      },
                                    },
                                  ]
                                : []),
                              ...(onArchivePosition
                                ? [
                                    {
                                      id: 'archive',
                                      label: '归档岗位',
                                      onSelect: () => {
                                        onSelectPosition?.(pos.id)
                                        onArchivePosition(pos.id)
                                      },
                                    },
                                  ]
                                : []),
                            ],
                          },
                        ]}
                      />
                    </span>
                  )}
                </div>
              </div>
            )
          })}
        </div>
      </Panel>
    )
  }

  return (
    <div className="cw-shell__positions-page">
      <div className="cw-shell__page-header-row">
        <h1 className="cw-shell__page-title">岗位池</h1>
        {onCreatePosition && (
          <Button
            variant="primary"
            size="sm"
            disabled={!canWrite}
            title={!canWrite ? '只读预览模式，无法修改' : undefined}
            onClick={() =>
              onCreatePosition(groupFilter === 'management' ? 'management' : 'execution')
            }
          >
            新建岗位
          </Button>
        )}
      </div>

      <div className="cw-shell__positions-toolbar">
        <SegmentedControl
          aria-label="按分组筛选岗位"
          value={groupFilter}
          options={[
            { value: 'all', label: '全部' },
            { value: 'management', label: '管理组' },
            { value: 'execution', label: '执行组' },
          ]}
          onChange={(val) => setGroupFilter(val as GroupFilter)}
        />
        <SearchInput
          value={search}
          placeholder="按岗位名或提示词搜索"
          onChange={setSearch}
        />
        <span className="cw-shell__toolbar-count cw-shell__tabular">
          共 {formatCompactCount(filtered.length)} 个岗位
        </span>
      </div>

      {filtered.length === 0 ? (
        <div className="cw-shell__empty-inline">
          <span>没有匹配的岗位</span>
          <Button
            variant="ghost"
            size="sm"
            onClick={() => {
              setGroupFilter('all')
              setSearch('')
            }}
          >
            清空筛选
          </Button>
        </div>
      ) : (
        <div className="cw-shell__positions-sections">
          {renderGroupSection('管理组', mgmtPositions)}
          {renderGroupSection('执行组', execPositions)}
        </div>
      )}
    </div>
  )
}

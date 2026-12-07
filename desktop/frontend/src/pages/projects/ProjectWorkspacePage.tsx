/** 项目空间 L2：单项目工作区（中栏三分区：统计联动筛选 + 全部任务 + 文档与资产；右栏模块化联动） */
import { Fragment, useMemo, useRef, useState } from 'react'
import {
  ActivityTime,
  Button,
  ChannelIcon,
  EmptyState,
  Panel,
  SearchInput,
  SegmentedControl,
  StatusSquare,
  formatCompactCount,
} from '@/ui'
import { ChevronRight, FileText, FolderOpen, IconChevronDown, IconEdit, IconPlus, MessageSquare } from '@/ui/icons'
import type { Channel, Employee, Position, Team, TokenUsageHistory } from '@/features/types'
import type { SnapCase, SnapProject, SnapTask } from '@/frame/chrome'
import { WorkStatus } from '@/shell/ManagerDesk'
import { workRows, type WorkRow } from '@/shell/deskData'
import { projectTint } from './ProjectMatrixPage'
import './ProjectSpace.css'

export interface ProjectWorkspacePageProps {
  project?: SnapProject
  teams: Team[]
  employees: Employee[]
  positions: Position[]
  channels?: Channel[]
  tokenHistory?: TokenUsageHistory | null
  selectedId?: string
  selectedKind?: string
  onSelect: (id: string, kind: 'case' | 'task') => void
  onOpenConversation?: (caseId: string) => void
  onEditProject?: () => void
  onCreateTask?: () => void
  canWrite: boolean
}

function isRowActive(row: WorkRow, tasksById: Map<string, SnapTask>, casesById: Map<string, SnapCase>): boolean {
  if (row.pending) return true
  if (row.kind === 'case') {
    const c = casesById.get(row.id)
    return c?.state === 'discussing' || c?.state === 'manager_running' || c?.state === 'ready_to_dispatch'
  }
  const t = tasksById.get(row.id)
  return t?.state === 'starting' || t?.state === 'running' || t?.state === 'awaiting_review'
}

export function ProjectWorkspacePage({
  project,
  teams,
  employees,
  positions,
  channels = [],
  tokenHistory,
  selectedId,
  selectedKind,
  onSelect,
  onOpenConversation,
  onEditProject,
  onCreateTask,
  canWrite,
}: ProjectWorkspacePageProps) {
  const [statusFilter, setStatusFilter] = useState<'all' | 'active'>('all')
  const [bindingFilter, setBindingFilter] = useState<'all' | 'team' | 'employee'>('all')
  const [searchQuery, setSearchQuery] = useState('')
  const [expandedCaseIds, setExpandedCaseIds] = useState<Record<string, boolean>>({})
  const tasksSectionRef = useRef<HTMLDivElement>(null)

  const allRows = useMemo(() => (project ? workRows(project) : []), [project])
  const tasksById = useMemo(
    () => new Map((project?.tasks ?? []).map((t) => [t.id, t])),
    [project?.tasks],
  )
  const casesById = useMemo(
    () => new Map((project?.cases ?? []).map((c) => [c.id, c])),
    [project?.cases],
  )
  const teamsById = useMemo(() => new Map(teams.map((t) => [t.id, t])), [teams])
  const empsById = useMemo(() => new Map(employees.map((e) => [e.id, e])), [employees])
  const posById = useMemo(() => new Map(positions.map((p) => [p.id, p])), [positions])

  // 将团队子任务归属到父级任务书，顶层列表统一展示任务书 + 独立单人任务（行内展开查看子任务）
  const subTasksByCaseId = useMemo(() => {
    const map = new Map<string, WorkRow[]>()
    if (!project) return map
    for (const row of allRows) {
      if (row.kind !== 'task') continue
      const task = tasksById.get(row.id)
      const parentCaseId =
        task?.caseId ??
        project.cases.find((c) => c.assignmentTaskIds.includes(row.id))?.id
      if (parentCaseId) {
        const list = map.get(parentCaseId) ?? []
        list.push(row)
        map.set(parentCaseId, list)
      }
    }
    return map
  }, [allRows, tasksById, project])

  const childTaskIdSet = useMemo(() => {
    const ids = new Set<string>()
    for (const list of subTasksByCaseId.values()) {
      for (const r of list) ids.add(r.id)
    }
    return ids
  }, [subTasksByCaseId])

  const topLevelRows = useMemo(
    () => allRows.filter((row) => !(row.kind === 'task' && childTaskIdSet.has(row.id))),
    [allRows, childTaskIdSet],
  )

  const isTopRowActive = useMemo(() => {
    return (row: WorkRow): boolean => {
      if (isRowActive(row, tasksById, casesById)) return true
      if (row.kind === 'case') {
        const subs = subTasksByCaseId.get(row.id) ?? []
        return subs.some((sub) => isRowActive(sub, tasksById, casesById))
      }
      return false
    }
  }, [tasksById, casesById, subTasksByCaseId])

  const activeTopRows = useMemo(
    () => topLevelRows.filter((row) => isTopRowActive(row)),
    [topLevelRows, isTopRowActive],
  )

  const getRowBindingKind = (row: WorkRow): 'team' | 'employee' => {
    if (row.kind === 'case') {
      return casesById.get(row.id)?.binding?.kind === 'employee' ? 'employee' : 'team'
    }
    return tasksById.get(row.id)?.binding?.kind === 'employee' ? 'employee' : 'team'
  }

  const filteredTopRows = useMemo(() => {
    const q = searchQuery.trim().toLowerCase()
    return topLevelRows.filter((row) => {
      if (statusFilter === 'active' && !isTopRowActive(row)) return false
      if (bindingFilter !== 'all' && getRowBindingKind(row) !== bindingFilter) return false
      if (q && !row.title.toLowerCase().includes(q) && !(row.employee ?? '').toLowerCase().includes(q)) {
        return false
      }
      return true
    })
  }, [topLevelRows, statusFilter, bindingFilter, searchQuery, isTopRowActive, casesById, tasksById])

  if (!project) {
    return (
      <div className="cw-shell__page-content">
        <EmptyState message="正在加载项目数据…" />
      </div>
    )
  }

  // 统计数字（与「全部任务」列表口径严格一致）
  const totalCount = topLevelRows.length
  const activeCount = activeTopRows.length
  const pendingCount = allRows.filter((r) => Boolean(r.pending)).length
  const doneCount = topLevelRows.filter((r) => r.state === 'accepted' || r.state === 'completed').length
  const tokenBuckets = tokenHistory?.buckets ?? []
  const totalTokens = tokenBuckets.reduce(
    (sum, b) =>
      sum +
      (b.fresh_input ?? 0) +
      (b.output ?? 0) +
      (b.cache_read ?? 0) +
      (b.cache_write ?? 0),
    0,
  )
  const totalRequests = tokenBuckets.reduce((sum, b) => sum + (b.requests ?? 0), 0)
  const hasTokenSamples = tokenBuckets.length > 0 && (totalTokens > 0 || totalRequests > 0)

  const materials = project.materials ?? []
  const tint = projectTint(project.id)
  const channelsById = new Map(channels.map((c) => [c.id, c]))

  // 提取本项目参与团队（原右栏项目概况信息直接融入中栏页头，无需打开抽屉即可一目了然）
  const participatingTeams = Array.from(
    new Set(project.cases.map((c) => c.teamId).filter((id): id is string => Boolean(id))),
  )
    .map((tid) => teamsById.get(tid))
    .filter((t): t is Team => Boolean(t))

  const resolveVendorProvider = (emp: Employee): { provider?: string; id?: string } => {
    const model = (emp.model ?? '').trim().toLowerCase()
    if (model.startsWith('claude') || model.includes('anthropic')) return { provider: 'claude', id: emp.channel_id }
    if (model.startsWith('gemini') || model.includes('google')) return { provider: 'gemini', id: emp.channel_id }
    if (model.startsWith('grok') || model.includes('xai')) return { provider: 'grok', id: emp.channel_id }
    if (model.startsWith('gpt') || model.startsWith('o1') || model.startsWith('o3') || model.startsWith('o4') || model.includes('codex')) {
      return { provider: 'codex', id: emp.channel_id }
    }
    return { provider: channelsById.get(emp.channel_id)?.provider, id: emp.channel_id }
  }

  const applyStatusFilter = (next: 'all' | 'active') => {
    setStatusFilter(next)
    tasksSectionRef.current?.scrollIntoView?.({ behavior: 'smooth', block: 'nearest' })
  }

  const toggleExpand = (caseId: string) => {
    setExpandedCaseIds((prev) => ({ ...prev, [caseId]: !prev[caseId] }))
  }

  const renderAssignee = (row: WorkRow) => {
    if (row.kind === 'case') {
      const c = casesById.get(row.id)
      if (c?.binding?.kind === 'employee') {
        const empId = c.binding.employee_id || c.managerId
        const emp = empId ? empsById.get(empId) : undefined
        const name = emp?.name ?? row.employee
        const vendor = emp ? resolveVendorProvider(emp) : undefined
        return (
          <div className="cw-proj-task-assignee" title={name}>
            {empId && (
              <StatusSquare
                employeeId={empId}
                employeeName={name}
                model={emp?.model}
                provider={vendor?.provider}
                channelId={emp?.channel_id}
                status="idle"
                size={16}
              />
            )}
            <span>{name}</span>
          </div>
        )
      }
      const teamName = c?.teamName ?? (c?.teamId ? teamsById.get(c.teamId)?.name : undefined) ?? '团队'
      return (
        <div className="cw-proj-task-assignee" title={teamName}>
          <span>{teamName}</span>
        </div>
      )
    }
    const t = tasksById.get(row.id)
    const empId = t?.binding?.kind === 'employee' ? t.binding.employee_id : t?.executions?.at(-1)?.employeeId
    const emp = empId ? empsById.get(empId) : undefined
    const pos = emp ? posById.get(emp.position_id) : undefined
    const label = emp ? (pos ? `${emp.name} · ${pos.name}` : emp.name) : row.employee
    const vendor = emp ? resolveVendorProvider(emp) : undefined
    return (
      <div className="cw-proj-task-assignee" title={label}>
        {empId && (
          <StatusSquare
            employeeId={empId}
            employeeName={emp?.name ?? row.employee}
            model={emp?.model}
            provider={vendor?.provider}
            channelId={emp?.channel_id}
            status="idle"
            size={16}
          />
        )}
        <span>{label}</span>
      </div>
    )
  }

  return (
    <div className="cw-shell__page-content">
      <div className="cw-proj-ws">
        {/* 页头 */}
        <div className="cw-proj-ws__header">
          <div className="cw-proj-ws__title-group">
            <div className="cw-proj-ws__icon" style={{ background: tint.bg, color: tint.fg }} aria-hidden="true">
              <FolderOpen size={14} />
            </div>
            <div className="cw-proj-ws__title-meta">
              <h1 className="cw-shell__page-title">{project.name}</h1>
              <div className="cw-proj-ws__meta-row">
                {project.directory && (
                  <span className="cw-proj-ws__dir" title={project.directory}>
                    {project.directory}
                  </span>
                )}
                {participatingTeams.map((team) => {
                  const members = team.members
                    .map((m) => empsById.get(m.employee_id))
                    .filter((e): e is Employee => Boolean(e))
                    .slice(0, 4)
                  return (
                    <span key={team.id} className="cw-proj-ws__team-chip">
                      {members.length > 0 && (
                        <span className="cw-proj-card__avatars" aria-hidden="true">
                          {members.map((m) => {
                            const v = resolveVendorProvider(m)
                            return (
                              <span key={m.id} className="cw-proj-card__avatar-item cw-proj-card__vendor-badge cw-proj-card__vendor-badge--sm">
                                <ChannelIcon id={v.id} provider={v.provider} size={12} />
                              </span>
                            )
                          })}
                        </span>
                      )}
                      <span>{team.name}</span>
                    </span>
                  )
                })}
              </div>
            </div>
          </div>
          <div className="cw-proj-ws__actions">
            {onEditProject && (
              <Button variant="ghost" size="sm" disabled={!canWrite} onClick={onEditProject}>
                <IconEdit size={14} />
                编辑项目
              </Button>
            )}
            {onCreateTask && (
              <Button variant="primary" size="sm" disabled={!canWrite} onClick={onCreateTask}>
                <IconPlus size={14} />
                新建任务
              </Button>
            )}
          </div>
        </div>

        {/* 分区 1：项目统计与消耗（「全部任务」「活跃任务」卡片点击联动下方筛选） */}
        <section className="cw-proj-stats" aria-label="项目统计与消耗">
          <button
            type="button"
            className="cw-proj-stat-card cw-proj-stat-card--interactive"
            data-active={statusFilter === 'all'}
            aria-pressed={statusFilter === 'all'}
            onClick={() => applyStatusFilter('all')}
          >
            <span className="cw-proj-stat-card__label">全部任务</span>
            <span className="cw-proj-stat-card__value">{formatCompactCount(totalCount)}</span>
            <span className="cw-proj-stat-card__sub">已完成 {formatCompactCount(doneCount)}</span>
          </button>
          <button
            type="button"
            className="cw-proj-stat-card cw-proj-stat-card--interactive"
            data-active={statusFilter === 'active'}
            aria-pressed={statusFilter === 'active'}
            onClick={() => applyStatusFilter(statusFilter === 'active' ? 'all' : 'active')}
          >
            <span className="cw-proj-stat-card__label">活跃任务</span>
            <span className="cw-proj-stat-card__value">{formatCompactCount(activeCount)}</span>
            <span className="cw-proj-stat-card__sub">待处理 {formatCompactCount(pendingCount)}</span>
          </button>
          <div className="cw-proj-stat-card">
            <span className="cw-proj-stat-card__label">Token 消耗</span>
            <span className="cw-proj-stat-card__value">
              {hasTokenSamples ? formatCompactCount(totalTokens) : '—'}
            </span>
            <span className="cw-proj-stat-card__sub">
              {hasTokenSamples
                ? `请求 ${formatCompactCount(totalRequests)} 次`
                : '暂无本机用量采样'}
            </span>
          </div>
          <div className="cw-proj-stat-card">
            <span className="cw-proj-stat-card__label">文档与资产</span>
            <span className="cw-proj-stat-card__value">{formatCompactCount(materials.length)}</span>
            <span className="cw-proj-stat-card__sub">共享材料与上下文</span>
          </div>
        </section>

        {/* 分区 2：全部任务（与上方「活跃任务」统计卡双向联动，点击任意行在右栏展开模块化详情） */}
        <div ref={tasksSectionRef}>
          <Panel
            title="全部任务"
            headerAction={
              statusFilter === 'active' || bindingFilter !== 'all' || searchQuery.trim()
                ? `${formatCompactCount(filteredTopRows.length)} / ${formatCompactCount(totalCount)}`
                : `共 ${formatCompactCount(totalCount)} 项`
            }
          >
            <div className="cw-proj-tasks-toolbar">
              <div className="cw-proj-tasks-filters">
                <SegmentedControl
                  aria-label="按任务状态筛选"
                  value={statusFilter}
                  options={[
                    { value: 'all', label: '全部任务' },
                    { value: 'active', label: `活跃任务 (${formatCompactCount(activeCount)})` },
                  ]}
                  onChange={(val) => {
                    if (val === 'all' || val === 'active') setStatusFilter(val)
                  }}
                />
                <SegmentedControl
                  aria-label="按指派方式筛选任务"
                  value={bindingFilter}
                  options={[
                    { value: 'all', label: '全部' },
                    { value: 'team', label: '团队' },
                    { value: 'employee', label: '单人' },
                  ]}
                  onChange={(val) => {
                    if (val === 'all' || val === 'team' || val === 'employee') setBindingFilter(val)
                  }}
                />
              </div>
              <div className="cw-proj-tasks-search">
                <SearchInput
                  value={searchQuery}
                  onChange={setSearchQuery}
                  placeholder="搜索任务标题…"
                />
              </div>
            </div>

            {filteredTopRows.length === 0 ? (
              <div className="cw-shell__panel-muted-line">
                {topLevelRows.length === 0
                  ? '这个项目还没有任务，点击右上角「新建任务」开始。'
                  : statusFilter === 'active'
                    ? '当前没有活跃任务'
                    : '没有匹配当前条件的任务'}
              </div>
            ) : (
              <div className="cw-proj-task-list" role="table" aria-label="项目任务列表">
                <div className="cw-proj-task-head" role="row">
                  <span role="columnheader">任务标题</span>
                  <span role="columnheader">指派对象</span>
                  <span role="columnheader">状态</span>
                  <span role="columnheader" className="cw-proj-task-col-time">更新</span>
                  <span role="columnheader" className="cw-proj-task-col-action">对话</span>
                </div>

                {filteredTopRows.map((row) => {
                  const subRows = row.kind === 'case' ? (subTasksByCaseId.get(row.id) ?? []) : []
                  const expanded = Boolean(expandedCaseIds[row.id])
                  const isSelected = selectedKind === row.kind && selectedId === row.id
                  const isSolo = getRowBindingKind(row) === 'employee'
                  const convCaseId =
                    row.kind === 'case'
                      ? row.id
                      : tasksById.get(row.id)?.caseId

                  return (
                    <Fragment key={`${row.kind}:${row.id}`}>
                      <div
                        role="row"
                        tabIndex={0}
                        className="cw-proj-task-row"
                        data-selected={isSelected}
                        onClick={() => onSelect(row.id, row.kind)}
                        onKeyDown={(e) => {
                          if (e.key === 'Enter' || e.key === ' ') {
                            e.preventDefault()
                            onSelect(row.id, row.kind)
                          }
                        }}
                      >
                        <div className="cw-proj-task-title-cell" role="cell">
                          {subRows.length > 0 ? (
                            <button
                              type="button"
                              className="cw-proj-task-expand"
                              aria-label={expanded ? `收起 ${row.title} 的分工子任务` : `展开 ${row.title} 的分工子任务`}
                              aria-expanded={expanded}
                              onClick={(e) => {
                                e.stopPropagation()
                                toggleExpand(row.id)
                              }}
                            >
                              {expanded ? <IconChevronDown size={14} /> : <ChevronRight size={14} />}
                            </button>
                          ) : (
                            <span className="cw-proj-task-expand-spacer" aria-hidden="true" />
                          )}
                          <span className="cw-proj-task-title" title={row.title}>
                            {row.title}
                          </span>
                          {subRows.length > 0 && (
                            <span className="cw-proj-task-pill">{formatCompactCount(subRows.length)} 子任务</span>
                          )}
                          {isSolo && <span className="cw-proj-task-pill">单人</span>}
                        </div>
                        <div role="cell">{renderAssignee(row)}</div>
                        <div role="cell">
                          <WorkStatus row={row} />
                        </div>
                        <div role="cell" className="cw-proj-task-col-time">
                          {row.at ? <ActivityTime value={row.at} /> : '—'}
                        </div>
                        <div role="cell" className="cw-proj-task-col-action">
                          {convCaseId && onOpenConversation ? (
                            <button
                              type="button"
                              className="cw-proj-task-conv-btn"
                              aria-label={`进入 ${row.title} 对话`}
                              title={isSolo ? '与该员工对话' : '联络管理岗 · 进入对话'}
                              onClick={(e) => {
                                e.stopPropagation()
                                onOpenConversation(convCaseId)
                              }}
                            >
                              <MessageSquare size={14} />
                              <span>对话</span>
                            </button>
                          ) : (
                            <span className="cw-proj-task-action-empty">—</span>
                          )}
                        </div>
                      </div>

                      {expanded &&
                        subRows.map((sub) => {
                          const subSelected = selectedKind === sub.kind && selectedId === sub.id
                          return (
                            <div
                              key={`${sub.kind}:${sub.id}`}
                              role="row"
                              tabIndex={0}
                              className="cw-proj-task-row cw-proj-task-row--sub"
                              data-selected={subSelected}
                              onClick={() => onSelect(sub.id, sub.kind)}
                              onKeyDown={(e) => {
                                if (e.key === 'Enter' || e.key === ' ') {
                                  e.preventDefault()
                                  onSelect(sub.id, sub.kind)
                                }
                              }}
                            >
                              <div className="cw-proj-task-title-cell" role="cell">
                                <span className="cw-proj-task-title" title={sub.title}>
                                  {sub.title}
                                </span>
                              </div>
                              <div role="cell">{renderAssignee(sub)}</div>
                              <div role="cell">
                                <WorkStatus row={sub} />
                              </div>
                              <div role="cell" className="cw-proj-task-col-time">
                                {sub.at ? <ActivityTime value={sub.at} /> : '—'}
                              </div>
                              <div role="cell" className="cw-proj-task-col-action">
                                {onOpenConversation ? (
                                  <button
                                    type="button"
                                    className="cw-proj-task-conv-btn"
                                    aria-label={`进入 ${sub.title} 所属管理对话`}
                                    onClick={(e) => {
                                      e.stopPropagation()
                                      onOpenConversation(row.id)
                                    }}
                                  >
                                    <MessageSquare size={14} />
                                    <span>对话</span>
                                  </button>
                                ) : null}
                              </div>
                            </div>
                          )
                        })}
                    </Fragment>
                  )
                })}
              </div>
            )}
          </Panel>
        </div>

        {/* 分区 3：文档与资产 */}
        <Panel title="文档与资产" headerAction={`${formatCompactCount(materials.length)} 份`}>
          {materials.length === 0 ? (
            <div className="cw-shell__panel-muted-line">暂无已登记的项目文档与共享资产</div>
          ) : (
            <div className="cw-proj-docs-list">
              {materials.map((m) => (
                <div key={m.path} className="cw-proj-doc-row">
                  <div className="cw-proj-doc-row__path" title={m.path}>
                    <FileText size={14} />
                    <span>{m.path}</span>
                  </div>
                  <div className="cw-proj-doc-row__meta">
                    <span>{formatCompactCount(m.bytes)} B</span>
                    <span>{m.version.slice(0, 8)}</span>
                  </div>
                </div>
              ))}
            </div>
          )}
        </Panel>
      </div>
    </div>
  )
}

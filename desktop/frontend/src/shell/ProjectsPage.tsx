import { useMemo, useState } from 'react'
import { ActivityTime, Button, DataTable, EmptyState, formatCompactCount, Menu, Panel, SegmentedControl, StatusSquare } from '@/ui'
import type { MVPOperationClient } from '@/features/bridge'
import type { Employee, Position, ProjectSnapshot, Team } from '@/features/types'
import type { SnapProject, SnapTask } from '@/frame/chrome'
import { usePins } from './pins'
import { WorkStatus } from './ManagerDesk'
import { workRows, type WorkRow } from './deskData'
import { HandlingPopover } from './HandlingPopover'

export interface HandlingContext {
  raw?: ProjectSnapshot
  client?: MVPOperationClient
  snapshot: boolean
  refresh: () => Promise<void>
}

type GroupKind = 'waiting' | 'dispatch' | 'running' | 'failed' | 'done' | 'other'

function groupTask(task: SnapTask): GroupKind {
  switch (task.state) {
    case 'awaiting_review':
    case 'returned':
    case 'failed':
      return 'waiting'
    case 'queued':
      return 'dispatch'
    case 'starting':
    case 'running':
      return 'running'
    case 'stopped':
      return 'failed'
    case 'accepted':
      return 'done'
    default:
      return 'other'
  }
}

const GROUP_LABELS: Record<GroupKind, string> = {
  waiting: '等你签收或处理',
  dispatch: '待派发',
  running: '在做',
  failed: '失败',
  done: '完成',
  other: '其他',
}

export function ProjectsPage({
  project,
  emptyProject,
  teams = [],
  employees = [],
  positions = [],
  selectedId,
  selectedKind,
  onSelect,
  handling,
  confirmed,
  onHandled,
  onCreateProject,
  onEditProject,
  onCreateTask,
  hasPrimaryActionBar = false,
  canWrite = true,
}: {
  project?: SnapProject
  emptyProject?: boolean
  teams?: Team[]
  employees?: Employee[]
  positions?: Position[]
  selectedId?: string
  selectedKind?: string
  onSelect?: (id: string, type: 'case' | 'task') => void
  handling?: HandlingContext
  confirmed?: Record<string, string>
  onHandled?: (targetKey: string, message: string) => void
  onCreateProject?: () => void
  onEditProject?: () => void
  onCreateTask?: () => void
  hasPrimaryActionBar?: boolean
  canWrite?: boolean
}) {
  const { addPin, removePin, isPinned, canAddMore } = usePins()
  const [openKey, setOpenKey] = useState<string | null>(null)
  const [bindingFilter, setBindingFilter] = useState<'all' | 'team' | 'employee'>('all')
  if (!project) {
    return emptyProject ? (
      <div className="cw-shell__page-content">
        <div className="cw-shell__list-container">
          <h1 className="cw-shell__page-title">项目空间</h1>
          <EmptyState
            title="本机还没有项目"
            message="创建项目并绑定本机工作目录后即可组建团队与派发任务。"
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
  const allRows = workRows(project)
  const tasks = new Map(project.tasks.map(task => [task.id, task]))
  const casesById = new Map(project.cases.map(c => [c.id, c]))
  const teamsById = new Map(teams.map(t => [t.id, t]))
  const empsById = new Map(employees.map(e => [e.id, e]))
  const posById = new Map(positions.map(p => [p.id, p]))

  const getRowBindingKind = (row: WorkRow): 'team' | 'employee' => {
    if (row.kind === 'case') {
      const c = casesById.get(row.id)
      return c?.binding?.kind === 'employee' ? 'employee' : 'team'
    }
    const t = tasks.get(row.id)
    return t?.binding?.kind === 'employee' ? 'employee' : 'team'
  }

  const rows = useMemo(
    () =>
      allRows.filter((row) =>
        bindingFilter === 'all' ? true : getRowBindingKind(row) === bindingFilter,
      ),
    [allRows, bindingFilter],
  )

  const renderBindingCell = (row: WorkRow) => {
    if (row.kind === 'case') {
      const c = casesById.get(row.id)
      if (c?.binding?.kind === 'employee') {
        const empId = c.binding.employee_id || c.managerId
        const emp = empId ? empsById.get(empId) : undefined
        const pos = emp ? posById.get(emp.position_id) : undefined
        const empName = emp?.name ?? row.employee
        return (
          <span className="cw-shell__binding-cell">
            {empId && <StatusSquare employeeId={empId} employeeName={empName} status="idle" size={16} />}
            <span>{pos ? `${empName} · ${pos.name}` : empName}</span>
          </span>
        )
      }
      const teamName = c?.teamName ?? (c?.teamId ? teamsById.get(c.teamId)?.name : undefined) ?? '团队'
      const mgr = c?.managerId ? empsById.get(c.managerId) : undefined
      return (
        <span className="cw-shell__binding-cell-stack">
          <span className="cw-shell__binding-primary">{teamName}</span>
          <span className="cw-shell__binding-sub">
            负责人 {mgr?.name ?? row.employee}
            {c?.employeeIds?.length ? ` · ${formatCompactCount(c.employeeIds.length)} 执行` : ''}
          </span>
        </span>
      )
    }
    const t = tasks.get(row.id)
    if (t?.binding?.kind === 'employee') {
      const emp = empsById.get(t.binding.employee_id)
      const pos = emp ? posById.get(emp.position_id) : undefined
      const empName = emp?.name ?? row.employee
      return (
        <span className="cw-shell__binding-cell">
          <StatusSquare employeeId={t.binding.employee_id} employeeName={empName} status="idle" size={16} />
          <span>{pos ? `${empName} · ${pos.name}` : empName}</span>
        </span>
      )
    }
    const teamName = t?.binding?.kind === 'team' ? teamsById.get(t.binding.team_id)?.name : undefined
    return (
      <span className="cw-shell__binding-cell-stack">
        <span className="cw-shell__binding-primary">{row.employee}</span>
        {teamName && <span className="cw-shell__binding-sub">{teamName}</span>}
      </span>
    )
  }
  function table(title: string, items: WorkRow[]) {
    if (!items.length) return null
    return (
      <Panel key={title} className="cw-shell__group-block" title={title} headerAction={formatCompactCount(items.length)}>
        <DataTable
          items={items}
          aria-label={title}
          getRowId={row => row.kind + ':' + row.id}
          selectedId={selectedKind + ':' + selectedId}
          onRowClick={row => onSelect?.(row.id, row.kind)}
          columns={[
            {
              header: '标题',
              width: 'minmax(120px, 1fr)',
              render: row => {
                const fullTitle = row.caseTitle ? `${row.title} · ${row.caseTitle}` : row.title
                return (
                  <span className="cw-shell__project-title" title={fullTitle}>
                    {row.title}
                    {row.caseTitle && (
                      <span className="cw-shell__project-sub">{row.caseTitle}</span>
                    )}
                  </span>
                )
              },
            },
            { header: '指派对象', width: '168px', render: row => renderBindingCell(row) },
            { header: '状态', width: '96px', render: row => <WorkStatus row={row} /> },
            { header: '更新时间', width: '96px', render: row => (row.at ? <ActivityTime value={row.at} /> : <span title="创建于记录更新时间之前，没有可显示的时间">—</span>) },
            {
              header: '',
              width: '84px',
              align: 'right' as const,
              render: row => {
                const key = row.kind + ':' + row.id
                const confirmedText = confirmed?.[key]
                if (confirmedText) {
                  return (
                    <span role="status" className="cw-shell__handled-badge">
                      {confirmedText}
                    </span>
                  )
                }
                if (!row.pending || !handling) return null
                return (
                  <span onClick={e => e.stopPropagation()} onKeyDown={e => e.stopPropagation()}>
                    <HandlingPopover
                      project={project!}
                      raw={handling.raw}
                      client={handling.client}
                      snapshot={handling.snapshot}
                      refresh={handling.refresh}
                      target={{ kind: row.kind, id: row.id, pending: row.pending }}
                      open={openKey === key}
                      onOpenChange={nextOpen => setOpenKey(nextOpen ? key : null)}
                      onHandled={onHandled}
                      trigger={
                        <button
                          type="button"
                          className="ui-button ui-button--secondary ui-button--sm cw-shell__handle-btn"
                        >
                          办理
                        </button>
                      }
                    />
                  </span>
                )
              },
            },
            {
              header: '',
              width: '36px',
              align: 'right' as const,
              render: row =>
                row.kind === 'case' ? (
                  <span onClick={e => e.stopPropagation()} onKeyDown={e => e.stopPropagation()}>
                    <Menu
                      align="end"
                      trigger={
                        <button type="button" aria-label={row.title + ' 菜单'} className="cw-shell__menu-trigger">
                          ⋯
                        </button>
                      }
                      items={[
                        {
                          id: 'pin',
                          label: isPinned('conversation', row.id) ? '取消置顶' : '置顶到左栏',
                          onSelect: () => {
                            if (isPinned('conversation', row.id)) removePin('conversation', row.id)
                            else if (canAddMore) addPin({ kind: 'conversation', id: row.id, label: row.title })
                            else alert('最多置顶 8 项，取消一项后再置顶')
                          },
                        },
                      ]}
                    />
                  </span>
                ) : null,
            },
          ]}
        />
      </Panel>
    )
  }
  const materials = project.materials ?? []

  return (
    <div className="cw-shell__page-content">
      <div className="cw-shell__list-container">
        <div className="cw-shell__page-header-row">
          <div>
            <h1 className="cw-shell__page-title">项目空间</h1>
            {project.directory && (
              <div className="cw-shell__page-subtitle">{project.directory}</div>
            )}
          </div>
          <div className="cw-shell__page-header-actions">
            {onEditProject && (
              <Button
                variant="ghost"
                size="sm"
                disabled={!canWrite}
                title={!canWrite ? '只读预览模式，无法修改' : undefined}
                onClick={onEditProject}
              >
                编辑项目
              </Button>
            )}
            {onCreateProject && (
              <Button
                variant="secondary"
                size="sm"
                disabled={!canWrite}
                title={!canWrite ? '只读预览模式，无法修改' : undefined}
                onClick={onCreateProject}
              >
                新建项目
              </Button>
            )}
            {onCreateTask && (
              <Button
                variant={hasPrimaryActionBar ? 'secondary' : 'primary'}
                size="sm"
                disabled={!canWrite}
                title={!canWrite ? '只读预览模式，无法修改' : undefined}
                onClick={onCreateTask}
              >
                新建任务
              </Button>
            )}
          </div>
        </div>

        <div className="cw-shell__positions-toolbar">
          <SegmentedControl
            aria-label="按指派方式筛选任务"
            value={bindingFilter}
            options={[
              { value: 'all', label: '全部' },
              { value: 'team', label: '团队任务' },
              { value: 'employee', label: '单人任务' },
            ]}
            onChange={(val) => {
              if (val === 'all' || val === 'team' || val === 'employee') {
                setBindingFilter(val)
              }
            }}
          />
          <span className="cw-shell__toolbar-count cw-shell__tabular">
            共 {formatCompactCount(rows.length)} 个任务
          </span>
        </div>

        {!rows.length && <EmptyState message="这个项目还没有任务" />}
        {table('任务书', rows.filter(row => row.kind === 'case'))}
        {(Object.keys(GROUP_LABELS) as GroupKind[]).map(kind =>
          table(
            GROUP_LABELS[kind],
            rows.filter(row => row.kind === 'task' && groupTask(tasks.get(row.id)!) === kind),
          ),
        )}

        <Panel
          className="cw-shell__group-block"
          title="项目材料（只读）"
          headerAction={formatCompactCount(materials.length)}
        >
          {materials.length === 0 ? (
            <div className="cw-shell__panel-muted-line">暂无项目材料</div>
          ) : (
            <DataTable
              items={materials}
              aria-label="项目材料（只读）"
              getRowId={(m) => m.path}
              columns={[
                { header: '路径', render: (m) => m.path },
                { header: '大小', width: '96px', align: 'right', render: (m) => `${formatCompactCount(m.bytes)} B` },
                { header: '版本', width: '120px', render: (m) => m.version.slice(0, 8) },
              ]}
            />
          )}
        </Panel>
      </div>
    </div>
  )
}

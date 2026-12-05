import { useState } from 'react'
import { ActivityTime, DataTable, EmptyState, Menu, Panel, StageBar, type StageStatus } from '@/ui'
import type { MVPOperationClient } from '@/features/bridge'
import type { ProjectSnapshot } from '@/features/types'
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

function deriveStage(task: SnapTask): 0 | 1 | 2 | 3 | null {
  if (task.state === 'queued') return 1
  if (task.state === 'awaiting_review') return 3
  if (['starting', 'running', 'delivered'].includes(task.state)) return 2
  if (task.state === 'accepted') return null
  return null
}

function deriveStageStatus(task: SnapTask): StageStatus {
  if (task.state === 'awaiting_review' || task.state === 'returned') return 'waiting'
  if (task.state === 'failed' || task.state === 'stopped' || task.state === 'unknown') return 'failed'
  if (task.state === 'starting' || task.state === 'running') return 'running'
  if (task.state === 'accepted') return 'done'
  return 'waiting'
}

export function ProjectsPage({
  project,
  selectedId,
  selectedKind,
  onSelect,
  handling,
  confirmed,
  onHandled,
}: {
  project?: SnapProject
  selectedId?: string
  selectedKind?: string
  onSelect?: (id: string, type: 'case' | 'task') => void
  handling?: HandlingContext
  confirmed?: Record<string, string>
  onHandled?: (targetKey: string, message: string) => void
}) {
  const { addPin, removePin, isPinned, canAddMore } = usePins()
  const [openKey, setOpenKey] = useState<string | null>(null)
  if (!project) return <EmptyState message="未连接桌面宿主" />
  const rows = workRows(project)
  const tasks = new Map(project.tasks.map(task => [task.id, task]))
  function table(title: string, items: WorkRow[]) {
    if (!items.length) return null
    return (
      <Panel key={title} className="cw-shell__group-block" title={title} headerAction={items.length}>
        <DataTable
          items={items}
          aria-label={title}
          getRowId={row => row.kind + ':' + row.id}
          selectedId={selectedKind + ':' + selectedId}
          onRowClick={row => onSelect?.(row.id, row.kind)}
          columns={[
            {
              header: '标题',
              width: '2fr',
              render: row => (
                <div className="cw-shell__meta">
                  <span>{row.title}</span>
                  {row.caseTitle && (
                    <span style={{ color: 'var(--cw-text-3)', fontSize: '12px' }}>{row.caseTitle}</span>
                  )}
                  {row.kind === 'case' && (
                    <span onClick={e => e.stopPropagation()} onKeyDown={e => e.stopPropagation()}>
                      <Menu
                        trigger={
                          <button aria-label={row.title + ' 菜单'} className="cw-shell__menu-trigger">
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
                  )}
                </div>
              ),
            },
            { header: '状态', render: row => <WorkStatus row={row} /> },
            {
              header: '阶段',
              width: '80px',
              render: row => {
                const task = row.kind === 'task' ? tasks.get(row.id) : undefined
                const stage = task && deriveStage(task)
                return task && stage != null ? (
                  <div className="cw-shell__project-stage">
                    <StageBar current={stage} status={deriveStageStatus(task)} />
                  </div>
                ) : null
              },
            },
            { header: '负责人', render: row => row.employee },
            { header: '更新时间', render: row => (row.at ? <ActivityTime value={row.at} /> : '未知') },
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
          ]}
        />
      </Panel>
    )
  }
  return (
    <div className="cw-shell__page-content">
      <div className="cw-shell__list-container">
        <h1 className="cw-shell__page-title">项目空间</h1>
        {!rows.length && <EmptyState message="这个项目还没有任务书" />}
        {table('任务书', rows.filter(row => row.kind === 'case'))}
        {(Object.keys(GROUP_LABELS) as GroupKind[]).map(kind =>
          table(
            GROUP_LABELS[kind],
            rows.filter(row => row.kind === 'task' && groupTask(tasks.get(row.id)!) === kind),
          ),
        )}
      </div>
    </div>
  )
}

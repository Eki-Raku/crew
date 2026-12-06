import { useState } from 'react'
import { ActivityTime, Button, DataTable, EmptyState, formatCompactCount, Menu, Panel } from '@/ui'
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

export function ProjectsPage({
  project,
  emptyProject,
  selectedId,
  selectedKind,
  onSelect,
  handling,
  confirmed,
  onHandled,
  onCreateProject,
  onEditProject,
  canWrite = true,
}: {
  project?: SnapProject
  emptyProject?: boolean
  selectedId?: string
  selectedKind?: string
  onSelect?: (id: string, type: 'case' | 'task') => void
  handling?: HandlingContext
  confirmed?: Record<string, string>
  onHandled?: (targetKey: string, message: string) => void
  onCreateProject?: () => void
  onEditProject?: () => void
  canWrite?: boolean
}) {
  const { addPin, removePin, isPinned, canAddMore } = usePins()
  const [openKey, setOpenKey] = useState<string | null>(null)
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
  const rows = workRows(project)
  const tasks = new Map(project.tasks.map(task => [task.id, task]))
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
            { header: '状态', width: '96px', render: row => <WorkStatus row={row} /> },
            { header: '负责人', width: '88px', render: row => row.employee },
            { header: '更新时间', width: '96px', render: row => (row.at ? <ActivityTime value={row.at} /> : '未知') },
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
  return (
    <div className="cw-shell__page-content">
      <div className="cw-shell__list-container">
        <div className="cw-shell__page-header-row">
          <h1 className="cw-shell__page-title">项目空间</h1>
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
          </div>
        </div>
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

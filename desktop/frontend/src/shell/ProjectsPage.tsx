/** 项目空间：任务书 + 任务列表（从 OverviewPage 迁移分组列表，0.4.0）*/
import { useState } from 'react'
import { List, Row, StageBar, WaitingLine, EmptyState, Menu } from '@/ui'
import type { StageStatus, MenuItem } from '@/ui'
import type { SnapProject, SnapTask, SnapCase } from '@/frame/chrome'
import { latestOf, executionAt, employeeOf } from '@/frame/overview'
import { ActivityTime } from '@/ui'
import { usePins } from './pins'
import { joinMeta } from './meta'
import { caseStateLabel } from './labels'

interface ProjectsPageProps {
  project?: SnapProject
  selectedId?: string
  onSelect?: (id: string, type: 'case' | 'task') => void
}

type GroupKind = 'waiting' | 'running' | 'failed' | 'done' | 'other'

function groupTask(task: SnapTask): GroupKind {
  switch (task.state) {
    case 'awaiting_review':
    case 'returned':
    case 'failed':
      return 'waiting'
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

export function ProjectsPage({ project, selectedId, onSelect }: ProjectsPageProps) {
  const { addPin, removePin, isPinned, canAddMore } = usePins()
  const [focusedId, setFocusedId] = useState<string | undefined>(selectedId)

  if (!project) {
    return (
      <div className="cw-shell__page-content">
        <EmptyState
          title="未连接桌面宿主"
          message="在 Crew 桌面窗口中运行才能读取本机项目。"
        />
      </div>
    )
  }

  const cases = project.cases ?? []
  const tasks = project.tasks ?? []

  // 任务按分组
  const groups: Record<GroupKind, SnapTask[]> = {
    waiting: [],
    running: [],
    failed: [],
    done: [],
    other: [],
  }

  tasks.forEach((task) => {
    const kind = groupTask(task)
    groups[kind].push(task)
  })

  const handlePinCase = (caseItem: SnapCase) => {
    if (isPinned('conversation', caseItem.id)) {
      removePin('conversation', caseItem.id)
    } else {
      if (!canAddMore) {
        alert('最多置顶 8 项，取消一项后再置顶')
        return
      }
      addPin({ kind: 'conversation', id: caseItem.id, label: caseItem.title })
    }
  }

  const handleKeyDown = (e: React.KeyboardEvent) => {
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      const allIds = [...cases.map((c) => c.id), ...Object.values(groups).flat().map((t) => t.id)]
      if (allIds.length === 0) return
      const currentIndex = focusedId ? allIds.indexOf(focusedId) : -1
      let nextIndex = currentIndex
      if (e.key === 'ArrowDown') {
        nextIndex = currentIndex < allIds.length - 1 ? currentIndex + 1 : 0
      } else {
        nextIndex = currentIndex > 0 ? currentIndex - 1 : allIds.length - 1
      }
      const nextId = allIds[nextIndex]
      setFocusedId(nextId)
      const isCase = cases.some((c) => c.id === nextId)
      onSelect?.(nextId, isCase ? 'case' : 'task')
      e.preventDefault()
    }
  }

  return (
    <>
      {/* 操作条 */}
      <div className="cw-shell__page-header">
        <div className="cw-shell__page-header-status">
          <span className="cw-shell__meta">项目空间</span>
        </div>
      </div>

      <div className="cw-shell__page-content">
        <div className="cw-shell__list-container" onKeyDown={handleKeyDown} tabIndex={0}>
          <h1 className="cw-shell__page-title">项目空间</h1>

          {cases.length === 0 && tasks.length === 0 ? (
            <EmptyState message="这个项目还没有任务书" />
          ) : (
            <>
              {/* 任务书 */}
              {cases.length > 0 && (
                <div style={{ marginBottom: '24px' }}>
                  <div className="cw-shell__home-section-title">
                    任务书 ({cases.length})
                  </div>
                  <List aria-label="任务书">
                    {cases.map((caseItem) => {
                      const menuItems: MenuItem[] = [
                        {
                          id: 'pin',
                          label: isPinned('conversation', caseItem.id) ? '取消置顶' : '置顶到左栏',
                          onSelect: () => handlePinCase(caseItem),
                        },
                      ]

                      return (
                        <Row
                          key={caseItem.id}
                          id={caseItem.id}
                          selected={caseItem.id === selectedId}
                          onClick={() => {
                            setFocusedId(caseItem.id)
                            onSelect?.(caseItem.id, 'case')
                          }}
                          twoLine
                          title={caseItem.title}
                          secondary={
                            <div className="cw-shell__meta">
                              {joinMeta([
                                caseStateLabel(caseItem.state),
                                caseItem.planVersion !== null && `方案 v${caseItem.planVersion}`,
                                caseItem.lastTurn?.at && <ActivityTime value={caseItem.lastTurn.at} />
                              ])}
                            </div>
                          }
                          actions={
                            <Menu
                              trigger={
                                <button
                                  aria-label={`${caseItem.title} 菜单`}
                                  style={{
                                    all: 'unset',
                                    cursor: 'pointer',
                                    padding: '4px',
                                    display: 'flex',
                                    alignItems: 'center',
                                  }}
                                  onClick={(e) => e.stopPropagation()}
                                >
                                  ⋯
                                </button>
                              }
                              items={menuItems}
                            />
                          }
                        />
                      )
                    })}
                  </List>
                </div>
              )}

              {/* 任务列表 */}
              {(['waiting', 'running', 'failed', 'done', 'other'] as GroupKind[]).map((kind) => {
                const groupTasks = groups[kind]
                if (groupTasks.length === 0) return null

                return (
                  <div key={kind} style={{ marginBottom: '24px' }}>
                    <div className="cw-shell__home-section-title">
                      {GROUP_LABELS[kind]} ({groupTasks.length})
                    </div>

                    <List aria-label={GROUP_LABELS[kind]}>
                      {groupTasks.map((task) => {
                        const latest = latestOf(task)
                        const employee = latest ? employeeOf(project, latest.employeeId) : undefined
                        const at = executionAt(latest)
                        const stage = deriveStage(task)
                        const stageStatus = deriveStageStatus(task)
                        const isWaitingGroup = kind === 'waiting'
                        const showStageBar = stage !== null

                        return (
                          <Row
                            key={task.id}
                            id={task.id}
                            selected={task.id === selectedId}
                            onClick={() => {
                              setFocusedId(task.id)
                              onSelect?.(task.id, 'task')
                            }}
                            twoLine
                            title={task.title}
                            secondary={
                              isWaitingGroup ? (
                                <div className="cw-shell__meta">
                                  <WaitingLine
                                    employeeId={employee?.id ?? 'unknown'}
                                    employeeName={employee?.name ?? null}
                                    object={
                                      task.state === 'awaiting_review' ? '签收'
                                      : task.state === 'failed' ? '处理失败'
                                      : '处理'
                                    }
                                    isWaitingYou={true}
                                  />
                                  {joinMeta([
                                    latest && `v${latest.ordinal}`,
                                    at && <ActivityTime value={at} />
                                  ])}
                                </div>
                              ) : (
                                <div className="cw-shell__meta">
                                  {joinMeta([
                                    employee?.name,
                                    latest && `v${latest.ordinal}`,
                                    at && <ActivityTime value={at} />
                                  ])}
                                </div>
                              )
                            }
                            trailing={showStageBar ? <StageBar current={stage} status={stageStatus} /> : undefined}
                          />
                        )
                      })}
                    </List>
                  </div>
                )
              })}
            </>
          )}
        </div>
      </div>
    </>
  )
}

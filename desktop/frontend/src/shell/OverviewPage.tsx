/** 新外壳 — 总览页组件 */
import { useState } from 'react'
import { EmptyState, List, Row, Button, StageBar, StatusSquare, WaitingLine, ActivityTime } from '@/ui'
import type { StageStatus } from '@/ui'
import type { SnapProject, SnapTask } from '@/frame/chrome'
import { buildAgenda } from '@/frame/chrome'
import { latestOf, executionAt, employeeOf } from '@/frame/overview'

interface OverviewPageProps {
  project?: SnapProject
  selectedTaskId?: string
  onSelectTask: (taskId: string) => void
}

type GroupKind = 'waiting' | 'running' | 'failed' | 'done' | 'other'

/**
 * 分组规则：
 * - 等你: task.state=awaiting_review (签收)、task.state=returned (返工)、task.state=failed (失败需处理)
 * - 在做: task.state=starting、running (执行中)
 * - 失败: task.state=stopped (终态失败，不含 unknown)
 * - 完成: task.state=accepted
 * - 其他: 其余状态 (queued、unknown 等)
 */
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
  // 沟通(0) | 派发(1) | 执行(2) | 核验(3)
  // 固定目标任务没有沟通阶段，从派发开始
  if (task.state === 'queued') return 1 // 派发
  if (task.state === 'awaiting_review') return 3 // 核验
  if (['starting', 'running', 'delivered'].includes(task.state)) return 2 // 执行
  if (task.state === 'accepted') return null // 已完成，不显示阶段
  return null // 其他状态不确定
}

function deriveStageStatus(task: SnapTask): StageStatus {
  if (task.state === 'awaiting_review' || task.state === 'returned') return 'waiting'
  if (task.state === 'failed' || task.state === 'stopped' || task.state === 'unknown') return 'failed'
  if (task.state === 'starting' || task.state === 'running') return 'running'
  if (task.state === 'accepted') return 'done'
  return 'waiting'
}

export function OverviewPage({ project, selectedTaskId, onSelectTask }: OverviewPageProps) {
  const [focusedId, setFocusedId] = useState<string | undefined>(selectedTaskId)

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

  const agenda = buildAgenda(project)
  const tasks = project.tasks

  // 按分组整理任务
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

  const hasAnyTasks = tasks.length > 0
  const firstWaiting = groups.waiting[0]

  // 操作条上下文
  let contextText = '无待办'
  const selectedTask = selectedTaskId ? tasks.find((t) => t.id === selectedTaskId) : undefined
  if (selectedTask) {
    // 操作条跟随当前选中对象，与右栏 Inspector 保持同一对象
    contextText = `${groupTask(selectedTask) === 'waiting' ? '等你 · ' : ''}${selectedTask.title}`
  } else if (firstWaiting) {
    contextText = `等你 · ${firstWaiting.title}`
  }
  const actionTask = selectedTask ?? firstWaiting
  const primaryLabel = !actionTask
    ? '派发'
    : actionTask.state === 'awaiting_review'
      ? '签收'
      : actionTask.state === 'failed'
        ? '处理'
        : actionTask.state === 'queued'
          ? '派发'
          : '查看'

  // 第一眼区
  let heroTitle = '现在最需要你处理'
  let heroSubtitle = '现在没有需要你处理的事'
  let heroExtra = ''

  if (agenda.next) {
    const verb = agenda.next.kind === 'review' ? '签收' : agenda.next.kind === 'dispatch' ? '派发' : agenda.next.kind === 'failed' ? '处理' : '回复'
    heroSubtitle = `${verb}「${agenda.next.title}」`
    if (agenda.total > 1) {
      heroExtra = `还有 ${agenda.total - 1} 件在等你`
    }
  } else if (hasAnyTasks) {
    heroTitle = ''
    heroSubtitle = '现在没有需要你处理的事'
  }

  const handleKeyDown = (e: React.KeyboardEvent) => {
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      const allIds = Object.values(groups)
        .flat()
        .map((t) => t.id)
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
      onSelectTask(nextId)
      e.preventDefault()
    }
  }

  return (
    <>
      {/* 操作条 */}
      <div className="cw-shell__page-header">
        <div className="cw-shell__page-header-status">
          <span style={{ fontSize: '12px', color: 'var(--cw-text-2)' }}>{contextText}</span>
        </div>
        <div className="cw-shell__page-header-actions">
          <Button variant="secondary" size="sm" disabled aria-label="查看（办理功能迁入中）">
            查看
          </Button>
          <Button variant="secondary" size="sm" disabled aria-label="退回（办理功能迁入中）">
            退回
          </Button>
          <Button variant="primary" size="sm" disabled aria-label={`${primaryLabel}（办理功能迁入中）`}>
            {primaryLabel}
          </Button>
        </div>
      </div>

      <div className="cw-shell__page-content">
        <div className="cw-shell__list-container">
          {/* 页面标题 */}
          <div style={{ marginBottom: '24px' }}>
            <h1 className="cw-shell__page-title">总览</h1>
            <div style={{ fontSize: '12px', color: 'var(--cw-text-2)', marginTop: '-16px' }}>{project.name}</div>
          </div>

          {/* 第一眼区 */}
          {!hasAnyTasks ? (
            <EmptyState message="这个项目还没有任务书" />
          ) : (
            <>
              <div style={{ marginBottom: '32px' }}>
                {heroTitle && (
                  <div style={{ fontSize: '11px', color: 'var(--cw-text-3)', marginBottom: '4px' }}>{heroTitle}</div>
                )}
                <div style={{ fontSize: '15px', fontWeight: 600, color: 'var(--cw-text)', marginBottom: '4px' }}>
                  {heroSubtitle}
                </div>
                {heroExtra && <div style={{ fontSize: '12px', color: 'var(--cw-text-2)' }}>{heroExtra}</div>}
              </div>

              {/* 任务列表 */}
              <div onKeyDown={handleKeyDown} tabIndex={0}>
                {(['waiting', 'running', 'failed', 'done', 'other'] as GroupKind[]).map((kind) => {
                  const groupTasks = groups[kind]
                  if (groupTasks.length === 0) return null

                  // 计算其他待办（非任务书的待办）
                  const otherPendingCount = kind === 'waiting' ? agenda.total - groupTasks.length : 0

                  return (
                    <div key={kind} style={{ marginBottom: '24px' }}>
                      <div
                        style={{
                          fontSize: '12px',
                          fontWeight: 600,
                          color: 'var(--cw-text-3)',
                          marginBottom: '8px',
                          display: 'flex',
                          alignItems: 'center',
                          gap: '8px',
                        }}
                      >
                        <span>{GROUP_LABELS[kind]}</span>
                        <span>{groupTasks.length}</span>
                        {otherPendingCount > 0 && (
                          <span style={{ fontSize: '12px', fontWeight: 400, color: 'var(--cw-text-2)' }}>
                            另有 {otherPendingCount} 件派发/沟通待办见顶栏
                          </span>
                        )}
                      </div>

                      <List aria-label={GROUP_LABELS[kind]}>
                        {groupTasks.map((task) => {
                          const latest = latestOf(task)
                          const employee = latest ? employeeOf(project, latest.employeeId) : undefined
                          const at = executionAt(latest)
                          const stage = deriveStage(task)
                          const stageStatus = deriveStageStatus(task)

                          const isWaitingGroup = kind === 'waiting'

                          // 只在有明确阶段时显示 StageBar
                          const showStageBar = stage !== null

                          return (
                            <Row
                              key={task.id}
                              id={task.id}
                              selected={task.id === selectedTaskId}
                              onClick={() => {
                                setFocusedId(task.id)
                                onSelectTask(task.id)
                              }}
                              twoLine={isWaitingGroup}
                              title={task.title}
                              secondary={
                                isWaitingGroup ? (
                                  <div style={{ display: 'flex', alignItems: 'center', gap: '8px' }}>
                                    <WaitingLine
                                      employeeId={employee?.id ?? 'unknown'}
                                      employeeName={employee?.name ?? null}
                                      object={
                                        task.state === 'awaiting_review'
                                          ? '签收'
                                          : task.state === 'failed'
                                            ? '处理失败'
                                            : '处理'
                                      }
                                      isWaitingYou={true}
                                    />
                                    {latest && (
                                      <>
                                        <span style={{ color: 'var(--cw-text-3)' }}>·</span>
                                        <span style={{ fontSize: '12px', color: 'var(--cw-text-2)' }}>v{latest.ordinal}</span>
                                      </>
                                    )}
                                    {at && (
                                      <>
                                        <span style={{ color: 'var(--cw-text-3)' }}>·</span>
                                        <ActivityTime value={at} />
                                      </>
                                    )}
                                  </div>
                                ) : (
                                  <div style={{ display: 'flex', alignItems: 'center', gap: '8px' }}>
                                    {employee && (
                                      <StatusSquare
                                        employeeId={employee.id}
                                        employeeName={employee.name}
                                        status={stageStatus}
                                        size={16}
                                      />
                                    )}
                                    {employee && <span>{employee.name}</span>}
                                    {latest && <span>v{latest.ordinal}</span>}
                                    {!showStageBar && task.state === 'unknown' && <span style={{ color: 'var(--cw-text-2)' }}>状态未知</span>}
                                    {!showStageBar && task.state === 'accepted' && <span style={{ color: 'var(--cw-status-done)' }}>已完成</span>}
                                    {at && <ActivityTime value={at} />}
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
              </div>
            </>
          )}
        </div>
      </div>
    </>
  )
}

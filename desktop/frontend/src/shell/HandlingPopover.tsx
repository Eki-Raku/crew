import { useEffect, useRef, useState, type ReactNode } from 'react'
import { ActivityTime, Button, Popover } from '@/ui'
import type { MVPOperationClient } from '@/features/bridge'
import type { ProjectSnapshot } from '@/features/types'
import type { AgendaKind, SnapProject } from '@/frame/chrome'
import { workRows } from './deskData'
import { splitWorkersByGroup, useHandling, type HandlingAction } from './useHandling'

export interface HandlingPopoverProps {
  project: SnapProject
  raw?: ProjectSnapshot
  client?: MVPOperationClient
  snapshot: boolean
  refresh: () => Promise<void>
  target: { kind: 'case' | 'task'; id: string; pending?: AgendaKind }
  open: boolean
  onOpenChange: (open: boolean) => void
  trigger?: ReactNode
  anchor?: ReactNode
  onReturnFocus?: () => void
  onHandled?: (targetKey: string, message: string) => void
  align?: 'start' | 'center' | 'end'
}

const CONFIRM_LABEL: Record<HandlingAction, string> = {
  签收: '已签收',
  退回: '已退回',
  回复: '已发送',
  开始沟通: '已发送',
  结束沟通: '已结束沟通',
  派发: '已派发',
  处理: '已派发',
  查看产物: '已查看',
}

export function HandlingPopover({
  project,
  raw,
  client,
  snapshot,
  refresh,
  target,
  open,
  onOpenChange,
  trigger,
  anchor,
  onReturnFocus,
  onHandled,
  align = 'end',
}: HandlingPopoverProps) {
  const [showReturnNote, setShowReturnNote] = useState(false)
  const [expanded, setExpanded] = useState(false)
  const [submittingAction, setSubmittingAction] = useState<HandlingAction>()
  const wasOpen = useRef(false)

  const selection = { kind: target.kind, id: target.id } as const
  const handling = useHandling({
    project,
    selection,
    raw,
    client,
    snapshot,
    refresh,
    onSuccess: doneAction => {
      onOpenChange(false)
      onHandled?.(target.kind + ':' + target.id, CONFIRM_LABEL[doneAction] ?? '已办理')
    },
  })

  const {
    task,
    item,
    run,
    artifact,
    workers,
    reports,
    body,
    error,
    busy,
    stale,
    draft,
    setDraft,
    employee,
    setEmployee,
    reviewable,
    unstarted,
    canAssign,
    primary,
    open: openAction,
    readReport,
    submit,
  } = handling

  useEffect(() => {
    if (open && !wasOpen.current) {
      setShowReturnNote(false)
      setExpanded(false)
      setSubmittingAction(undefined)
      const initial: HandlingAction = reviewable ? '签收' : primary ?? '查看产物'
      openAction(initial, true)
      if (reviewable && !snapshot && reports.length > 0) {
        readReport(reports.at(-1))
      }
    }
    wasOpen.current = open
  }, [open, openAction, primary, readReport, reports, reviewable, snapshot])

  const row = workRows(project).find(r => r.kind === target.kind && r.id === target.id)
  const kind: AgendaKind | undefined = target.pending ?? row?.pending
  const title = task?.title ?? item?.title ?? row?.title ?? ''
  const owner = row?.employee ?? '未知'
  const versionLabel = task
    ? artifact?.version ??
      task.executions?.at(-1)?.artifactVersion ??
      (task.latest ? 'v' + task.latest.ordinal : undefined)
    : item?.planVersion != null
      ? 'v' + item.planVersion
      : undefined

  const lines = body ? body.split('\n') : []
  const hasMoreLines = lines.length > 40
  const displayedArtifact = expanded || !hasMoreLines ? body : lines.slice(0, 40).join('\n')

  const managerName = project.employees?.find(e => e.id === item?.managerId)?.name ?? '项目经理'
  const questionText = [item?.turns?.at(-1)?.reply, ...(item?.turns?.at(-1)?.questions ?? [])]
    .filter(Boolean)
    .join('\n')

  const latestSnapExec = task?.executions?.at(-1)
  const failureReason = run?.error ?? latestSnapExec?.error ?? latestSnapExec?.review?.note
  const failureAt = row?.at

  async function runAction(next: HandlingAction) {
    setSubmittingAction(next)
    try {
      await submit(next)
    } finally {
      setSubmittingAction(undefined)
    }
  }

  return (
    <Popover
      open={open}
      onOpenChange={nextOpen => {
        if (!nextOpen && busy) return
        onOpenChange(nextOpen)
      }}
      onCloseAutoFocus={event => {
        if (onReturnFocus) {
          event.preventDefault()
          onReturnFocus()
        }
      }}
      trigger={trigger}
      anchor={anchor}
      align={align}
      className="cw-handling-popover"
      aria-label={'办理 · ' + title}
    >
      <div className="cw-handling-popover__inner">
        <div className="cw-handling-popover__header">
          <div className="cw-handling-popover__title">{title}</div>
          <div className="cw-handling-popover__meta">
            <span>{owner}</span>
            {versionLabel && <span>{versionLabel}</span>}
          </div>
        </div>

        {snapshot && (
          <div className="cw-handling-popover__readonly" role="note">
            只读快照，不能办理
          </div>
        )}

        {kind === 'review' && (
          <div className="cw-handling-popover__body">
            <div className="cw-handling-popover__section">
              <div className="cw-handling-popover__label">交付产物</div>
              {busy && !body ? (
                <div className="cw-handling-popover__muted">正在读取产物…</div>
              ) : body ? (
                <>
                  <pre className="cw-handling-popover__artifact">{displayedArtifact}</pre>
                  {hasMoreLines && !expanded && (
                    <button
                      type="button"
                      className="cw-handling-popover__expand"
                      onClick={() => setExpanded(true)}
                    >
                      展开全部（共 {lines.length} 行）
                    </button>
                  )}
                </>
              ) : (
                <div className="cw-handling-popover__muted">
                  {snapshot ? '只读快照未包含产物正文' : '暂无产物正文'}
                </div>
              )}
            </div>

            {task?.acceptance && task.acceptance.length > 0 && (
              <div className="cw-handling-popover__section">
                <div className="cw-handling-popover__label">验收条件</div>
                <ul className="cw-handling-popover__list">
                  {task.acceptance.map((acc, i) => (
                    <li key={i}>{acc}</li>
                  ))}
                </ul>
              </div>
            )}

            {showReturnNote && (
              <label className="cw-handling-popover__field">
                <span>退回原因与返工要求（必填）</span>
                <textarea
                  rows={3}
                  value={draft}
                  onChange={e => setDraft(e.target.value)}
                  placeholder="请填写具体修改意见…"
                />
              </label>
            )}

            <div className="cw-handling-popover__actions">
              {!showReturnNote ? (
                <>
                  <Button
                    size="sm"
                    variant="secondary"
                    disabled={snapshot || busy || stale}
                    onClick={() => setShowReturnNote(true)}
                  >
                    退回
                  </Button>
                  <Button
                    size="sm"
                    variant="primary"
                    disabled={snapshot || busy || stale}
                    loading={busy && submittingAction === '签收'}
                    onClick={() => void runAction('签收')}
                  >
                    签收
                  </Button>
                </>
              ) : (
                <>
                  <Button
                    size="sm"
                    variant="ghost"
                    disabled={busy}
                    onClick={() => {
                      setShowReturnNote(false)
                      setDraft('')
                    }}
                  >
                    取消
                  </Button>
                  <Button
                    size="sm"
                    variant="danger"
                    disabled={snapshot || busy || stale || !draft.trim()}
                    loading={busy && submittingAction === '退回'}
                    onClick={() => void runAction('退回')}
                  >
                    确认退回
                  </Button>
                </>
              )}
            </div>
          </div>
        )}

        {kind === 'reply' && (
          <div className="cw-handling-popover__body">
            {questionText && (
              <blockquote className="cw-handling-popover__quote">
                <div className="cw-handling-popover__speaker">{managerName}</div>
                <div>{questionText}</div>
              </blockquote>
            )}
            <label className="cw-handling-popover__field">
              <span>回复内容</span>
              <textarea
                rows={3}
                value={draft}
                onChange={e => setDraft(e.target.value)}
                placeholder="输入回复…"
              />
            </label>
            <div className="cw-handling-popover__actions">
              <Button
                size="sm"
                variant="primary"
                disabled={snapshot || busy || stale || !draft.trim()}
                loading={busy && (submittingAction === '回复' || submittingAction === '开始沟通')}
                onClick={() => void runAction(primary === '开始沟通' ? '开始沟通' : '回复')}
              >
                发送
              </Button>
            </div>
          </div>
        )}

        {kind === 'dispatch' && (
          <div className="cw-handling-popover__body">
            {task && (() => {
              const { execution, management } = splitWorkersByGroup(project, workers)
              return (
                <label className="cw-handling-popover__field">
                  <span>执行员工</span>
                  <select value={employee} onChange={e => setEmployee(e.target.value)} disabled={snapshot || busy}>
                    {execution.map(w => (
                      <option key={w.id} value={w.id}>
                        {w.label}
                      </option>
                    ))}
                    {management.length > 0 && (
                      <optgroup label="管理组">
                        {management.map(w => (
                          <option key={w.id} value={w.id}>
                            {w.label}
                          </option>
                        ))}
                      </optgroup>
                    )}
                  </select>
                </label>
              )
            })()}
            {item && unstarted.length > 0 && (
              <div className="cw-handling-popover__section">
                <div className="cw-handling-popover__label">待派发分工</div>
                <ul className="cw-handling-popover__list">
                  {item.plan?.assignments
                    .filter(a => unstarted.includes(a.taskId))
                    .map(a => (
                      <li key={a.taskId}>
                        {project.employees?.find(e => e.id === a.employeeId)?.name ?? a.employeeId} · {a.scope}
                      </li>
                    ))}
                </ul>
              </div>
            )}
            <div className="cw-handling-popover__actions">
              <Button
                size="sm"
                variant="primary"
                disabled={snapshot || busy || stale || (Boolean(task) && !workers.some(w => w.id === employee))}
                loading={busy && submittingAction === '派发'}
                onClick={() => void runAction('派发')}
              >
                派发
              </Button>
            </div>
          </div>
        )}

        {kind === 'failed' && (
          <div className="cw-handling-popover__body">
            {(failureReason || failureAt) && (
              <div className="cw-handling-popover__section">
                {failureReason && <div className="cw-handling-popover__failure">{failureReason}</div>}
                {failureAt && (
                  <div className="cw-handling-popover__muted">
                    时间：<ActivityTime value={failureAt} />
                  </div>
                )}
              </div>
            )}
            {canAssign && (
              <>
                {(() => {
                  const { execution, management } = splitWorkersByGroup(project, workers)
                  return (
                    <label className="cw-handling-popover__field">
                      <span>执行员工</span>
                      <select value={employee} onChange={e => setEmployee(e.target.value)} disabled={snapshot || busy}>
                        {execution.map(w => (
                          <option key={w.id} value={w.id}>
                            {w.label}
                          </option>
                        ))}
                        {management.length > 0 && (
                          <optgroup label="管理组">
                            {management.map(w => (
                              <option key={w.id} value={w.id}>
                                {w.label}
                              </option>
                            ))}
                          </optgroup>
                        )}
                      </select>
                    </label>
                  )
                })()}
                <div className="cw-handling-popover__actions">
                  <Button
                    size="sm"
                    variant="primary"
                    disabled={snapshot || busy || stale || !workers.some(w => w.id === employee)}
                    loading={busy && submittingAction === '处理'}
                    onClick={() => void runAction('处理')}
                  >
                    {employee === run?.employee_id ? '重新派发' : '改派'}
                  </Button>
                </div>
              </>
            )}
          </div>
        )}

        {stale && (
          <div role="alert" className="cw-shell__inline-error">
            对象已更新，请关闭后重新办理。
          </div>
        )}
        {error && (
          <div role="alert" className="cw-shell__inline-error">
            {error}
          </div>
        )}
      </div>
    </Popover>
  )
}

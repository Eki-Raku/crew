/** 项目管理维对话视图（从左栏「任务名 项目名」或右栏「联络管理岗」直达，UX-WHITEPAPER §7.1 & §7.2） */
import { useState } from 'react'
import { ActivityTime, Button, EmptyState, StatusBadge, StatusSquare, formatCompactCount } from '@/ui'
import type { StatusType } from '@/ui'
import { FolderOpen, MessageSquare } from '@/ui/icons'
import type { SnapCase, SnapProject } from '@/frame/chrome'
import type { HandlingContext } from '@/shell/ProjectsPage'
import { ActionBar } from '@/shell/ActionBar'
import { caseStateLabel, taskStateLabel } from '@/shell/labels'
import { newRequestId } from '@/features/bridge'
import './Conversations.css'

function badgeStatus(state: string): StatusType {
  if (state === 'discussing' || state === 'ready_to_dispatch') return 'waiting'
  if (state === 'manager_running' || state === 'dispatched') return 'running'
  if (state === 'completed' || state === 'accepted') return 'done'
  if (state === 'failed') return 'failed'
  return 'unknown'
}

export interface ManagementConversationViewProps {
  project?: SnapProject
  caseItem?: SnapCase
  handling?: HandlingContext
  canWrite: boolean
  onOpenProject: (projectId: string) => void
  onOpenDrawer?: () => void
  onSelectTask?: (taskId: string) => void
}

export function ManagementConversationView({
  project,
  caseItem,
  handling,
  canWrite,
  onOpenProject,
  onOpenDrawer,
  onSelectTask,
}: ManagementConversationViewProps) {
  const [draft, setDraft] = useState('')
  const [sending, setSending] = useState(false)
  const [sendError, setSendError] = useState('')

  if (!project || !caseItem) {
    return (
      <div className="cw-shell__page-content">
        <EmptyState
          title="未找到该管理对话"
          message="对应任务可能已归档或项目尚未加载，请在左栏选择其他对话或前往项目空间。"
        />
      </div>
    )
  }

  const isSolo = caseItem.binding?.kind === 'employee'
  const managerEmp = caseItem.managerId
    ? project.employees?.find((e) => e.id === caseItem.managerId)
    : undefined
  const managerName = managerEmp?.name ?? (isSolo ? '执行员工' : '管理负责人')
  const statusLabel = caseStateLabel(caseItem.state)
  const turns = caseItem.turns ?? []
  const assignments = (caseItem.assignmentTaskIds ?? [])
    .map((id) => project.tasks.find((t) => t.id === id))
    .filter((t): t is NonNullable<typeof t> => Boolean(t))

  const canDiscuss =
    canWrite &&
    Boolean(handling?.client) &&
    !handling?.snapshot &&
    caseItem.state === 'discussing'

  const sendMessage = async (action: 'discuss' | 'dispatch') => {
    if (!handling?.client || sending) return
    if (action === 'discuss' && !draft.trim()) return
    setSending(true)
    setSendError('')
    try {
      await handling.client.sendCaseMessage(
        project.id,
        caseItem.id,
        draft.trim(),
        action,
        newRequestId(),
      )
      setDraft('')
      await handling.refresh()
    } catch (err) {
      setSendError(err instanceof Error ? err.message : String(err))
    } finally {
      setSending(false)
    }
  }

  return (
    <div className="cw-conv-view" aria-label={`管理对话：${caseItem.title}`}>
      <header className="cw-conv-header">
        <div className="cw-conv-header__left">
          <div className="cw-conv-header__icon" aria-hidden="true">
            <MessageSquare size={16} />
          </div>
          <div className="cw-conv-header__meta">
            <div className="cw-conv-header__title-row">
              <h1 className="cw-conv-header__title" title={caseItem.title}>
                {caseItem.title}
              </h1>
              <button
                type="button"
                className="cw-conv-header__project-pill"
                onClick={() => onOpenProject(project.id)}
                title={`进入项目「${project.name}」工作区`}
              >
                <FolderOpen size={14} />
                {project.name}
              </button>
              <StatusBadge status={badgeStatus(caseItem.state)} label={statusLabel} />
            </div>
            <div className="cw-conv-header__sub">
              {isSolo ? `单人任务 · ${managerName}` : `${caseItem.teamName || '项目团队'} · 管理岗 ${managerName}`}
              {caseItem.planVersion !== null ? ` · 方案 v${caseItem.planVersion}` : ''}
              {assignments.length > 0 ? ` · ${formatCompactCount(assignments.length)} 个分工子任务` : ''}
            </div>
          </div>
        </div>
        {onOpenDrawer && (
          <div className="cw-conv-header__actions">
            <Button variant="ghost" size="sm" onClick={onOpenDrawer}>
              任务详情
            </Button>
          </div>
        )}
      </header>

      {/* 复用统一办理动作栏（非讨论态如待派发/已派发时显示，讨论态由底部输入栏直接发送回复与结束沟通） */}
      {handling && !canDiscuss && (
        <ActionBar
          key={`${project.id}/case/${caseItem.id}`}
          project={project}
          raw={handling.raw}
          selection={{ kind: 'case', id: caseItem.id }}
          client={handling.client}
          snapshot={handling.snapshot}
          refresh={handling.refresh}
        />
      )}

      <div className="cw-conv-stream">
        <div className="cw-conv-stream__inner">
          {/* 任务书摘要 */}
          {caseItem.brief?.markdown && (
            <section className="cw-conv-brief" aria-label="任务书原文">
              <div className="cw-conv-brief__head">
                <span>任务书 · {caseItem.brief.name || 'Brief'}</span>
                {caseItem.planVersion !== null && <span>方案 v{caseItem.planVersion}</span>}
              </div>
              <div className="cw-conv-brief__body">{caseItem.brief.markdown}</div>
            </section>
          )}

          {/* 对话历史轮次 */}
          {turns.length === 0 ? (
            <div className="cw-conv-brief">
              <div className="cw-conv-brief__body" style={{ color: 'var(--cw-text-3)' }}>
                尚无沟通记录。{canDiscuss ? '你可以在下方直接发送补充说明或要求。' : '当前任务已进入后续阶段，可查看下方分工方案或在右侧栏核对详情。'}
              </div>
            </div>
          ) : (
            turns.map((turn) => (
              <div key={turn.id} style={{ display: 'flex', flexDirection: 'column', gap: '10px' }}>
                {turn.text && (
                  <article className="cw-conv-msg cw-conv-msg--user">
                    <div className="cw-conv-msg__meta">
                      <span className="cw-conv-msg__author">你</span>
                      {turn.at && <ActivityTime value={turn.at} />}
                    </div>
                    <div className="cw-conv-msg__body">{turn.text}</div>
                  </article>
                )}
                {(turn.reply || (turn.questions && turn.questions.length > 0)) && (
                  <article className="cw-conv-msg">
                    <div className="cw-conv-msg__meta">
                      <span className="cw-conv-msg__author">
                        {managerEmp && (
                          <StatusSquare
                            employeeId={managerEmp.id}
                            employeeName={managerEmp.name}
                            model={managerEmp.model ?? undefined}
                            provider={project.channels.find((c) => c.id === managerEmp.channelId)?.provider}
                            channelId={managerEmp.channelId ?? undefined}
                            status={badgeStatus(caseItem.state)}
                            size={16}
                          />
                        )}
                        {managerName}
                      </span>
                      {turn.at && <ActivityTime value={turn.at} />}
                    </div>
                    {turn.reply && <div className="cw-conv-msg__body">{turn.reply}</div>}
                    {turn.questions && turn.questions.length > 0 && (
                      <ul className="cw-conv-msg__questions">
                        {turn.questions.map((q, idx) => (
                          <li key={idx}>{q}</li>
                        ))}
                      </ul>
                    )}
                  </article>
                )}
              </div>
            ))
          )}

          {/* 已生成的分工子任务 */}
          {assignments.length > 0 && (
            <section className="cw-conv-plan" aria-label="关联分工子任务">
              <div className="cw-conv-plan__title">
                已拆分的分工子任务（{formatCompactCount(assignments.length)} 项）
              </div>
              <div className="cw-conv-plan__list">
                {assignments.map((t) => (
                  <button
                    key={t.id}
                    type="button"
                    className="cw-conv-plan__item"
                    onClick={() => onSelectTask?.(t.id)}
                  >
                    <span>{t.title}</span>
                    <StatusBadge
                      status={
                        t.state === 'accepted'
                          ? 'done'
                          : t.state === 'failed' || t.state === 'stopped'
                            ? 'failed'
                            : t.state === 'running' || t.state === 'starting'
                              ? 'running'
                              : 'waiting'
                      }
                      label={taskStateLabel(t.state)}
                    />
                  </button>
                ))}
              </div>
            </section>
          )}
        </div>
      </div>

      {/* 底部输入栏 */}
      <footer className="cw-conv-composer">
        <div className="cw-conv-composer__inner">
          {sendError && (
            <div role="alert" className="cw-shell__inline-error">
              {sendError}
            </div>
          )}
          <textarea
            className="cw-conv-composer__input"
            value={draft}
            disabled={!canDiscuss || sending}
            onChange={(e) => setDraft(e.target.value)}
            aria-label="回复管理岗输入框"
            placeholder={
              canDiscuss
                ? `向 ${managerName} 补充说明或答复问题…`
                : `当前处于「${statusLabel}」阶段，可点击上方按钮办理或返回项目空间查看进展`
            }
          />
          <div className="cw-conv-composer__bar">
            <span className="cw-conv-composer__hint">
              {canDiscuss ? '发送后会由管理岗继续推进讨论或生成分工方案' : `所属项目：${project.name}`}
            </span>
            <div className="cw-conv-composer__actions">
              {canDiscuss && (
                <>
                  <Button
                    variant="secondary"
                    size="sm"
                    disabled={sending}
                    onClick={() => void sendMessage('dispatch')}
                  >
                    结束沟通并生成方案
                  </Button>
                  <Button
                    variant="primary"
                    size="sm"
                    loading={sending}
                    disabled={!draft.trim() || sending}
                    onClick={() => void sendMessage('discuss')}
                  >
                    发送回复
                  </Button>
                </>
              )}
            </div>
          </div>
        </div>
      </footer>
    </div>
  )
}

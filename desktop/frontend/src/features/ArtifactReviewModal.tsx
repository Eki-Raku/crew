import { useEffect, useId, useState } from 'react'
import { Disclosure } from '@/app/workspace'
import {
  Badge,
  Banner,
  Button,
  CodeBlock,
  Field,
  KeyValue,
  Modal,
  TextArea,
} from '@/components'
import { newRequestId } from './bridge'
import type { MVPOperationClient } from './bridge'
import {
  canSubmitExecutionReview,
  employeeLabel,
  parseTaskObjectiveForDisplay,
  resolveExecutionReview,
  shortVersionLabel,
} from './state'
import type { TaskOriginInfo } from './state'
import type { Artifact, Employee, Execution, Task } from './types'

export interface ArtifactReviewModalProps {
  open: boolean
  projectId: string
  task: Task | null
  execution: Execution | null
  artifact: Artifact | null
  artifactText: string | null
  loading: boolean
  loadError: string
  employees?: Employee[]
  origin?: TaskOriginInfo | null
  client: MVPOperationClient
  onClose: () => void
  onReviewed: () => Promise<void>
  onNotice: (tone: 'success' | 'danger' | 'info', title: string, description?: string) => void
}

export function ArtifactReviewModal({
  open,
  projectId,
  task,
  execution,
  artifact,
  artifactText,
  loading,
  loadError,
  employees = [],
  origin,
  client,
  onClose,
  onReviewed,
  onNotice,
}: ArtifactReviewModalProps) {
  const noteId = useId()
  const [outcome, setOutcome] = useState<'accepted' | 'returned'>('accepted')
  const [note, setNote] = useState('')
  const [submitting, setSubmitting] = useState(false)
  const [reviewError, setReviewError] = useState('')

  useEffect(() => {
    if (!open) return
    setOutcome('accepted')
    setNote('')
    setReviewError('')
  }, [open, task?.id, execution?.id, artifact?.id, artifact?.version])

  const handleSubmit = async (event: React.FormEvent) => {
    event.preventDefault()
    if (!task || !execution || !artifact || submitting || !canReview) return
    if (outcome === 'returned' && !note.trim()) {
      setReviewError('退回返工时必须填写具体退回原因与修改要求。')
      return
    }
    setSubmitting(true)
    setReviewError('')
    try {
      await client.reviewTask(
        {
          project_id: projectId,
          task_id: task.id,
          execution_id: execution.id,
          artifact_id: artifact.id,
          version: artifact.version,
          outcome,
          ...(note.trim() ? { note: note.trim() } : {}),
        },
        newRequestId(),
      )
      await onReviewed()
      onNotice(
        'success',
        outcome === 'accepted' ? '任务产物已签收' : '任务已退回返工',
        `${task.title} · ${shortVersionLabel(artifact.version)}`,
      )
      setNote('')
      onClose()
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err)
      setReviewError(msg)
      onNotice('danger', '提交验收结论失败', msg)
    } finally {
      setSubmitting(false)
    }
  }

  const parsedObjective = task ? parseTaskObjectiveForDisplay(task.objective) : null
  const execOrdinal =
    task && execution ? task.executions.findIndex((x) => x.id === execution.id) + 1 : 0
  const assigneeName = execution ? employeeLabel(employees, execution.employee_id) : ''
  const liveArtifact = task?.executions.at(-1)?.artifact
  const canReview = canSubmitExecutionReview(task, execution) && Boolean(
    artifact && liveArtifact && artifact.id === liveArtifact.id && artifact.version === liveArtifact.version,
  )
  const execReview = resolveExecutionReview(task ?? undefined, execution ?? undefined)

  return (
    <Modal
      open={open}
      onClose={onClose}
      size="lg"
      title={
        task
          ? canReview
            ? `产物核验与签收：${task.title}`
            : `产物查看：${task.title}`
          : '产物核验'
      }
      description={
        execution
          ? [
              assigneeName,
              execOrdinal > 0 ? `第 ${execOrdinal} 次执行` : '',
              origin ? `来源：${origin.caseTitle}` : '',
            ]
              .filter(Boolean)
              .join(' · ')
          : '从本地控制库实时读取已登记产物内容'
      }
    >
      <div className="cw-stack">
        {loadError ? <Banner tone="danger" title="读取产物失败" description={loadError} /> : null}
        {reviewError ? <Banner tone="danger" title="验收提交失败" description={reviewError} /> : null}
        {execReview ? (
          <Banner
            tone={execReview.outcome === 'accepted' ? 'success' : 'warning'}
            title={
              execReview.outcome === 'accepted'
                ? '该版本结论：已签收通过（只读）'
                : '该版本结论：已退回返工（只读）'
            }
            description={execReview.note || undefined}
          />
        ) : !canReview && task && execution && artifact ? (
          <Banner
            tone="info"
            title="历史或非待签收版本（只读）"
            description="仅当任务处于待签收且查看最新待审执行产物时可提交签收或退回决定。"
          />
        ) : null}

        {task && parsedObjective ? (
          <div className="cw-stack cw-stack--tight">
            <KeyValue
              items={[
                {
                  key: 'obj',
                  label: '对照目标',
                  value: parsedObjective.summaryText,
                },
                {
                  key: 'ver',
                  label: '产物状态',
                  value: artifact ? (
                    <Badge tone="info">{shortVersionLabel(artifact.version)}</Badge>
                  ) : (
                    '未登记'
                  ),
                },
              ]}
            />
            {parsedObjective.hasInternalDetails ? (
              <Disclosure title="派单上下文与随附材料原文" defaultOpen={false}>
                <CodeBlock
                  title="派单目标与本地材料快照"
                  code={parsedObjective.rawObjective}
                  maxHeight={220}
                  wrap
                />
              </Disclosure>
            ) : null}
            {execution ? (
              <Disclosure title="技术回执标识" defaultOpen={false}>
                <KeyValue
                  items={[
                    ...(artifact
                      ? [
                          { key: 'art', label: '产物标识', value: artifact.id, mono: true },
                          { key: 'verFull', label: '产物摘要', value: artifact.version, mono: true },
                        ]
                      : []),
                    { key: 'exec', label: '执行编号', value: execution.id, mono: true },
                    {
                      key: 'sess',
                      label: '原生会话',
                      value: execution.session_id || '未知',
                      mono: true,
                    },
                  ]}
                />
              </Disclosure>
            ) : null}
            <div>
              <div className="cw-field__label" style={{ marginBottom: 4 }}>
                验收条件对照
              </div>
              <ul className="cw-checklist">
                {task.acceptance.map((item, idx) => (
                  <li key={idx} className="cw-checklist__item">
                    <span className="cw-checklist__mark" aria-hidden="true">
                      •
                    </span>
                    <span className="cw-checklist__body">
                      <span className="cw-checklist__label">{item}</span>
                    </span>
                  </li>
                ))}
              </ul>
            </div>
          </div>
        ) : null}

        {loading ? (
          <Banner tone="info" title="正在读取产物内容…" />
        ) : artifactText !== null ? (
          <CodeBlock
            title="交付产物正文"
            code={artifactText}
            maxHeight={280}
            wrap
          />
        ) : null}

        {canReview && task && execution && artifact && !loading && !loadError ? (
          <form className="cw-stack" onSubmit={handleSubmit} noValidate>
            <div className="cw-row" role="group" aria-label="验收决定">
              <Button
                type="button"
                variant={outcome === 'accepted' ? 'primary' : 'secondary'}
                onClick={() => {
                  setOutcome('accepted')
                  setReviewError('')
                }}
              >
                签收通过（Accepted）
              </Button>
              <Button
                type="button"
                variant={outcome === 'returned' ? 'danger' : 'secondary'}
                onClick={() => {
                  setOutcome('returned')
                  setReviewError('')
                }}
              >
                退回返工（Returned）
              </Button>
            </div>

            <Field
              label={outcome === 'returned' ? '退回原因与返工要求（必填）' : '签收说明（可选）'}
              htmlFor={noteId}
              required={outcome === 'returned'}
            >
              <TextArea
                id={noteId}
                name="review_note"
                rows={3}
                value={note}
                onChange={(e) => {
                  setNote(e.target.value)
                  setReviewError('')
                }}
                placeholder={
                  outcome === 'returned'
                    ? '请说明未满足哪条验收条件，退回后可改派其他员工或订阅继续执行。'
                    : '可填写核验记录或签收备注。'
                }
                required={outcome === 'returned'}
              />
            </Field>

            <div className="cw-row cw-row--end">
              <Button type="button" variant="ghost" onClick={onClose}>
                关闭
              </Button>
              <Button
                type="submit"
                variant={outcome === 'returned' ? 'danger' : 'primary'}
                loading={submitting}
              >
                {outcome === 'accepted' ? '确认签收通过' : '确认退回任务'}
              </Button>
            </div>
          </form>
        ) : (
          <div className="cw-row cw-row--end">
            <Button type="button" variant="primary" onClick={onClose}>
              关闭
            </Button>
          </div>
        )}
      </div>
    </Modal>
  )
}

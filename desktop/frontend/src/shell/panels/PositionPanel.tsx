/** 新建 / 编辑岗位右侧抽屉（§18.5.3 / §18.7） */
import { useEffect, useMemo, useRef, useState } from 'react'
import { formatBridgeErrorMessage, MVPBridgeError, newRequestId, type MVPOperationClient } from '@/features/bridge'
import type { Channel, Employee, Position, PositionDimension } from '@/features/types'
import { dimensionLabel, sortPositionsByDimension } from '../labels'
import {
  Button,
  ChannelIcon,
  channelShortName,
  Dialog,
  FormField,
  FormSection,
  formatCompactCount,
  Menu,
  SegmentedControl,
  SidePanel,
  StatusSquare,
  TextInput,
  useToast,
} from '@/ui'
import { IconAlertCircle, IconChevronDown } from '@/ui/icons'

export function getArchivePositionSummary(members: readonly { enabled: boolean }[]) {
  const enabledCount = members.filter((e) => e.enabled).length
  const disabledCount = members.length - enabledCount
  const blocked = enabledCount > 0
  const message = blocked
    ? `该岗位下仍有 ${formatCompactCount(enabledCount)} 位启用中的员工，请先移岗或停用。`
    : disabledCount > 0
      ? `归档后该岗位将从团队列表隐藏，历史执行记录保留。岗位内 ${formatCompactCount(disabledCount)} 位已停用员工会随岗位一并隐藏。`
      : '归档后该岗位将从团队列表隐藏，历史执行记录保留。'
  return { enabledCount, disabledCount, blocked, message }
}

export interface PositionPanelProps {
  open: boolean
  onOpenChange: (open: boolean) => void
  mode: 'create' | 'edit'
  projectId: string
  projectName: string
  positions: Position[]
  position?: Position
  defaultDimension?: PositionDimension
  pendingCount?: number
  members: Employee[]
  channels: Channel[]
  client?: MVPOperationClient
  returnFocusRef?: React.RefObject<HTMLElement | null>
  onAfterWrite: () => Promise<void>
}

export function PositionPanel({
  open,
  onOpenChange,
  mode,
  projectId,
  projectName,
  positions,
  position,
  defaultDimension = 'execution',
  pendingCount = 0,
  members,
  channels,
  client,
  returnFocusRef,
  onAfterWrite,
}: PositionPanelProps) {
  const { toast } = useToast()
  const nameRef = useRef<HTMLInputElement>(null)
  const cancelArchiveRef = useRef<HTMLButtonElement>(null)

  const [name, setName] = useState('')
  const [initialName, setInitialName] = useState('')
  const [nameError, setNameError] = useState<string | undefined>()
  const [dimension, setDimension] = useState<PositionDimension>('execution')
  const [initialDimension, setInitialDimension] = useState<PositionDimension>('execution')
  const [dimensionError, setDimensionError] = useState<string | undefined>()
  const [formError, setFormError] = useState<string | null>(null)
  const [submitting, setSubmitting] = useState(false)
  const [movingEmployeeId, setMovingEmployeeId] = useState<string | null>(null)
  const [archiveOpen, setArchiveOpen] = useState(false)
  const [archiving, setArchiving] = useState(false)
  const [archiveError, setArchiveError] = useState<string | null>(null)

  const requestStateRef = useRef<{ signature: string; requestId: string } | null>(null)
  const archiveRequestIdRef = useRef<string | null>(null)

  useEffect(() => {
    if (!open) return
    const nextName = mode === 'edit' ? (position?.name ?? '') : ''
    const nextDimension: PositionDimension = mode === 'edit' ? (position?.dimension ?? 'execution') : defaultDimension
    setName(nextName)
    setInitialName(nextName)
    setNameError(undefined)
    setDimension(nextDimension)
    setInitialDimension(nextDimension)
    setDimensionError(undefined)
    setFormError(null)
    setSubmitting(false)
    setMovingEmployeeId(null)
    setArchiveOpen(false)
    setArchiving(false)
    setArchiveError(null)
    requestStateRef.current = null
    archiveRequestIdRef.current = null
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, mode, position?.id, defaultDimension])

  const isDirty = name !== initialName || dimension !== initialDimension
  const editTargetMissing = mode === 'edit' && position != null && !positions.some((p) => p.id === position.id)

  const validateName = (rawName: string): string | undefined => {
    const trimmed = rawName.trim()
    if (!trimmed) return '请输入岗位名称'
    if (trimmed.length > 40) return '岗位名称最多 40 个字符'
    const conflict = positions.some(
      (p) => p.name.trim() === trimmed && (mode === 'create' || p.id !== position?.id),
    )
    if (conflict) return '当前项目已存在同名岗位'
    return undefined
  }

  const getRequestId = (signature: string) => {
    if (requestStateRef.current?.signature === signature) {
      return requestStateRef.current.requestId
    }
    const requestId = newRequestId()
    requestStateRef.current = { signature, requestId }
    return requestId
  }

  const primaryDisabled = useMemo(() => {
    if (submitting || editTargetMissing) return true
    if (mode === 'edit' && !isDirty) return true
    return false
  }, [submitting, editTargetMissing, mode, isDirty])

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault()
    if (submitting || editTargetMissing) return
    if (mode === 'edit' && !isDirty) return

    const err = validateName(name)
    if (err) {
      setNameError(err)
      nameRef.current?.focus()
      return
    }
    if (dimension !== 'coordination' && dimension !== 'execution') {
      setDimensionError('请选择岗位所属维度')
      return
    }
    if (!client) {
      setFormError('当前未连接桌面宿主，无法保存。')
      return
    }

    const trimmed = name.trim()
    const signature = JSON.stringify({ mode, projectId, posId: position?.id ?? '', name: trimmed, dimension })
    const requestId = getRequestId(signature)

    setSubmitting(true)
    setFormError(null)
    setNameError(undefined)
    setDimensionError(undefined)
    try {
      if (mode === 'create') {
        await client.createPosition(projectId, trimmed, dimension, requestId)
        await onAfterWrite()
        onOpenChange(false)
        toast({ message: `已创建岗位「${trimmed}」`, tone: 'done' })
      } else if (position) {
        await client.updatePosition(
          { project_id: projectId, position_id: position.id, name: trimmed, dimension },
          requestId,
        )
        await onAfterWrite()
        onOpenChange(false)
        toast({ message: `已更新岗位「${trimmed}」`, tone: 'done' })
      }
    } catch (error) {
      if (error instanceof MVPBridgeError && error.code === 'conflict') {
        setNameError(error.message || '当前项目已存在同名岗位')
        return
      }
      if (error instanceof MVPBridgeError && error.code === 'not_found') {
        setFormError('对象已不存在或已被归档，请刷新后重试')
        void onAfterWrite()
        return
      }
      setFormError(formatBridgeErrorMessage(error))
    } finally {
      setSubmitting(false)
    }
  }

  const handleMoveMember = async (emp: Employee, targetPosition: Position) => {
    if (!client || movingEmployeeId) return
    setMovingEmployeeId(emp.id)
    setFormError(null)
    try {
      await client.saveEmployee(
        {
          project_id: projectId,
          employee_id: emp.id,
          position_id: targetPosition.id,
          name: emp.name,
          channel_id: emp.channel_id,
          model: emp.model,
          effort: emp.effort,
          instructions: emp.instructions,
          enabled: emp.enabled,
        },
        newRequestId(),
      )
      await onAfterWrite()
      toast({ message: `已将「${emp.name}」移至「${targetPosition.name}」`, tone: 'done' })
    } catch (error) {
      setFormError(formatBridgeErrorMessage(error))
    } finally {
      setMovingEmployeeId(null)
    }
  }

  const archiveSummary = useMemo(() => getArchivePositionSummary(members), [members])
  const sortedMembers = useMemo(
    () => [...members].sort((a, b) => Number(!a.enabled) - Number(!b.enabled)),
    [members],
  )

  const handleConfirmArchive = async () => {
    if (!client || !position || archiving || archiveSummary.blocked) return
    if (!archiveRequestIdRef.current) {
      archiveRequestIdRef.current = newRequestId()
    }
    setArchiving(true)
    setArchiveError(null)
    try {
      await client.archivePosition(
        { project_id: projectId, position_id: position.id, archived: true },
        archiveRequestIdRef.current,
      )
      setArchiveOpen(false)
      onOpenChange(false)
      await onAfterWrite()
      toast({ message: `已归档岗位「${position.name}」`, tone: 'done' })
    } catch (error) {
      setArchiveError(formatBridgeErrorMessage(error))
    } finally {
      setArchiving(false)
    }
  }

  const otherPositions = sortPositionsByDimension(positions.filter((p) => p.id !== position?.id))

  return (
    <>
      <SidePanel
        open={open}
        onOpenChange={onOpenChange}
        title={mode === 'create' ? '新建岗位' : '编辑岗位'}
        subtitle={`所属项目：${projectName}`}
        size="sm"
        dirty={isDirty}
        busy={submitting || archiving || movingEmployeeId !== null}
        initialFocusRef={nameRef}
        returnFocusRef={returnFocusRef}
        footerStart={
          mode === 'edit' && position ? (
            <Button
              variant="danger"
              disabled={submitting || editTargetMissing}
              onClick={() => {
                setArchiveError(null)
                archiveRequestIdRef.current = null
                setArchiveOpen(true)
              }}
            >
              归档岗位
            </Button>
          ) : undefined
        }
        footer={
          <>
            <Button variant="secondary" disabled={submitting} onClick={() => onOpenChange(false)}>
              取消
            </Button>
            <Button
              type="submit"
              form="position-panel-form"
              variant="primary"
              loading={submitting}
              disabled={primaryDisabled}
              aria-label={mode === 'edit' && !isDirty ? '尚未修改内容' : undefined}
            >
              {mode === 'create' ? '创建岗位' : '保存'}
            </Button>
          </>
        }
      >
        <form id="position-panel-form" onSubmit={(e) => void handleSubmit(e)} noValidate>
          {editTargetMissing && (
            <div className="cw-shell__panel-inline-error" role="alert">
              <IconAlertCircle size={14} />
              <span>该对象已不存在或已被归档，无法继续保存</span>
            </div>
          )}

          <FormSection title="岗位信息">
            <FormField label="岗位名称" required error={nameError}>
              <TextInput
                ref={nameRef}
                value={name}
                placeholder="例如：前端架构 / 安全审计"
                disabled={submitting}
                onChange={(e) => {
                  setName(e.target.value)
                  if (nameError) setNameError(undefined)
                  if (formError) setFormError(null)
                }}
                onBlur={() => {
                  const err = validateName(name)
                  if (err) setNameError(err)
                }}
              />
            </FormField>

            <FormField
              label="所属维度"
              required
              error={dimensionError}
              hint={
                dimension === 'coordination'
                  ? '负责沟通需求、派发任务、签收与退回（如项目经理、PMO）'
                  : '负责领取任务、独立执行与交付产物（如后端开发、架构师、运维）'
              }
            >
              <SegmentedControl
                className="cw-shell__dimension-segment"
                aria-label="所属维度"
                aria-required={true}
                disabled={submitting}
                value={dimension}
                options={[
                  { value: 'coordination', label: '管理协调' },
                  { value: 'execution', label: '控制执行' },
                ]}
                onChange={(val) => {
                  if (val === 'coordination' || val === 'execution') {
                    setDimension(val)
                    if (dimensionError) setDimensionError(undefined)
                    if (formError) setFormError(null)
                  }
                }}
              />
            </FormField>
            {mode === 'edit' && initialDimension === 'coordination' && dimension === 'execution' && pendingCount > 0 && (
              <div className="cw-shell__panel-inline-warning" role="status">
                <IconAlertCircle size={14} />
                <span>
                  该岗位下有 {formatCompactCount(pendingCount)} 项待办；改为控制执行后，已有待办将转入「未归属管理岗」，历史记录保留。
                </span>
              </div>
            )}
          </FormSection>

          {mode === 'edit' && (
            <FormSection title={`该岗位成员 · ${formatCompactCount(members.length)} 人`}>
              {members.length === 0 ? (
                <div className="cw-shell__panel-muted-line">该岗位暂无员工</div>
              ) : (
                <div className="cw-shell__panel-member-list">
                  {sortedMembers.map((emp) => {
                    const ch = channels.find((c) => c.id === emp.channel_id)
                    const chShort = ch ? channelShortName(ch) : '未知渠道'
                    return (
                      <div key={emp.id} className="cw-shell__panel-member-row" data-disabled={!emp.enabled || undefined}>
                        <div className="cw-shell__panel-member-info">
                          <StatusSquare
                            employeeId={emp.id}
                            employeeName={emp.name}
                            status={emp.enabled ? 'idle' : 'unknown'}
                            size={16}
                          />
                          <span className="cw-shell__panel-member-name">{emp.name}</span>
                          {!emp.enabled && <span className="cw-shell__disabled-badge">已停用</span>}
                          <span className="cw-shell__panel-member-meta" title={ch?.name ?? chShort}>
                            {ch && <ChannelIcon id={ch.id} provider={ch.provider} size={14} />}
                            <span>{chShort}</span>
                          </span>
                        </div>
                        {otherPositions.length > 0 ? (
                          <Menu
                            align="end"
                            trigger={
                              <button
                                type="button"
                                className="ui-button ui-button--ghost ui-button--sm"
                                disabled={movingEmployeeId === emp.id}
                              >
                                移岗
                                <IconChevronDown size={14} />
                              </button>
                            }
                            items={otherPositions.map((target) => ({
                              id: target.id,
                              label: (
                                <span className="cw-shell__menu-item-with-meta">
                                  <span>{target.name}</span>
                                  <span className="cw-shell__menu-item-meta">{dimensionLabel(target.dimension)}</span>
                                </span>
                              ),
                              onSelect: () => void handleMoveMember(emp, target),
                            }))}
                          />
                        ) : (
                          <span
                            className="cw-shell__panel-muted-line"
                            title="项目内没有其他可移入的岗位"
                          >
                            无其他岗位
                          </span>
                        )}
                      </div>
                    )
                  })}
                </div>
              )}
            </FormSection>
          )}

          {formError && (
            <div className="cw-shell__panel-form-error" role="alert">
              <IconAlertCircle size={14} />
              <span>{formError}</span>
            </div>
          )}
        </form>
      </SidePanel>

      {position && (
        <Dialog
          open={archiveOpen}
          onOpenChange={setArchiveOpen}
          stacked
          dismissDisabled={archiving}
          initialFocusRef={cancelArchiveRef}
          title={`归档岗位「${position.name}」`}
          footer={
            <>
              <Button
                ref={cancelArchiveRef}
                variant="secondary"
                disabled={archiving}
                onClick={() => setArchiveOpen(false)}
              >
                取消
              </Button>
              <Button
                variant="danger"
                loading={archiving}
                disabled={archiveSummary.blocked}
                onClick={() => void handleConfirmArchive()}
              >
                归档岗位
              </Button>
            </>
          }
        >
          <div className="cw-shell__confirm-body">
            <p className="ui-dialog__body-text">{archiveSummary.message}</p>
            {archiveError && (
              <div className="cw-shell__panel-form-error" role="alert">
                <IconAlertCircle size={14} />
                <span>{archiveError}</span>
              </div>
            )}
          </div>
        </Dialog>
      )}
    </>
  )
}

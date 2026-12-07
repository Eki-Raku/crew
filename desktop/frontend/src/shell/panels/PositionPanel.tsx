/** 新建 / 编辑岗位右侧抽屉（§18.5.3 / §19.3-二） */
import { useEffect, useMemo, useRef, useState } from 'react'
import { formatBridgeErrorMessage, MVPBridgeError, newRequestId, type MVPOperationClient } from '@/features/bridge'
import type { Channel, Employee, Position, PositionGroup, Team } from '@/features/types'
import { groupLabel } from '../labels'
import {
  Button,
  ChannelIcon,
  channelShortName,
  Dialog,
  FormField,
  FormSection,
  formatCompactCount,
  SegmentedControl,
  SidePanel,
  StatusSquare,
  Textarea,
  TextInput,
  useToast,
} from '@/ui'
import { IconAlertCircle } from '@/ui/icons'

const NO_TEAMS: Team[] = []

export function getArchivePositionSummary(members: readonly { enabled: boolean }[], affectedTeams: readonly Team[] = NO_TEAMS) {
  const enabledCount = members.filter((e) => e.enabled).length
  const disabledCount = members.length - enabledCount
  const blocked = enabledCount > 0
  const teamNote =
    affectedTeams.length > 0
      ? `归档后将从「${affectedTeams.map((t) => t.name).join('、')}」的模板岗位槽位中移除。`
      : ''
  const message = blocked
    ? `该岗位仍有 ${formatCompactCount(enabledCount)} 位启用中的员工，请先为这些员工更换岗位或停用后再归档。`
    : disabledCount > 0
      ? `归档后该岗位将从岗位池隐藏，历史执行记录保留。仍关联该岗位的 ${formatCompactCount(disabledCount)} 位已停用员工保持原状。${teamNote}`
      : `归档后该岗位将从岗位池隐藏，历史执行记录保留。${teamNote}`
  return { enabledCount, disabledCount, blocked, message }
}

export interface PositionPanelProps {
  open: boolean
  onOpenChange: (open: boolean) => void
  mode: 'create' | 'edit'
  positions: Position[]
  position?: Position
  initialGroup?: PositionGroup
  members: Employee[]
  teams?: Team[]
  channels: Channel[]
  client?: MVPOperationClient
  returnFocusRef?: React.RefObject<HTMLElement | null>
  onEditEmployee?: (employeeId: string) => void
  onAfterWrite: () => Promise<void>
}

export function PositionPanel({
  open,
  onOpenChange,
  mode,
  positions,
  position,
  initialGroup = 'execution',
  members,
  teams = NO_TEAMS,
  channels,
  client,
  returnFocusRef,
  onEditEmployee,
  onAfterWrite,
}: PositionPanelProps) {
  const { toast } = useToast()
  const nameRef = useRef<HTMLInputElement>(null)
  const cancelArchiveRef = useRef<HTMLButtonElement>(null)

  const [name, setName] = useState('')
  const [initialName, setInitialName] = useState('')
  const [nameError, setNameError] = useState<string | undefined>()
  const [group, setGroup] = useState<PositionGroup>('execution')
  const [savedGroup, setSavedGroup] = useState<PositionGroup>('execution')
  const [groupError, setGroupError] = useState<string | undefined>()
  const [prompt, setPrompt] = useState('')
  const [initialPrompt, setInitialPrompt] = useState('')
  const [promptError, setPromptError] = useState<string | undefined>()
  const [formError, setFormError] = useState<string | null>(null)
  const [submitting, setSubmitting] = useState(false)
  const [archiveOpen, setArchiveOpen] = useState(false)
  const [archiving, setArchiving] = useState(false)
  const [archiveError, setArchiveError] = useState<string | null>(null)

  const requestStateRef = useRef<{ signature: string; requestId: string } | null>(null)
  const archiveRequestIdRef = useRef<string | null>(null)

  useEffect(() => {
    if (!open) return
    const nextName = mode === 'edit' ? (position?.name ?? '') : ''
    const nextGroup: PositionGroup = mode === 'edit' ? (position?.group ?? 'execution') : initialGroup
    const nextPrompt = mode === 'edit' ? (position?.prompt ?? '') : ''
    setName(nextName)
    setInitialName(nextName)
    setNameError(undefined)
    setGroup(nextGroup)
    setSavedGroup(nextGroup)
    setGroupError(undefined)
    setPrompt(nextPrompt)
    setInitialPrompt(nextPrompt)
    setPromptError(undefined)
    setFormError(null)
    setSubmitting(false)
    setArchiveOpen(false)
    setArchiving(false)
    setArchiveError(null)
    requestStateRef.current = null
    archiveRequestIdRef.current = null
  }, [open, mode, position?.id, position?.name, position?.group, position?.prompt, initialGroup])

  const isDirty = name !== initialName || (mode === 'create' && group !== savedGroup) || prompt !== initialPrompt
  const editTargetMissing = mode === 'edit' && position != null && !positions.some((p) => p.id === position.id)

  const validateName = (rawName: string): string | undefined => {
    const trimmed = rawName.trim()
    if (!trimmed) return '请输入岗位名称'
    if (trimmed.length > 40) return '岗位名称最多 40 个字符'
    const conflict = positions.some(
      (p) => !p.archived && p.name.trim() === trimmed && (mode === 'create' || p.id !== position?.id),
    )
    if (conflict) return '岗位池已存在同名岗位'
    return undefined
  }

  const validatePrompt = (rawPrompt: string): string | undefined => {
    const trimmed = rawPrompt.trim()
    if ([...trimmed].length > 8000) return '岗位提示词最多 8000 个字符'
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
    const pErr = validatePrompt(prompt)
    if (err) {
      setNameError(err)
      nameRef.current?.focus()
      return
    }
    if (group !== 'management' && group !== 'execution') {
      setGroupError('请选择岗位所属分组')
      return
    }
    if (pErr) {
      setPromptError(pErr)
      return
    }
    if (!client) {
      setFormError('当前未连接桌面宿主，无法保存。')
      return
    }

    const trimmed = name.trim()
    const trimmedPrompt = prompt.trim()
    const signature = JSON.stringify({
      mode,
      posId: position?.id ?? '',
      name: trimmed,
      prompt: trimmedPrompt,
      group,
    })
    const requestId = getRequestId(signature)

    setSubmitting(true)
    setFormError(null)
    setNameError(undefined)
    setGroupError(undefined)
    setPromptError(undefined)
    try {
      if (mode === 'create') {
        await client.createPosition(
          { name: trimmed, prompt: trimmedPrompt, group },
          requestId,
        )
        await onAfterWrite()
        onOpenChange(false)
        toast({ message: `已创建岗位「${trimmed}」`, tone: 'done' })
      } else if (position) {
        await client.updatePosition(
          {
            position_id: position.id,
            name: trimmed,
            prompt: trimmedPrompt,
          },
          requestId,
        )
        await onAfterWrite()
        onOpenChange(false)
        toast({ message: `已更新岗位「${trimmed}」`, tone: 'done' })
      }
    } catch (error) {
      if (error instanceof MVPBridgeError && error.code === 'conflict') {
        if (error.message.includes('同名')) {
          setNameError(error.message || '岗位池已存在同名岗位')
        } else {
          setFormError(error.message)
        }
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

  const referencingTeams = useMemo(
    () =>
      position
        ? teams.filter((t) => !t.archived && t.roles.some((r) => r.position_id === position.id))
        : [],
    [position, teams],
  )
  const archiveSummary = useMemo(
    () => getArchivePositionSummary(members, referencingTeams),
    [members, referencingTeams],
  )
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
        { position_id: position.id, archived: true },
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

  return (
    <>
      <SidePanel
        open={open}
        onOpenChange={onOpenChange}
        title={mode === 'create' ? '新建岗位' : '编辑岗位'}
        subtitle="全局岗位池 · 供所有员工与团队模板复用"
        size="sm"
        dirty={isDirty}
        busy={submitting || archiving}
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
                placeholder="例如：产品负责人 / 架构师 / 财务审计"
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
              label="所属分组"
              required
              error={groupError}
              hint={
                mode === 'edit'
                  ? '分组在建岗时已固定，创建后不能更改；如需另一分组，请新建岗位'
                  : '建岗时明确分组且创建后不能更改；担任该岗位的员工与引用该岗位的团队自动继承'
              }
            >
              <SegmentedControl
                className="cw-shell__group-segment"
                aria-label="所属分组"
                aria-required={true}
                disabled={submitting || mode === 'edit'}
                value={group}
                options={[
                  { value: 'management', label: '管理组' },
                  { value: 'execution', label: '执行组' },
                ]}
                onChange={(val) => {
                  if (val === 'management' || val === 'execution') {
                    setGroup(val)
                    if (groupError) setGroupError(undefined)
                    if (formError) setFormError(null)
                  }
                }}
              />
            </FormField>

            <FormField
              label="岗位提示词"
              error={promptError}
              hint={
                [...prompt.trim()].length > 7000
                  ? `已输入 ${formatCompactCount([...prompt.trim()].length)} / 8K 字符；修改后对所有担任该岗位的员工自下次派工起生效`
                  : '修改后对所有担任该岗位的员工自下次派工起生效（位于员工专属说明之前）'
              }
            >
              <Textarea
                minRows={3}
                maxRows={10}
                value={prompt}
                disabled={submitting}
                placeholder="定义该岗位的通用角色定位、工作方法与交付规范（在员工专属说明前生效）"
                onChange={(e) => {
                  setPrompt(e.target.value)
                  if (promptError) setPromptError(undefined)
                  if (formError) setFormError(null)
                }}
                onBlur={() => {
                  const err = validatePrompt(prompt)
                  if (err) setPromptError(err)
                }}
              />
            </FormField>
          </FormSection>

          {mode === 'edit' && (
            <FormSection title={`担任该岗位的员工 · ${formatCompactCount(members.length)} 人`}>
              {members.length === 0 ? (
                <div className="cw-shell__panel-muted-line">暂无员工担任该岗位</div>
              ) : (
                <div className="cw-shell__panel-member-list">
                  {sortedMembers.map((emp) => {
                    const ch = channels.find((c) => c.id === emp.channel_id)
                    const chShort = ch ? channelShortName(ch) : '未知渠道'
                    const content = (
                      <>
                        <div className="cw-shell__panel-member-info">
                          <StatusSquare
                            employeeId={emp.id}
                            employeeName={emp.name}
                            model={emp.model || undefined}
                            provider={ch?.provider}
                            channelId={emp.channel_id}
                            status={emp.enabled ? 'idle' : 'unknown'}
                            size={16}
                          />
                          <span className="cw-shell__panel-member-name">{emp.name}</span>
                          <span className="cw-shell__tag">{groupLabel(group)}</span>
                          {!emp.enabled && <span className="cw-shell__disabled-badge">已停用</span>}
                        </div>
                        <span className="cw-shell__panel-member-meta" title={ch?.name ?? chShort}>
                          {ch && <ChannelIcon id={ch.id} provider={ch.provider} size={14} />}
                          <span>{chShort}</span>
                        </span>
                      </>
                    )
                    return onEditEmployee ? (
                      <button
                        key={emp.id}
                        type="button"
                        className="cw-shell__panel-member-row cw-shell__panel-member-row--interactive"
                        data-disabled={!emp.enabled || undefined}
                        onClick={() => onEditEmployee(emp.id)}
                      >
                        {content}
                      </button>
                    ) : (
                      <div
                        key={emp.id}
                        className="cw-shell__panel-member-row"
                        data-disabled={!emp.enabled || undefined}
                      >
                        {content}
                      </div>
                    )
                  })}
                </div>
              )}
              {referencingTeams.length > 0 && (
                <div className="cw-shell__panel-tags-row">
                  <span className="cw-shell__panel-tags-label">引用团队：</span>
                  {referencingTeams.map((t) => (
                    <span key={t.id} className="cw-shell__tag">
                      {t.name}
                    </span>
                  ))}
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

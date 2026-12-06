/** 新建 / 编辑团队右侧抽屉（§19.3-四） */
import { useEffect, useMemo, useRef, useState } from 'react'
import { formatBridgeErrorMessage, MVPBridgeError, newRequestId, type MVPOperationClient } from '@/features/bridge'
import type { Position, PositionGroup, Team } from '@/features/types'
import {
  Button,
  Dialog,
  FormField,
  FormSection,
  SearchInput,
  SegmentedControl,
  SidePanel,
  Textarea,
  TextInput,
  formatCompactCount,
  useToast,
} from '@/ui'
import { IconAlertCircle } from '@/ui/icons'

export interface TeamPanelProps {
  open: boolean
  onOpenChange: (open: boolean) => void
  mode: 'create' | 'edit'
  teams: Team[]
  team?: Team
  positions: Position[]
  client?: MVPOperationClient
  returnFocusRef?: React.RefObject<HTMLElement | null>
  onRefreshWorkspace: () => Promise<void>
  onAfterWrite: (savedTeamId?: string) => Promise<void>
}

export function TeamPanel({
  open,
  onOpenChange,
  mode,
  teams,
  team,
  positions,
  client,
  returnFocusRef,
  onRefreshWorkspace,
  onAfterWrite,
}: TeamPanelProps) {
  const { toast } = useToast()
  const nameRef = useRef<HTMLInputElement>(null)
  const cancelArchiveRef = useRef<HTMLButtonElement>(null)
  const quickPosRef = useRef<HTMLInputElement>(null)

  const [name, setName] = useState('')
  const [initialName, setInitialName] = useState('')
  const [nameError, setNameError] = useState<string | undefined>()
  const [description, setDescription] = useState('')
  const [initialDescription, setInitialDescription] = useState('')
  const [descError, setDescError] = useState<string | undefined>()
  const [selectedRoleIds, setSelectedRoleIds] = useState<string[]>([])
  const [initialRoleIds, setInitialRoleIds] = useState<string[]>([])
  const [roleSearch, setRoleSearch] = useState('')
  const [formError, setFormError] = useState<string | null>(null)
  const [submitting, setSubmitting] = useState(false)

  const [archiveOpen, setArchiveOpen] = useState(false)
  const [archiving, setArchiving] = useState(false)
  const [archiveError, setArchiveError] = useState<string | null>(null)

  const [showQuickPosition, setShowQuickPosition] = useState(false)
  const [quickPosName, setQuickPosName] = useState('')
  const [quickPosGroup, setQuickPosGroup] = useState<PositionGroup>('execution')
  const [quickPosPrompt, setQuickPosPrompt] = useState('')
  const [quickPosError, setQuickPosError] = useState<string | undefined>()
  const [creatingPos, setCreatingPos] = useState(false)

  const requestStateRef = useRef<{ signature: string; requestId: string } | null>(null)
  const archiveRequestIdRef = useRef<string | null>(null)

  useEffect(() => {
    if (!open) return
    const nextName = mode === 'edit' ? (team?.name ?? '') : ''
    const nextDesc = mode === 'edit' ? (team?.description ?? '') : ''
    const nextRoles = mode === 'edit' && team ? team.roles.map((r) => r.position_id) : []
    setName(nextName)
    setInitialName(nextName)
    setNameError(undefined)
    setDescription(nextDesc)
    setInitialDescription(nextDesc)
    setDescError(undefined)
    setSelectedRoleIds(nextRoles)
    setInitialRoleIds([...nextRoles].sort())
    setRoleSearch('')
    setFormError(null)
    setSubmitting(false)
    setArchiveOpen(false)
    setArchiving(false)
    setArchiveError(null)
    setShowQuickPosition(false)
    setQuickPosName('')
    setQuickPosGroup('execution')
    setQuickPosPrompt('')
    setQuickPosError(undefined)
    requestStateRef.current = null
    archiveRequestIdRef.current = null
  }, [open, mode, team])

  const activePositions = useMemo(() => positions.filter((p) => !p.archived), [positions])

  const filteredPositions = useMemo(() => {
    const q = roleSearch.trim().toLowerCase()
    if (!q) return activePositions
    return activePositions.filter((p) => p.name.toLowerCase().includes(q))
  }, [activePositions, roleSearch])

  const mgmtPositions = useMemo(
    () => filteredPositions.filter((p) => p.group === 'management'),
    [filteredPositions],
  )
  const execPositions = useMemo(
    () => filteredPositions.filter((p) => p.group === 'execution'),
    [filteredPositions],
  )

  const selectedMgmtCount = useMemo(
    () =>
      selectedRoleIds.filter(
        (id) => activePositions.find((p) => p.id === id)?.group === 'management',
      ).length,
    [selectedRoleIds, activePositions],
  )
  const selectedExecCount = useMemo(
    () =>
      selectedRoleIds.filter(
        (id) => activePositions.find((p) => p.id === id)?.group === 'execution',
      ).length,
    [selectedRoleIds, activePositions],
  )

  const isDirty = useMemo(() => {
    if (name !== initialName || description !== initialDescription) return true
    const sorted = [...selectedRoleIds].sort()
    if (sorted.length !== initialRoleIds.length) return true
    return sorted.some((id, idx) => id !== initialRoleIds[idx])
  }, [name, initialName, description, initialDescription, selectedRoleIds, initialRoleIds])

  const editTargetMissing = mode === 'edit' && team != null && !teams.some((t) => t.id === team.id)

  const validateName = (raw: string): string | undefined => {
    const trimmed = raw.trim()
    if (!trimmed) return '请输入团队名称'
    if (trimmed.length > 60) return '团队名称最多 60 个字符'
    const conflict = teams.some(
      (t) => !t.archived && t.name.trim() === trimmed && (mode === 'create' || t.id !== team?.id),
    )
    if (conflict) return '已存在同名团队，请更换名称'
    return undefined
  }

  const validateDesc = (raw: string): string | undefined => {
    if ([...raw.trim()].length > 500) return '团队说明最多 500 个字符'
    return undefined
  }

  const handleQuickCreatePosition = async () => {
    if (!client || creatingPos) return
    const trimmed = quickPosName.trim()
    if (!trimmed) {
      setQuickPosError('请输入岗位名称')
      quickPosRef.current?.focus()
      return
    }
    if (trimmed.length > 40) {
      setQuickPosError('岗位名称最多 40 个字符')
      return
    }
    if (activePositions.some((p) => p.name.trim() === trimmed)) {
      setQuickPosError('岗位池已存在同名岗位')
      return
    }
    setCreatingPos(true)
    setQuickPosError(undefined)
    try {
      const res = await client.createPosition(
        { name: trimmed, group: quickPosGroup, prompt: quickPosPrompt.trim() },
        newRequestId(),
      )
      await onRefreshWorkspace()
      setSelectedRoleIds((prev) => (prev.includes(res.position_id) ? prev : [...prev, res.position_id]))
      setQuickPosName('')
      setQuickPosPrompt('')
      setShowQuickPosition(false)
      toast({ message: `已创建岗位「${trimmed}」`, tone: 'done' })
    } catch (err) {
      setQuickPosError(formatBridgeErrorMessage(err))
    } finally {
      setCreatingPos(false)
    }
  }

  const primaryDisabled = submitting || editTargetMissing || (mode === 'edit' && !isDirty)

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault()
    if (primaryDisabled) return

    const nErr = validateName(name)
    const dErr = validateDesc(description)
    if (nErr || dErr) {
      setNameError(nErr)
      setDescError(dErr)
      if (nErr) nameRef.current?.focus()
      return
    }
    if (!client) {
      setFormError('当前未连接桌面宿主，无法保存。')
      return
    }

    const trimmedName = name.trim()
    const trimmedDesc = description.trim()
    const roles = selectedRoleIds.map((position_id) => ({ position_id }))
    const signature = JSON.stringify({ mode, id: team?.id ?? '', name: trimmedName, description: trimmedDesc, roles })
    const requestId =
      requestStateRef.current?.signature === signature
        ? requestStateRef.current.requestId
        : (requestStateRef.current = { signature, requestId: newRequestId() }).requestId

    setSubmitting(true)
    setFormError(null)
    try {
      if (mode === 'create') {
        const res = await client.createTeam(
          { name: trimmedName, description: trimmedDesc, roles },
          requestId,
        )
        await onAfterWrite(res.team_id)
        onOpenChange(false)
        toast({ message: `已创建团队「${trimmedName}」`, tone: 'done' })
      } else if (team) {
        await client.updateTeam(
          { team_id: team.id, name: trimmedName, description: trimmedDesc, roles },
          requestId,
        )
        await onAfterWrite(team.id)
        onOpenChange(false)
        toast({ message: `已保存团队「${trimmedName}」`, tone: 'done' })
      }
    } catch (err) {
      if (err instanceof MVPBridgeError && err.code === 'conflict') {
        setNameError(err.message || '已存在同名团队，请更换名称')
        return
      }
      setFormError(formatBridgeErrorMessage(err))
    } finally {
      setSubmitting(false)
    }
  }

  const handleConfirmArchive = async () => {
    if (!client || !team || archiving) return
    if (!archiveRequestIdRef.current) {
      archiveRequestIdRef.current = newRequestId()
    }
    setArchiving(true)
    setArchiveError(null)
    try {
      await client.archiveTeam({ team_id: team.id, archived: true }, archiveRequestIdRef.current)
      setArchiveOpen(false)
      onOpenChange(false)
      await onAfterWrite()
      toast({ message: `已归档团队「${team.name}」`, tone: 'done' })
    } catch (err) {
      setArchiveError(formatBridgeErrorMessage(err))
    } finally {
      setArchiving(false)
    }
  }

  const toggleRole = (posId: string, checked: boolean) => {
    setSelectedRoleIds((prev) =>
      checked ? (prev.includes(posId) ? prev : [...prev, posId]) : prev.filter((id) => id !== posId),
    )
  }

  return (
    <>
      <SidePanel
        open={open}
        onOpenChange={onOpenChange}
        title={mode === 'create' ? '新建团队' : '编辑团队'}
        subtitle="全局团队模板 · 可在项目任务中整体调用"
        size="md"
        dirty={isDirty}
        busy={submitting || archiving}
        initialFocusRef={nameRef}
        returnFocusRef={returnFocusRef}
        footerStart={
          mode === 'edit' && team ? (
            <Button
              variant="danger"
              disabled={submitting || editTargetMissing}
              onClick={() => {
                setArchiveError(null)
                archiveRequestIdRef.current = null
                setArchiveOpen(true)
              }}
            >
              归档团队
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
              form="team-panel-form"
              variant="primary"
              loading={submitting}
              disabled={primaryDisabled}
              aria-label={mode === 'edit' && !isDirty ? '尚未修改内容' : undefined}
            >
              {mode === 'create' ? '创建团队' : '保存'}
            </Button>
          </>
        }
      >
        <form id="team-panel-form" onSubmit={(e) => void handleSubmit(e)} noValidate>
          {editTargetMissing && (
            <div className="cw-shell__panel-inline-error" role="alert">
              <IconAlertCircle size={14} />
              <span>该团队已不存在或已被归档，无法继续保存</span>
            </div>
          )}

          <FormSection title="基本信息">
            <FormField label="团队名称" required error={nameError}>
              <TextInput
                ref={nameRef}
                aria-label="团队名称"
                value={name}
                placeholder="例如：敏捷软件开发团队 / 财务合规团队"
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

            <FormField label="团队说明" error={descError}>
              <Textarea
                aria-label="团队说明"
                minRows={2}
                maxRows={5}
                value={description}
                placeholder="简要说明该团队的适用场景或协作范围（可选）"
                disabled={submitting}
                onChange={(e) => {
                  setDescription(e.target.value)
                  if (descError) setDescError(undefined)
                }}
                onBlur={() => {
                  const err = validateDesc(description)
                  if (err) setDescError(err)
                }}
              />
            </FormField>
          </FormSection>

          <FormSection
            title="岗位槽位（模板结构）"
            action={
              <Button
                variant="ghost"
                size="sm"
                disabled={submitting}
                onClick={() => {
                  setShowQuickPosition((prev) => !prev)
                  setTimeout(() => quickPosRef.current?.focus(), 0)
                }}
              >
                + 新建岗位
              </Button>
            }
          >
            {showQuickPosition && (
              <div className="cw-shell__quick-position">
                <FormField label="岗位名称" required error={quickPosError}>
                  <TextInput
                    ref={quickPosRef}
                    value={quickPosName}
                    placeholder="输入新岗位名称"
                    aria-label="新岗位名称"
                    disabled={creatingPos}
                    onChange={(e) => {
                      setQuickPosName(e.target.value)
                      if (quickPosError) setQuickPosError(undefined)
                    }}
                  />
                </FormField>
                <FormField label="所属分组" required>
                  <SegmentedControl
                    aria-label="新岗位所属分组"
                    disabled={creatingPos}
                    value={quickPosGroup}
                    options={[
                      { value: 'management', label: '管理组' },
                      { value: 'execution', label: '执行组' },
                    ]}
                    onChange={(val) => {
                      if (val === 'management' || val === 'execution') setQuickPosGroup(val)
                    }}
                  />
                </FormField>
                <FormField label="岗位提示词">
                  <Textarea
                    aria-label="新岗位提示词"
                    minRows={2}
                    maxRows={4}
                    value={quickPosPrompt}
                    placeholder="定义该岗位的通用职责与交付规范（可选）"
                    disabled={creatingPos}
                    onChange={(e) => setQuickPosPrompt(e.target.value)}
                  />
                </FormField>
                <div className="cw-shell__quick-position-actions">
                  <Button variant="ghost" size="sm" onClick={() => setShowQuickPosition(false)}>
                    取消
                  </Button>
                  <Button
                    variant="secondary"
                    size="sm"
                    loading={creatingPos}
                    onClick={() => void handleQuickCreatePosition()}
                  >
                    创建并选中
                  </Button>
                </div>
              </div>
            )}

            <div className="cw-shell__panel-role-summary">
              <SearchInput value={roleSearch} onChange={setRoleSearch} placeholder="筛选岗位槽位" />
              <span className="cw-shell__panel-muted-line cw-shell__tabular">
                已选 {formatCompactCount(selectedRoleIds.length)} 个岗位 · 管理组{' '}
                {formatCompactCount(selectedMgmtCount)} · 执行组 {formatCompactCount(selectedExecCount)}
              </span>
            </div>

            <div className="cw-shell__panel-role-groups">
              <div className="cw-shell__panel-role-group">
                <div className="cw-shell__panel-role-group-title">管理组</div>
                {mgmtPositions.length === 0 ? (
                  <div className="cw-shell__panel-muted-line">无匹配管理组岗位</div>
                ) : (
                  mgmtPositions.map((p) => (
                    <label key={p.id} className="cw-shell__panel-check-row">
                      <input
                        type="checkbox"
                        checked={selectedRoleIds.includes(p.id)}
                        disabled={submitting}
                        onChange={(e) => toggleRole(p.id, e.target.checked)}
                      />
                      <span>{p.name}</span>
                    </label>
                  ))
                )}
              </div>
              <div className="cw-shell__panel-role-group">
                <div className="cw-shell__panel-role-group-title">执行组</div>
                {execPositions.length === 0 ? (
                  <div className="cw-shell__panel-muted-line">无匹配执行组岗位</div>
                ) : (
                  execPositions.map((p) => (
                    <label key={p.id} className="cw-shell__panel-check-row">
                      <input
                        type="checkbox"
                        checked={selectedRoleIds.includes(p.id)}
                        disabled={submitting}
                        onChange={(e) => toggleRole(p.id, e.target.checked)}
                      />
                      <span>{p.name}</span>
                    </label>
                  ))
                )}
              </div>
            </div>

            <div className="cw-shell__panel-muted-line">
              选定岗位槽位后，未填满的岗位会在团队详情里以空缺提示
            </div>
          </FormSection>

          {formError && (
            <div className="cw-shell__panel-form-error" role="alert">
              <IconAlertCircle size={14} />
              <span>{formError}</span>
            </div>
          )}
        </form>
      </SidePanel>

      {team && (
        <Dialog
          open={archiveOpen}
          onOpenChange={setArchiveOpen}
          stacked
          dismissDisabled={archiving}
          initialFocusRef={cancelArchiveRef}
          title={`归档团队「${team.name}」`}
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
                onClick={() => void handleConfirmArchive()}
              >
                归档团队
              </Button>
            </>
          }
        >
          <div className="cw-shell__confirm-body">
            <p className="ui-dialog__body-text">
              归档后该团队将从团队模板列表隐藏，已创建的员工账号与历史任务记录仍保留。
            </p>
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

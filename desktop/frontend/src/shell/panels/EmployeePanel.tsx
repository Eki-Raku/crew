/** 新建 / 编辑员工右侧抽屉（§18.5.2 / §18.6） */
import { useEffect, useMemo, useRef, useState } from 'react'
import { formatBridgeErrorMessage, MVPBridgeError, newRequestId, type MVPOperationClient } from '@/features/bridge'
import type { Channel, ChannelInspectResult, Employee, Position } from '@/features/types'
import {
  Button,
  ChannelIcon,
  channelShortName,
  Combobox,
  FormField,
  FormSection,
  formatCompactCount,
  Select,
  SidePanel,
  Switch,
  Textarea,
  TextInput,
  useToast,
  type ComboboxOption,
} from '@/ui'
import { IconAlertCircle } from '@/ui/icons'

const EFFORT_OPTIONS = [
  { value: '', label: '沿用渠道默认' },
  { value: 'low', label: '低 · 轻量快速' },
  { value: 'medium', label: '中 · 常规均衡' },
  { value: 'high', label: '高 · 深入推理' },
  { value: 'xhigh', label: '极高 · 深度推理' },
]

export interface EmployeePanelProps {
  open: boolean
  onOpenChange: (open: boolean) => void
  mode: 'create' | 'edit'
  projectId: string
  projectName: string
  positions: Position[]
  channels: Channel[]
  employee?: Employee
  defaultPositionId?: string
  loadingProjectConfig?: boolean
  client?: MVPOperationClient
  returnFocusRef?: React.RefObject<HTMLElement | null>
  onRefreshProject: () => Promise<void>
  onAfterWrite: (savedEmployeeId?: string) => Promise<void>
}

interface EmployeeFormSnapshot {
  positionId: string
  name: string
  channelId: string
  model: string
  effort: string
  instructions: string
  enabled: boolean
}

export function EmployeePanel({
  open,
  onOpenChange,
  mode,
  projectId,
  projectName,
  positions,
  channels,
  employee,
  defaultPositionId,
  loadingProjectConfig = false,
  client,
  returnFocusRef,
  onRefreshProject,
  onAfterWrite,
}: EmployeePanelProps) {
  const { toast } = useToast()
  const nameRef = useRef<HTMLInputElement>(null)
  const positionRef = useRef<HTMLButtonElement>(null)
  const quickPosRef = useRef<HTMLInputElement>(null)

  const [positionId, setPositionId] = useState('')
  const [name, setName] = useState('')
  const [channelId, setChannelId] = useState('')
  const [model, setModel] = useState('')
  const [effort, setEffort] = useState('')
  const [instructions, setInstructions] = useState('')
  const [enabled, setEnabled] = useState(true)
  const [initialSnapshot, setInitialSnapshot] = useState<EmployeeFormSnapshot | null>(null)

  const [errors, setErrors] = useState<{
    positionId?: string
    name?: string
    channelId?: string
    model?: string
    instructions?: string
  }>({})
  const [formError, setFormError] = useState<string | null>(null)
  const [channelSwitchHint, setChannelSwitchHint] = useState<string | null>(null)
  const [submitting, setSubmitting] = useState(false)
  const [enablingChannel, setEnablingChannel] = useState(false)

  // 行内快捷新建岗位
  const [showQuickPosition, setShowQuickPosition] = useState(false)
  const [quickPositionName, setQuickPositionName] = useState('')
  const [quickPositionError, setQuickPositionError] = useState<string | undefined>()
  const [creatingPosition, setCreatingPosition] = useState(false)

  // 模型候选与 inspect
  const [inspectLoading, setInspectLoading] = useState(false)
  const [inspectResult, setInspectResult] = useState<ChannelInspectResult | null>(null)

  const sessionInitializedRef = useRef(false)
  const requestStateRef = useRef<{ signature: string; requestId: string } | null>(null)

  // 仅在打开或等待项目配置完成后初始化一次（轮询隔离）
  useEffect(() => {
    if (!open) {
      sessionInitializedRef.current = false
      return
    }
    if (loadingProjectConfig) return
    if (sessionInitializedRef.current) return

    sessionInitializedRef.current = true
    const initPos =
      mode === 'edit'
        ? (employee?.position_id ?? '')
        : (defaultPositionId && positions.some((p) => p.id === defaultPositionId)
            ? defaultPositionId
            : (positions[0]?.id ?? ''))
    const initCh =
      mode === 'edit'
        ? (employee?.channel_id ?? '')
        : (channels.find((c) => c.enabled)?.id ?? channels[0]?.id ?? '')
    const snap: EmployeeFormSnapshot = {
      positionId: initPos,
      name: mode === 'edit' ? (employee?.name ?? '') : '',
      channelId: initCh,
      model: mode === 'edit' ? (employee?.model ?? '') : '',
      effort: mode === 'edit' ? (employee?.effort ?? '') : '',
      instructions: mode === 'edit' ? (employee?.instructions ?? '') : '',
      enabled: mode === 'edit' ? (employee?.enabled ?? true) : true,
    }
    setPositionId(snap.positionId)
    setName(snap.name)
    setChannelId(snap.channelId)
    setModel(snap.model)
    setEffort(snap.effort)
    setInstructions(snap.instructions)
    setEnabled(snap.enabled)
    setInitialSnapshot(snap)
    setErrors({})
    setFormError(null)
    setChannelSwitchHint(null)
    setSubmitting(false)
    setShowQuickPosition(positions.length === 0)
    setQuickPositionName('')
    setQuickPositionError(undefined)
    requestStateRef.current = null
  }, [open, loadingProjectConfig, mode, employee, defaultPositionId, positions, channels])

  // 当选择渠道变化时，调用 channel.inspect（不传 refresh: true）
  useEffect(() => {
    if (!open || loadingProjectConfig || !client || !projectId || !channelId) {
      setInspectResult(null)
      setInspectLoading(false)
      return
    }
    let active = true
    setInspectLoading(true)
    client
      .inspectChannel(projectId, channelId, model.trim(), false)
      .then((res) => {
        if (active) setInspectResult(res)
      })
      .catch(() => {
        if (active) setInspectResult(null)
      })
      .finally(() => {
        if (active) setInspectLoading(false)
      })
    return () => {
      active = false
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, loadingProjectConfig, client, projectId, channelId])

  const selectedChannel = channels.find((c) => c.id === channelId)

  const buildModelOptionsForChannel = (ch?: Channel, inspected?: ChannelInspectResult | null): ComboboxOption[] => {
    const map = new Map<string, ComboboxOption>()
    if (ch?.model_catalog) {
      for (const item of ch.model_catalog) {
        if (!item.slug) continue
        map.set(item.slug, {
          value: item.slug,
          label: item.slug,
          description: item.description,
        })
      }
    }
    if (ch?.models) {
      for (const slug of ch.models) {
        if (!slug || map.has(slug)) continue
        map.set(slug, { value: slug, label: slug })
      }
    }
    if (inspected?.model?.slug && inspected.model.status === 'known') {
      const existing = map.get(inspected.model.slug)
      map.set(inspected.model.slug, {
        value: inspected.model.slug,
        label: inspected.model.slug,
        description: inspected.model.description ?? existing?.description,
      })
    }
    return Array.from(map.values())
  }

  const modelOptions = useMemo(
    () => buildModelOptionsForChannel(selectedChannel, inspectResult),
    [selectedChannel, inspectResult],
  )

  const effortOptions = useMemo(() => {
    if (!effort || EFFORT_OPTIONS.some((opt) => opt.value === effort)) {
      return EFFORT_OPTIONS
    }
    return [...EFFORT_OPTIONS, { value: effort, label: `${effort}（历史配置）` }]
  }, [effort])

  const isDirty = useMemo(() => {
    if (!initialSnapshot) return false
    return (
      positionId !== initialSnapshot.positionId ||
      name !== initialSnapshot.name ||
      channelId !== initialSnapshot.channelId ||
      model !== initialSnapshot.model ||
      effort !== initialSnapshot.effort ||
      instructions !== initialSnapshot.instructions ||
      enabled !== initialSnapshot.enabled
    )
  }, [initialSnapshot, positionId, name, channelId, model, effort, instructions, enabled])

  const validatePosition = (val: string): string | undefined => {
    if (!val || !positions.some((p) => p.id === val)) {
      return '请选择所属岗位'
    }
    return undefined
  }

  const validateName = (raw: string): string | undefined => {
    const trimmed = raw.trim()
    if (!trimmed) return '请输入员工名字'
    if (trimmed.length > 60) return '员工名字最多 60 个字符'
    return undefined
  }

  const validateChannel = (val: string): string | undefined => {
    if (!val) return '请选择订阅渠道'
    return undefined
  }

  const validateModel = (raw: string): string | undefined => {
    if (raw.trim().length > 120) return '模型标识最多 120 个字符'
    return undefined
  }

  const validateInstructions = (raw: string): string | undefined => {
    if (raw.length > 8000) return '工作说明最多 8000 个字符'
    return undefined
  }

  const handleChannelChange = (nextChannelId: string) => {
    const prevChannel = channels.find((c) => c.id === channelId)
    const prevCandidates = buildModelOptionsForChannel(prevChannel, inspectResult).map((o) => o.value)
    setChannelId(nextChannelId)
    setErrors((prev) => ({ ...prev, channelId: undefined }))
    setChannelSwitchHint(null)

    const trimmedModel = model.trim()
    if (!trimmedModel || prevCandidates.includes(trimmedModel)) {
      setModel('')
    } else {
      setChannelSwitchHint('已切换渠道，请确认模型标识与新渠道匹配')
    }
  }

  const handleQuickCreatePosition = async () => {
    if (!client || creatingPosition) return
    const trimmed = quickPositionName.trim()
    if (!trimmed) {
      setQuickPositionError('请输入岗位名称')
      quickPosRef.current?.focus()
      return
    }
    if (trimmed.length > 40) {
      setQuickPositionError('岗位名称最多 40 个字符')
      return
    }
    if (positions.some((p) => p.name.trim() === trimmed)) {
      setQuickPositionError('当前项目已存在同名岗位')
      return
    }

    setCreatingPosition(true)
    setQuickPositionError(undefined)
    try {
      const res = await client.createPosition(projectId, trimmed, newRequestId())
      await onRefreshProject()
      setPositionId(res.position_id)
      setErrors((prev) => ({ ...prev, positionId: undefined }))
      setQuickPositionName('')
      setShowQuickPosition(false)
      toast({ message: `已创建岗位「${trimmed}」`, tone: 'done' })
    } catch (err) {
      setQuickPositionError(formatBridgeErrorMessage(err))
    } finally {
      setCreatingPosition(false)
    }
  }

  const handleEnableChannel = async () => {
    if (!client || !selectedChannel || enablingChannel) return
    setEnablingChannel(true)
    setFormError(null)
    try {
      await client.enableChannel(projectId, selectedChannel.id, true, newRequestId())
      await onRefreshProject()
      toast({ message: `已启用渠道 ${channelShortName(selectedChannel)}`, tone: 'done' })
    } catch (err) {
      setFormError(formatBridgeErrorMessage(err))
    } finally {
      setEnablingChannel(false)
    }
  }

  const primaryDisabled =
    submitting ||
    loadingProjectConfig ||
    (mode === 'edit' && !isDirty)

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault()
    if (primaryDisabled) return

    const posErr = validatePosition(positionId)
    const nameErr = validateName(name)
    const chErr = validateChannel(channelId)
    const modelErr = validateModel(model)
    const instErr = validateInstructions(instructions)

    if (posErr || nameErr || chErr || modelErr || instErr) {
      setErrors({
        positionId: posErr,
        name: nameErr,
        channelId: chErr,
        model: modelErr,
        instructions: instErr,
      })
      if (posErr) positionRef.current?.focus()
      else if (nameErr) nameRef.current?.focus()
      return
    }

    if (!client) {
      setFormError('当前未连接桌面宿主，无法保存。')
      return
    }

    const trimmedName = name.trim()
    const trimmedModel = model.trim()
    const payload = {
      project_id: projectId,
      ...(mode === 'edit' && employee ? { employee_id: employee.id } : {}),
      position_id: positionId,
      name: trimmedName,
      channel_id: channelId,
      model: trimmedModel,
      effort,
      instructions,
      enabled,
    }
    const signature = JSON.stringify(payload)
    const requestId =
      requestStateRef.current?.signature === signature
        ? requestStateRef.current.requestId
        : (requestStateRef.current = { signature, requestId: newRequestId() }).requestId

    setSubmitting(true)
    setFormError(null)
    setErrors({})

    try {
      const res = await client.saveEmployee(payload, requestId)
      await onAfterWrite(res.employee_id)
      onOpenChange(false)
      toast({
        message: mode === 'create' ? `已添加员工「${trimmedName}」` : `已保存员工「${trimmedName}」`,
        tone: 'done',
      })
    } catch (err) {
      if (err instanceof MVPBridgeError && err.code === 'not_found') {
        setFormError('对象已不存在或已被归档，请刷新后重试')
        void onRefreshProject()
        return
      }
      setFormError(formatBridgeErrorMessage(err))
    } finally {
      setSubmitting(false)
    }
  }

  const channelOptions = channels.map((c) => ({
    value: c.id,
    label: channelShortName(c),
    icon: <ChannelIcon id={c.id} provider={c.provider} size={14} />,
    meta: c.enabled ? undefined : '已停用',
    title: c.name,
  }))

  const positionOptions = positions.map((p) => ({
    value: p.id,
    label: p.name,
  }))

  const knownModelInfo =
    inspectResult?.model?.status === 'known' && inspectResult.model.description
      ? inspectResult.model
      : null

  return (
    <SidePanel
      open={open}
      onOpenChange={onOpenChange}
      title={mode === 'create' ? '新建员工' : '编辑员工'}
      subtitle={`所属项目：${projectName}`}
      size="md"
      dirty={isDirty}
      busy={submitting}
      initialFocusRef={positions.length > 0 ? nameRef : positionRef}
      returnFocusRef={returnFocusRef}
      footer={
        <>
          <Button variant="secondary" disabled={submitting} onClick={() => onOpenChange(false)}>
            取消
          </Button>
          <Button
            type="submit"
            form="employee-panel-form"
            variant="primary"
            loading={submitting}
            disabled={primaryDisabled}
            aria-label={mode === 'edit' && !isDirty ? '尚未修改内容' : undefined}
          >
            {mode === 'create' ? '创建员工' : '保存'}
          </Button>
        </>
      }
    >
      {loadingProjectConfig ? (
        <div className="cw-shell__panel-muted-line">正在读取项目配置…</div>
      ) : (
        <form id="employee-panel-form" onSubmit={(e) => void handleSubmit(e)} noValidate>
          <FormSection title="身份与归属">
            <FormField
              label="岗位"
              required
              error={errors.positionId}
              labelAction={
                <Button
                  variant="ghost"
                  size="sm"
                  disabled={submitting}
                  onClick={() => setShowQuickPosition((prev) => !prev)}
                >
                  新建岗位
                </Button>
              }
            >
              <Select
                ref={positionRef}
                aria-label="岗位"
                value={positionId}
                options={positionOptions}
                placeholder="请选择所属岗位"
                emptyLabel="该项目还没有岗位，请先新建一个岗位"
                disabled={submitting}
                onChange={(val) => {
                  setPositionId(val)
                  if (errors.positionId) setErrors((prev) => ({ ...prev, positionId: undefined }))
                }}
              />
            </FormField>

            {showQuickPosition && (
              <div className="cw-shell__quick-position">
                {positions.length === 0 && (
                  <div className="cw-shell__panel-muted-line">
                    该项目还没有岗位，请先新建一个岗位
                  </div>
                )}
                <div className="cw-shell__quick-position-row">
                  <TextInput
                    ref={quickPosRef}
                    value={quickPositionName}
                    placeholder="输入新岗位名称"
                    aria-label="新岗位名称"
                    disabled={creatingPosition}
                    error={quickPositionError}
                    onChange={(e) => {
                      setQuickPositionName(e.target.value)
                      if (quickPositionError) setQuickPositionError(undefined)
                    }}
                  />
                  <Button
                    variant="secondary"
                    size="md"
                    loading={creatingPosition}
                    onClick={() => void handleQuickCreatePosition()}
                  >
                    创建
                  </Button>
                </div>
              </div>
            )}

            <FormField label="员工名字" required error={errors.name}>
              <TextInput
                ref={nameRef}
                value={name}
                placeholder="例如：前端工程师"
                disabled={submitting}
                onChange={(e) => {
                  setName(e.target.value)
                  if (errors.name) setErrors((prev) => ({ ...prev, name: undefined }))
                }}
                onBlur={() => {
                  const err = validateName(name)
                  if (err) setErrors((prev) => ({ ...prev, name: err }))
                }}
              />
            </FormField>
          </FormSection>

          <FormSection title="渠道与模型">
            <FormField label="订阅渠道" required error={errors.channelId}>
              <Select
                aria-label="订阅渠道"
                value={channelId}
                options={channelOptions}
                placeholder="请选择订阅渠道"
                disabled={submitting}
                onChange={handleChannelChange}
              />
            </FormField>

            {selectedChannel && !selectedChannel.enabled && (
              <div className="cw-shell__channel-disabled-hint">
                <IconAlertCircle size={14} className="cw-shell__channel-disabled-icon" />
                <span className="cw-shell__channel-disabled-text">
                  {channelShortName(selectedChannel)} 当前已停用，仍可保存员工配置；派发任务前需先启用
                </span>
                <Button
                  variant="ghost"
                  size="sm"
                  loading={enablingChannel}
                  onClick={() => void handleEnableChannel()}
                >
                  启用渠道
                </Button>
              </div>
            )}

            <FormField
              label="模型型号"
              error={errors.model}
              hint={
                channelSwitchHint ? (
                  channelSwitchHint
                ) : knownModelInfo ? (
                  <span>
                    {knownModelInfo.description}
                    {knownModelInfo.source ? ` · ${knownModelInfo.source}` : ''}
                  </span>
                ) : modelOptions.length > 0 ? (
                  '留空将沿用所选渠道默认模型'
                ) : undefined
              }
            >
              <Combobox
                aria-label="模型型号"
                value={model}
                options={modelOptions}
                loading={inspectLoading}
                loadingText="正在读取模型候选…"
                emptyHint="未能读取模型候选，可直接输入模型标识；留空将使用渠道默认"
                placeholder="留空沿用渠道默认"
                disabled={submitting}
                onChange={(val) => {
                  setModel(val)
                  setChannelSwitchHint(null)
                  if (errors.model) setErrors((prev) => ({ ...prev, model: undefined }))
                }}
                onBlur={() => {
                  const err = validateModel(model)
                  if (err) setErrors((prev) => ({ ...prev, model: err }))
                }}
              />
            </FormField>

            <FormField label="思考强度">
              <Select
                aria-label="思考强度"
                value={effort}
                options={effortOptions}
                disabled={submitting}
                onChange={setEffort}
              />
            </FormField>
          </FormSection>

          <FormSection title="工作说明与状态">
            <FormField
              label="专属工作说明"
              error={errors.instructions}
              hint={
                instructions.length >= 7000
                  ? `${formatCompactCount(instructions.length)} / ${formatCompactCount(8000)}`
                  : undefined
              }
            >
              <Textarea
                aria-label="专属工作说明"
                value={instructions}
                placeholder="说明该员工的职责边界与交付要求（可选）"
                disabled={submitting}
                onChange={(e) => {
                  setInstructions(e.target.value)
                  if (errors.instructions) setErrors((prev) => ({ ...prev, instructions: undefined }))
                }}
              />
            </FormField>

            <div className="cw-shell__panel-switch-block">
              <Switch
                checked={enabled}
                onChange={setEnabled}
                label="启用该员工"
                disabled={submitting}
              />
              <div className="cw-shell__panel-muted-line">
                停用后保留配置，不可向该员工派发新任务
              </div>
            </div>
          </FormSection>

          {formError && (
            <div className="cw-shell__panel-form-error" role="alert">
              <IconAlertCircle size={14} />
              <span>{formError}</span>
            </div>
          )}
        </form>
      )}
    </SidePanel>
  )
}

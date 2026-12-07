/** 新建 / 编辑员工右侧抽屉（§18.5.2 / §18.6 / §19.3） */
import { useEffect, useMemo, useRef, useState } from 'react'
import { formatBridgeErrorMessage, MVPBridgeError, newRequestId, type MVPOperationClient } from '@/features/bridge'
import type { Channel, ChannelModelCandidate, ChannelModelsResult, Employee, Position, PositionGroup, Team } from '@/features/types'
import { groupLabel, sortPositionsByGroup } from '../labels'
import {
  Button,
  ChannelIcon,
  channelShortName,
  Combobox,
  FormField,
  FormSection,
  formatCompactCount,
  SegmentedControl,
  Select,
  SidePanel,
  Switch,
  Textarea,
  TextInput,
  useToast,
  type ComboboxOption,
} from '@/ui'
import { IconAlertCircle } from '@/ui/icons'

const EFFORT_LABELS: Record<string, string> = {
  low: '低 · 轻量快速',
  medium: '中 · 常规均衡',
  high: '高 · 深入推理',
  xhigh: '极高 · 深度推理',
  max: '最高 · 极限推理',
  ultra: '极速 · 超强推理',
}

const EFFORT_OPTIONS = [
  { value: '', label: '沿用渠道默认' },
  { value: 'low', label: EFFORT_LABELS.low },
  { value: 'medium', label: EFFORT_LABELS.medium },
  { value: 'high', label: EFFORT_LABELS.high },
  { value: 'xhigh', label: EFFORT_LABELS.xhigh },
]

const REFRESH_COOLDOWN_MS = 30_000

function formatEffortOptionLabel(value: string): string {
  return EFFORT_LABELS[value] ?? value
}

function formatUnavailableModelHint(result: ChannelModelsResult, channel?: Channel): string {
  const channelLabel = channel ? channelShortName(channel) : result.channel_id
  switch (result.reason) {
    case 'no_cache':
      return `尚未读取到 ${channelLabel} 的模型缓存（运行一次 ${channelLabel} 后会生成），可直接输入模型标识`
    case 'invalid_cache':
      return `${channelLabel} 模型缓存格式异常，可直接输入模型标识`
    case 'cli_missing':
      return `找不到 ${channelLabel} CLI，请确认已安装，或直接输入模型标识`
    case 'timeout':
    case 'command_failed':
    case 'parse_failed':
      return '读取失败，可直接输入模型标识'
    case 'unsupported':
      return '该渠道暂无候选列表，可直接输入模型标识'
    default:
      return '未能读取模型候选，可直接输入模型标识'
  }
}

function hasEmbeddedEffortSlug(channelId: string, channel: Channel | undefined, slug: string): boolean {
  const trimmed = slug.trim()
  if (!trimmed) return false
  const isAntigravity = channelId === 'antigravity' || channel?.provider === 'antigravity'
  return isAntigravity && /-(?:low|medium|high|xhigh|max|ultra|minimal)$/i.test(trimmed)
}

export interface EmployeePanelProps {
  open: boolean
  onOpenChange: (open: boolean) => void
  mode: 'create' | 'edit'
  positions: Position[]
  teams?: Team[]
  channels: Channel[]
  employee?: Employee
  initialPositionId?: string
  initialTeamIds?: string[]
  loadingWorkspace?: boolean
  client?: MVPOperationClient
  returnFocusRef?: React.RefObject<HTMLElement | null>
  onEditPosition?: (positionId: string) => void
  onGoChannels?: () => void
  onRefreshWorkspace: () => Promise<void>
  onAfterWrite: (savedEmployeeId?: string) => Promise<void>
}

interface EmployeeFormSnapshot {
  positionId: string
  name: string
  channelId: string
  model: string
  effort: string
  instructions: string
  teamIds: string[]
  enabled: boolean
}

const NO_TEAM_IDS: string[] = []
const NO_TEAMS: Team[] = []
const EMPTY_RECORD = {}

export function EmployeePanel({
  open,
  onOpenChange,
  mode,
  positions,
  teams = NO_TEAMS,
  channels,
  employee,
  initialPositionId = '',
  initialTeamIds = NO_TEAM_IDS,
  loadingWorkspace = false,
  client,
  returnFocusRef,
  onEditPosition,
  onGoChannels,
  onRefreshWorkspace,
  onAfterWrite,
}: EmployeePanelProps) {
  const { toast } = useToast()
  const nameRef = useRef<HTMLInputElement>(null)
  const positionInputRef = useRef<HTMLInputElement>(null)
  const quickPosRef = useRef<HTMLInputElement>(null)

  const [name, setName] = useState('')
  const [positionId, setPositionId] = useState('')
  const [positionQuery, setPositionQuery] = useState('')
  const [promptExpanded, setPromptExpanded] = useState(false)
  const [channelId, setChannelId] = useState('')
  const [model, setModel] = useState('')
  const [effort, setEffort] = useState('')
  const [instructions, setInstructions] = useState('')
  const [selectedTeamIds, setSelectedTeamIds] = useState<string[]>([])
  const [enabled, setEnabled] = useState(true)
  const [initialSnapshot, setInitialSnapshot] = useState<EmployeeFormSnapshot | null>(null)

  const [errors, setErrors] = useState<{
    name?: string
    positionId?: string
    channelId?: string
    model?: string
    instructions?: string
  }>({})
  const [formError, setFormError] = useState<string | null>(null)
  const [channelSwitchHint, setChannelSwitchHint] = useState<string | null>(null)
  const [effortSwitchHint, setEffortSwitchHint] = useState<string | null>(null)
  const [submitting, setSubmitting] = useState(false)
  const [enablingChannel, setEnablingChannel] = useState(false)

  // 行内就地新建岗位
  const [showQuickPosition, setShowQuickPosition] = useState(false)
  const [quickPositionName, setQuickPositionName] = useState('')
  const [quickPositionGroup, setQuickPositionGroup] = useState<PositionGroup>('execution')
  const [quickPositionPrompt, setQuickPositionPrompt] = useState('')
  const [quickPositionError, setQuickPositionError] = useState<string | undefined>()
  const [creatingPosition, setCreatingPosition] = useState(false)

  // 模型候选缓存与手动刷新冷却（按渠道缓存在面板会话内）
  const [modelsByChannel, setModelsByChannel] = useState<Record<string, ChannelModelsResult>>({})
  const [modelsLoading, setModelsLoading] = useState(false)
  const [refreshCooldownByChannel, setRefreshCooldownByChannel] = useState<Record<string, number>>({})
  const [cooldownHint, setCooldownHint] = useState<string | null>(null)

  const sessionInitializedRef = useRef(false)
  const nameManuallyEditedRef = useRef(false)
  const requestStateRef = useRef<{ signature: string; requestId: string } | null>(null)

  // 仅在打开或等待项目配置完成后初始化一次（轮询隔离）
  useEffect(() => {
    if (!open) {
      sessionInitializedRef.current = false
      nameManuallyEditedRef.current = false
      setModelsByChannel((prev) => (Object.keys(prev).length === 0 ? prev : EMPTY_RECORD))
      setModelsLoading(false)
      setRefreshCooldownByChannel((prev) => (Object.keys(prev).length === 0 ? prev : EMPTY_RECORD))
      setCooldownHint(null)
      setEffortSwitchHint(null)
      return
    }
    if (loadingWorkspace) return
    if (sessionInitializedRef.current) return

    sessionInitializedRef.current = true
    const initPosId = mode === 'edit' ? (employee?.position_id ?? '') : initialPositionId
    const initPosObj = positions.find((p) => p.id === initPosId)
    const initCh =
      mode === 'edit'
        ? (employee?.channel_id ?? '')
        : (channels.find((c) => c.enabled)?.id ?? channels[0]?.id ?? '')
    const initTeams =
      mode === 'edit' && employee
        ? teams.filter((t) => !t.archived && t.members.some((m) => m.employee_id === employee.id)).map((t) => t.id)
        : initialTeamIds.filter((tid) => teams.some((t) => t.id === tid && !t.archived))

    // 新建员工时，若已带初始岗位，默认名字自动取岗位名（用户可随时自定义修改）
    const defaultCreateName = initPosObj?.name ?? ''
    nameManuallyEditedRef.current = mode === 'edit'

    const snap: EmployeeFormSnapshot = {
      positionId: initPosId,
      name: mode === 'edit' ? (employee?.name ?? '') : defaultCreateName,
      channelId: initCh,
      model: mode === 'edit' ? (employee?.model ?? '') : '',
      effort: mode === 'edit' ? (employee?.effort ?? '') : '',
      instructions: mode === 'edit' ? (employee?.instructions ?? '') : '',
      teamIds: [...initTeams].sort(),
      enabled: mode === 'edit' ? (employee?.enabled ?? true) : true,
    }

    setName(snap.name)
    setPositionId(snap.positionId)
    setPositionQuery(initPosObj?.name ?? '')
    setPromptExpanded(false)
    setChannelId(snap.channelId)
    setModel(snap.model)
    setEffort(snap.effort)
    setInstructions(snap.instructions)
    setSelectedTeamIds(initTeams)
    setEnabled(snap.enabled)
    setInitialSnapshot(snap)
    setErrors({})
    setFormError(null)
    setChannelSwitchHint(null)
    setEffortSwitchHint(null)
    setCooldownHint(null)
    setSubmitting(false)
    setShowQuickPosition(false)
    setQuickPositionName('')
    setQuickPositionGroup('execution')
    setQuickPositionPrompt('')
    setQuickPositionError(undefined)
    requestStateRef.current = null
  }, [open, loadingWorkspace, mode, employee, initialPositionId, initialTeamIds, positions, teams, channels])

  // 当选择渠道变化时，按面板会话缓存读取 channel.models（非阻塞）
  useEffect(() => {
    if (!open || loadingWorkspace || !client || !channelId) {
      setModelsLoading(false)
      return
    }
    if (modelsByChannel[channelId]) {
      setModelsLoading(false)
      return
    }
    let active = true
    setModelsLoading(true)
    client
      .listChannelModels(channelId, false)
      .then((res) => {
        if (!active) return
        setModelsByChannel((prev) => ({ ...prev, [channelId]: res }))
      })
      .catch(() => {
        if (!active) return
        setModelsByChannel((prev) => ({
          ...prev,
          [channelId]: {
            channel_id: channelId,
            status: 'unavailable',
            reason: 'command_failed',
            source_label: channelId,
            models: [],
          },
        }))
      })
      .finally(() => {
        if (active) setModelsLoading(false)
      })
    return () => {
      active = false
    }
  }, [open, loadingWorkspace, client, channelId, modelsByChannel])

  const selectedPosition = useMemo(
    () => positions.find((p) => p.id === positionId),
    [positions, positionId],
  )

  useEffect(() => {
    if (selectedPosition && positionId) {
      setPositionQuery(selectedPosition.name)
    }
  }, [selectedPosition, positionId])

  const selectedChannel = channels.find((c) => c.id === channelId)
  const channelModelsResult = channelId ? modelsByChannel[channelId] : undefined

  const candidates: ChannelModelCandidate[] = useMemo(() => {
    if (channelModelsResult?.status !== 'known') return []
    return channelModelsResult.models.filter((item) => Boolean(item.slug))
  }, [channelModelsResult])

  const modelOptions: ComboboxOption[] = useMemo(
    () =>
      candidates.map((item) => ({
        value: item.slug,
        label: item.label || item.slug,
        description: item.description,
      })),
    [candidates],
  )

  const trimmedModel = model.trim()
  const selectedCandidate = useMemo(
    () => candidates.find((item) => item.slug === trimmedModel),
    [candidates, trimmedModel],
  )

  const isCustomModelOutsideCandidates = Boolean(
    trimmedModel &&
      channelModelsResult?.status === 'known' &&
      !selectedCandidate,
  )

  const effortOptions = useMemo(() => {
    if (selectedCandidate?.efforts && selectedCandidate.efforts.length > 0) {
      const defaultLabel = selectedCandidate.default_effort
        ? `沿用渠道默认（${selectedCandidate.default_effort}）`
        : '沿用渠道默认'
      const opts = [
        { value: '', label: defaultLabel },
        ...selectedCandidate.efforts.map((item) => ({
          value: item,
          label: formatEffortOptionLabel(item),
        })),
      ]
      if (effort && !selectedCandidate.efforts.includes(effort)) {
        opts.push({ value: effort, label: `${effort}（历史配置）` })
      }
      return opts
    }
    if (!effort || EFFORT_OPTIONS.some((opt) => opt.value === effort)) {
      return EFFORT_OPTIONS
    }
    return [...EFFORT_OPTIONS, { value: effort, label: `${effort}（历史配置）` }]
  }, [selectedCandidate, effort])

  const embeddedEffortHint = useMemo(() => {
    if (selectedCandidate?.efforts && selectedCandidate.efforts.length > 0) return null
    if (hasEmbeddedEffortSlug(channelId, selectedChannel, model)) {
      return '该型号已包含思考强度'
    }
    return null
  }, [selectedCandidate, channelId, selectedChannel, model])

  const isDirty = useMemo(() => {
    if (!initialSnapshot) return false
    const sortedTeams = [...selectedTeamIds].sort()
    const teamsChanged =
      sortedTeams.length !== initialSnapshot.teamIds.length ||
      sortedTeams.some((id, idx) => id !== initialSnapshot.teamIds[idx])
    return (
      positionId !== initialSnapshot.positionId ||
      name !== initialSnapshot.name ||
      channelId !== initialSnapshot.channelId ||
      model !== initialSnapshot.model ||
      effort !== initialSnapshot.effort ||
      instructions !== initialSnapshot.instructions ||
      teamsChanged ||
      enabled !== initialSnapshot.enabled
    )
  }, [initialSnapshot, positionId, name, channelId, model, effort, instructions, selectedTeamIds, enabled])

  const validateName = (raw: string): string | undefined => {
    const trimmed = raw.trim()
    if (!trimmed) return '请输入员工名字'
    if (trimmed.length > 60) return '员工名字最多 60 个字符'
    return undefined
  }

  const validatePosition = (val: string): string | undefined => {
    if (!val || !positions.some((p) => p.id === val)) {
      return '请选择所属岗位'
    }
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

  const applyPositionSelection = (pos: Position) => {
    setPositionId(pos.id)
    setPositionQuery(pos.name)
    setPromptExpanded(false)
    setErrors((prev) => ({ ...prev, positionId: undefined }))
    // 新建模式下，若用户未手动改名，员工默认名字自动跟随所选岗位名
    if (mode === 'create' && !nameManuallyEditedRef.current) {
      setName(pos.name)
      setErrors((prev) => ({ ...prev, name: undefined }))
    }
  }

  const handlePositionInputChange = (text: string) => {
    setPositionQuery(text)
    if (errors.positionId) setErrors((prev) => ({ ...prev, positionId: undefined }))
    const currentPos = positions.find((p) => p.id === positionId)
    if (currentPos && currentPos.name === text) {
      return
    }
    setPositionId('')
    setPromptExpanded(false)
  }

  const handleChannelChange = (nextChannelId: string) => {
    const prevCandidateSlugs = candidates.map((c) => c.slug)
    setChannelId(nextChannelId)
    setErrors((prev) => ({ ...prev, channelId: undefined }))
    setChannelSwitchHint(null)
    setCooldownHint(null)
    setEffortSwitchHint(null)

    if (!trimmedModel || prevCandidateSlugs.includes(trimmedModel)) {
      setModel('')
      setEffort('')
    } else {
      setChannelSwitchHint('已切换渠道，请确认模型标识与新渠道匹配')
    }
  }

  const handleModelChange = (nextModel: string) => {
    setModel(nextModel)
    setChannelSwitchHint(null)
    setEffortSwitchHint(null)
    if (errors.model) setErrors((prev) => ({ ...prev, model: undefined }))

    const nextCandidate = candidates.find((c) => c.slug === nextModel.trim())
    if (
      effort &&
      nextCandidate?.efforts &&
      nextCandidate.efforts.length > 0 &&
      !nextCandidate.efforts.includes(effort)
    ) {
      const prevEffort = effort
      setEffort('')
      setEffortSwitchHint(`当前模型不支持思考强度「${prevEffort}」，已清空为沿用渠道默认`)
    }
  }

  const handleRefreshModels = async () => {
    if (!client || !channelId || submitting || modelsLoading) return
    const lastAt = refreshCooldownByChannel[channelId] ?? 0
    const elapsed = Date.now() - lastAt
    if (lastAt > 0 && elapsed < REFRESH_COOLDOWN_MS) {
      const remainingSec = Math.max(1, Math.ceil((REFRESH_COOLDOWN_MS - elapsed) / 1000))
      setCooldownHint(`请 ${remainingSec} 秒后再重新读取`)
      return
    }

    setCooldownHint(null)
    setRefreshCooldownByChannel((prev) => ({ ...prev, [channelId]: Date.now() }))
    setModelsLoading(true)
    try {
      const res = await client.listChannelModels(channelId, true)
      setModelsByChannel((prev) => ({ ...prev, [channelId]: res }))
    } catch {
      setModelsByChannel((prev) => ({
        ...prev,
        [channelId]: {
          channel_id: channelId,
          status: 'unavailable',
          reason: 'command_failed',
          source_label: channelId,
          models: [],
        },
      }))
    } finally {
      setModelsLoading(false)
    }
  }

  const openQuickPositionWithQuery = (seedName = '') => {
    setShowQuickPosition(true)
    setQuickPositionName(seedName)
    setQuickPositionGroup('execution')
    setQuickPositionPrompt('')
    setQuickPositionError(undefined)
    setTimeout(() => quickPosRef.current?.focus(), 0)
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
    if (positions.some((p) => !p.archived && p.name.trim() === trimmed)) {
      setQuickPositionError('岗位池已存在同名岗位')
      return
    }
    const trimmedPrompt = quickPositionPrompt.trim()
    if ([...trimmedPrompt].length > 8000) {
      setQuickPositionError('岗位提示词最多 8000 个字符')
      return
    }

    setCreatingPosition(true)
    setQuickPositionError(undefined)
    try {
      const res = await client.createPosition(
        {
          name: trimmed,
          prompt: trimmedPrompt,
          group: quickPositionGroup,
        },
        newRequestId(),
      )
      await onRefreshWorkspace()
      setPositionId(res.position_id)
      setPositionQuery(trimmed)
      setPromptExpanded(false)
      setErrors((prev) => ({ ...prev, positionId: undefined }))
      setQuickPositionName('')
      setQuickPositionPrompt('')
      setQuickPositionGroup('execution')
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
      await client.enableChannel(selectedChannel.id, true, newRequestId())
      await onRefreshWorkspace()
      toast({ message: `已启用渠道 ${channelShortName(selectedChannel)}`, tone: 'done' })
    } catch (err) {
      setFormError(formatBridgeErrorMessage(err))
    } finally {
      setEnablingChannel(false)
    }
  }

  const primaryDisabled =
    submitting ||
    loadingWorkspace ||
    (mode === 'edit' && !isDirty)

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault()
    if (primaryDisabled) return

    const nameErr = validateName(name)
    const posErr = validatePosition(positionId)
    const chErr = validateChannel(channelId)
    const modelErr = validateModel(model)
    const instErr = validateInstructions(instructions)

    if (nameErr || posErr || chErr || modelErr || instErr) {
      setErrors({
        name: nameErr,
        positionId: posErr,
        channelId: chErr,
        model: modelErr,
        instructions: instErr,
      })
      if (nameErr) nameRef.current?.focus()
      else if (posErr) positionInputRef.current?.focus()
      return
    }

    if (!client) {
      setFormError('当前未连接桌面宿主，无法保存。')
      return
    }

    const trimmedName = name.trim()
    const trimmedModel = model.trim()
    const payload = {
      ...(mode === 'edit' && employee ? { employee_id: employee.id } : {}),
      position_id: positionId,
      name: trimmedName,
      channel_id: channelId,
      model: trimmedModel,
      effort,
      instructions,
      enabled,
    }
    const signature = JSON.stringify({ ...payload, teamIds: [...selectedTeamIds].sort() })
    const requestId =
      requestStateRef.current?.signature === signature
        ? requestStateRef.current.requestId
        : (requestStateRef.current = { signature, requestId: newRequestId() }).requestId

    setSubmitting(true)
    setFormError(null)
    setErrors({})

    try {
      const res = await client.saveEmployee(payload, requestId)
      const prevTeamIds = mode === 'edit' ? (initialSnapshot?.teamIds ?? []) : []
      const toAdd = selectedTeamIds.filter((tid) => !prevTeamIds.includes(tid))
      const toRemove = prevTeamIds.filter((tid) => !selectedTeamIds.includes(tid))
      for (const tid of toAdd) {
        await client.setTeamMember({ team_id: tid, employee_id: res.employee_id }, newRequestId())
      }
      for (const tid of toRemove) {
        await client.removeTeamMember({ team_id: tid, employee_id: res.employee_id }, newRequestId())
      }
      await onAfterWrite(res.employee_id)
      onOpenChange(false)
      toast({
        message: mode === 'create' ? `已添加员工「${trimmedName}」` : `已保存员工「${trimmedName}」`,
        tone: 'done',
      })
    } catch (err) {
      if (err instanceof MVPBridgeError && err.code === 'not_found') {
        setFormError('对象已不存在或已被归档，请刷新后重试')
        void onRefreshWorkspace()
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

  const positionOptions: ComboboxOption[] = useMemo(
    () =>
      sortPositionsByGroup(positions.filter((p) => !p.archived)).map((p) => ({
        value: p.id,
        label: p.name,
        description: p.prompt ? `${groupLabel(p.group)} · ${p.prompt.split('\n')[0]}` : groupLabel(p.group),
      })),
    [positions],
  )

  const modelFieldHint = (() => {
    if (cooldownHint) return cooldownHint
    if (channelSwitchHint) return channelSwitchHint
    if (modelsLoading) return '正在读取模型候选…'
    if (channelModelsResult?.status === 'unavailable') {
      return formatUnavailableModelHint(channelModelsResult, selectedChannel)
    }
    if (isCustomModelOutsideCandidates) {
      return '不在候选列表中，将按原样保存'
    }
    if (selectedCandidate?.description) {
      return (
        <span>
          {selectedCandidate.description}
          {channelModelsResult?.source_label ? ` · ${channelModelsResult.source_label}` : ''}
        </span>
      )
    }
    if (modelOptions.length > 0) {
      return '留空将沿用所选渠道默认模型'
    }
    return undefined
  })()

  const effortFieldHint = effortSwitchHint ?? embeddedEffortHint ?? undefined
  const selectedPromptText = selectedPosition?.prompt.trim() ?? ''
  const activeTeams = useMemo(() => teams.filter((t) => !t.archived), [teams])

  return (
    <SidePanel
      open={open}
      onOpenChange={onOpenChange}
      title={mode === 'create' ? '新建员工' : '编辑员工'}
      subtitle="全局员工 · 可加入多个团队或承接单人任务"
      size="md"
      dirty={isDirty}
      busy={submitting}
      initialFocusRef={nameRef}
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
      {loadingWorkspace ? (
        <div className="cw-shell__panel-muted-line">正在读取全局组织配置…</div>
      ) : (
        <form id="employee-panel-form" onSubmit={(e) => void handleSubmit(e)} noValidate>
          <FormSection title="身份与岗位">
            <FormField label="员工名字" required error={errors.name}>
              <TextInput
                ref={nameRef}
                aria-label="员工名字"
                value={name}
                placeholder="默认使用所选岗位名，可自定义"
                disabled={submitting}
                onChange={(e) => {
                  const nextVal = e.target.value
                  setName(nextVal)
                  if (mode === 'create') {
                    nameManuallyEditedRef.current = nextVal.trim().length > 0 && nextVal !== selectedPosition?.name
                  }
                  if (errors.name) setErrors((prev) => ({ ...prev, name: undefined }))
                }}
                onBlur={() => {
                  const err = validateName(name)
                  if (err) setErrors((prev) => ({ ...prev, name: err }))
                }}
              />
            </FormField>

            <FormField
              label="岗位"
              required
              error={errors.positionId}
              labelAction={
                <Button
                  variant="ghost"
                  size="sm"
                  disabled={submitting}
                  onClick={() => {
                    if (showQuickPosition) {
                      setShowQuickPosition(false)
                    } else {
                      openQuickPositionWithQuery(positionId ? '' : positionQuery.trim())
                    }
                  }}
                >
                  + 新建岗位
                </Button>
              }
            >
              <Combobox
                ref={positionInputRef}
                aria-label="岗位"
                aria-required={true}
                value={positionQuery}
                selectedValue={positionId}
                options={positionOptions}
                hideValueSlug
                strictFilter
                placeholder="搜索或选择岗位（如：架构师）"
                disabled={submitting}
                error={Boolean(errors.positionId)}
                onChange={handlePositionInputChange}
                onSelectOption={(opt) => {
                  const pos = positions.find((p) => p.id === opt.value)
                  if (pos) applyPositionSelection(pos)
                }}
                emptyContent={
                  <div className="cw-shell__combobox-empty-action">
                    <Button
                      variant="ghost"
                      size="sm"
                      onClick={() => openQuickPositionWithQuery(positionQuery.trim())}
                    >
                      + 新建岗位{positionQuery.trim() ? `「${positionQuery.trim()}」` : ''}
                    </Button>
                  </div>
                }
              />
            </FormField>

            {showQuickPosition && (
              <div className="cw-shell__quick-position">
                <FormField label="岗位名称" required error={quickPositionError}>
                  <TextInput
                    ref={quickPosRef}
                    value={quickPositionName}
                    placeholder="输入新岗位名称"
                    aria-label="新岗位名称"
                    disabled={creatingPosition}
                    onChange={(e) => {
                      setQuickPositionName(e.target.value)
                      if (quickPositionError) setQuickPositionError(undefined)
                    }}
                  />
                </FormField>
                <FormField label="所属分组" required>
                  <SegmentedControl
                    aria-label="新岗位所属分组"
                    disabled={creatingPosition}
                    value={quickPositionGroup}
                    options={[
                      { value: 'management', label: '管理组' },
                      { value: 'execution', label: '执行组' },
                    ]}
                    onChange={(val) => {
                      if (val === 'management' || val === 'execution') {
                        setQuickPositionGroup(val)
                      }
                    }}
                  />
                </FormField>
                <FormField label="岗位提示词">
                  <Textarea
                    aria-label="新岗位提示词"
                    minRows={2}
                    maxRows={5}
                    value={quickPositionPrompt}
                    placeholder="定义该岗位的通用角色定位、工作方法与交付规范（可选）"
                    disabled={creatingPosition}
                    onChange={(e) => setQuickPositionPrompt(e.target.value)}
                  />
                </FormField>
                <div className="cw-shell__quick-position-actions">
                  <Button
                    variant="ghost"
                    size="sm"
                    disabled={creatingPosition}
                    onClick={() => setShowQuickPosition(false)}
                  >
                    取消
                  </Button>
                  <Button
                    variant="secondary"
                    size="sm"
                    loading={creatingPosition}
                    onClick={() => void handleQuickCreatePosition()}
                  >
                    创建并选中
                  </Button>
                </div>
              </div>
            )}

            {selectedPosition && (
              <div className="cw-shell__prompt-preview" data-testid="position-prompt-preview">
                <div className="cw-shell__prompt-preview-readonly-group">
                  所属分组：{groupLabel(selectedPosition.group)}（由岗位决定）
                </div>
                <div className="cw-shell__prompt-preview-header">
                  <span className="cw-shell__prompt-preview-title">岗位提示词（只读）</span>
                  <div className="cw-shell__prompt-preview-actions">
                    {selectedPromptText && (
                      <Button
                        variant="ghost"
                        size="sm"
                        onClick={() => setPromptExpanded((prev) => !prev)}
                      >
                        {promptExpanded ? '收起' : '展开'}
                      </Button>
                    )}
                    {onEditPosition && (
                      <Button
                        variant="ghost"
                        size="sm"
                        disabled={submitting}
                        onClick={() => onEditPosition(selectedPosition.id)}
                      >
                        编辑岗位
                      </Button>
                    )}
                  </div>
                </div>
                {selectedPromptText ? (
                  <div
                    className={`cw-shell__prompt-preview-body${promptExpanded ? ' cw-shell__prompt-preview-body--expanded' : ''}`}
                    title={selectedPromptText}
                  >
                    {selectedPromptText}
                  </div>
                ) : (
                  <div className="cw-shell__panel-muted-line">
                    该岗位尚未填写提示词，可点击「编辑岗位」补充
                  </div>
                )}
              </div>
            )}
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

            {channels.length === 0 && (
              <div className="cw-shell__channel-disabled-hint">
                <IconAlertCircle size={14} className="cw-shell__channel-disabled-icon" />
                <span className="cw-shell__channel-disabled-text">
                  暂无可用订阅渠道，请先前往设置连接并启用
                </span>
                {onGoChannels && (
                  <Button
                    variant="secondary"
                    size="sm"
                    onClick={() => {
                      onOpenChange(false)
                      onGoChannels()
                    }}
                  >
                    去绑定渠道
                  </Button>
                )}
              </div>
            )}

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
              labelAction={
                <Button
                  variant="ghost"
                  size="sm"
                  disabled={submitting || modelsLoading || !channelId}
                  onClick={() => void handleRefreshModels()}
                >
                  重新读取
                </Button>
              }
              hint={modelFieldHint}
            >
              <Combobox
                aria-label="模型型号"
                value={model}
                options={modelOptions}
                loading={modelsLoading}
                loadingText="正在读取模型候选…"
                placeholder="留空沿用渠道默认"
                disabled={submitting}
                onChange={handleModelChange}
                onBlur={() => {
                  const err = validateModel(model)
                  if (err) setErrors((prev) => ({ ...prev, model: err }))
                }}
              />
            </FormField>

            <FormField label="思考强度" hint={effortFieldHint}>
              <Select
                aria-label="思考强度"
                value={effort}
                options={effortOptions}
                disabled={submitting}
                onChange={(val) => {
                  setEffort(val)
                  if (effortSwitchHint) setEffortSwitchHint(null)
                }}
              />
            </FormField>
          </FormSection>

          <FormSection title="工作说明与团队">
            <FormField
              label="专属工作说明"
              error={errors.instructions}
              hint={
                instructions.length >= 7000
                  ? `${formatCompactCount(instructions.length)} / ${formatCompactCount(8000)}`
                  : '生效顺序：岗位提示词在前，专属工作说明补充在后'
              }
            >
              <Textarea
                aria-label="专属工作说明"
                value={instructions}
                placeholder="补充该员工的个人职责边界、偏好或约束；将追加在所选「岗位提示词」之后共同生效（可选）"
                disabled={submitting}
                onChange={(e) => {
                  setInstructions(e.target.value)
                  if (errors.instructions) setErrors((prev) => ({ ...prev, instructions: undefined }))
                }}
              />
            </FormField>

            {activeTeams.length > 0 && (
              <FormField
                label="加入团队（可选，可多选）"
                hint="加入后将按所选岗位的分组自动归入对应团队的管理组或执行组"
              >
                <div className="cw-shell__panel-team-checklist">
                  {activeTeams.map((team) => {
                    const checked = selectedTeamIds.includes(team.id)
                    return (
                      <label key={team.id} className="cw-shell__panel-check-row">
                        <input
                          type="checkbox"
                          checked={checked}
                          disabled={submitting}
                          onChange={(e) => {
                            const nextChecked = e.target.checked
                            setSelectedTeamIds((prev) =>
                              nextChecked
                                ? [...prev, team.id]
                                : prev.filter((id) => id !== team.id),
                            )
                          }}
                        />
                        <span>{team.name}</span>
                      </label>
                    )
                  })}
                </div>
              </FormField>
            )}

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

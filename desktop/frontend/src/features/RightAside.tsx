import { useEffect, useId, useState } from 'react'
import { formatEventTime, formatEventTimeRaw, formatEventTimeDetail } from '@/app/time'
import { Disclosure, Inspector, InspectorSection } from '@/app/workspace'
import type { InspectorFact, WorkStatus } from '@/app/workspace'
import {
  Badge,
  Banner,
  Button,
  Checkbox,
  CodeBlock,
  Field,
  KeyValue,
  QuotaBarList,
  Select,
  Switch,
  TextArea,
  TextInput,
} from '@/components'
import { openWhitelistedExternalUrl } from './bridge'
import type { MVPOperationClient } from './bridge'
import {
  buildQuotaDisplay,
  formatReferenceDate,
  isDateOnly,
  channelLabel,
  employeeLabel,
  isExecutionClaimed,
  parseTaskObjectiveForDisplay,
  positionName,
  resolveChannelModelInfo,
  resolveExecutionReview,
} from './state'
import type {
  EmployeeDraft,
  OrgEditMode,
  TaskOriginInfo,
  TeamSelection,
} from './state'
import type {
  AuditCase,
  Channel,
  ChannelModelInfo,
  Employee,
  Execution,
  Position,
  Project,
  ProviderKind,
  Task,
} from './types'
import { modelLabel } from '@/frame/modelLabel'

const OFFICIAL_PROVIDER_DOCS: Record<ProviderKind, { label: string; url: string }> = {
  codex: {
    label: 'OpenAI Codex 官方模型文档',
    url: 'https://developers.openai.com/codex/models/',
  },
  antigravity: {
    label: 'Antigravity 官方模型文档',
    url: 'https://antigravity.google/docs/models',
  },
}

const EFFORT_OPTIONS = [
  { value: '', label: '沿用渠道默认' },
  { value: 'low', label: 'low（轻量快速）' },
  { value: 'medium', label: 'medium（常规均衡）' },
  { value: 'high', label: 'high（深入推理）' },
  { value: 'xhigh', label: 'xhigh（极高推理）' },
]

export interface TeamAsideProps {
  project?: Project
  channels: Channel[]
  positions: Position[]
  employees: Employee[]
  selection?: TeamSelection
  editMode?: OrgEditMode
  positionTitle?: string
  employeeDraft?: EmployeeDraft
  editError?: string
  editPending?: boolean
  inspectedModel?: ChannelModelInfo | null
  channelPendingId?: string
  onSelectTarget?: (target: TeamSelection) => void
  onPositionTitleChange?: (value: string) => void
  onEmployeeDraftChange?: (patch: Partial<EmployeeDraft>) => void
  onSaveEdit?: () => void
  onCancelEdit?: () => void
  onRefreshChannels?: (channelId?: string, model?: string) => Promise<void>
  onToggleChannel?: (channel: Channel, nextEnabled: boolean) => Promise<void>
  refreshingChannel?: boolean
}

function renderChannelInspectorSections(
  channel: Channel | undefined,
  effectiveModel: string,
  inspectedModel: ChannelModelInfo | null | undefined,
  refreshingChannel: boolean,
  onRefreshChannels?: (channelId?: string, model?: string) => Promise<void>,
) {
  if (!channel) return null

  const defaultDoc = OFFICIAL_PROVIDER_DOCS[channel.provider]
  const catalog = channel.model_catalog ?? []
  const resolvedModel = resolveChannelModelInfo(channel, effectiveModel, inspectedModel)
  const docUrl = resolvedModel?.source_url || defaultDoc?.url
  const docLabel =
    resolvedModel?.source && resolvedModel?.source_url ? resolvedModel.source : defaultDoc?.label
  const quotaView = buildQuotaDisplay(channel, effectiveModel)

  const hasAnyCatalogData = Boolean(
    resolvedModel ||
      (channel.models && channel.models.length > 0) ||
      catalog.length > 0 ||
      channel.model_notes ||
      channel.source_label ||
      channel.fetched_at,
  )

  const availableModelsText = effectiveModel
    ? `${effectiveModel}${
        channel.models && channel.models.length > 0
          ? `（目录：${channel.models.join('、')}）`
          : ''
      }`
    : channel.models && channel.models.length > 0
      ? channel.models.join('、')
      : catalog.length > 0
        ? catalog.map((m) => m.slug).join('、')
        : '渠道默认'

  const formattedFetchedAt = formatReferenceDate(resolvedModel?.fetched_at)

  return (
    <>
      <InspectorSection
        title={`供应商模型资料 · ${channelLabel(channel)}`}
        action={
          onRefreshChannels ? (
            <Button
              size="sm"
              variant="secondary"
              loading={refreshingChannel}
              onClick={() => void onRefreshChannels(channel.id, effectiveModel)}
            >
              刷新模型与额度
            </Button>
          ) : undefined
        }
      >
        <KeyValue
          items={
            hasAnyCatalogData
              ? [
                  {
                    key: 'models',
                    label: '可用 / 当前型号',
                    value: availableModelsText,
                  },
                  {
                    key: 'notes',
                    label: '模型介绍',
                    value: resolvedModel?.description ? (
                      <div className="cw-stack cw-stack--tight">
                        <span className="cw-wrap-anywhere">
                          {resolvedModel.slug}：{resolvedModel.description}
                        </span>
                        {formattedFetchedAt ? (
                          <span className="cw-muted">
                            {resolvedModel.source_url ? '核对' : '缓存'}{isDateOnly(resolvedModel.fetched_at) ? '日期' : '时间'}：
                            {formattedFetchedAt}
                          </span>
                        ) : null}
                      </div>
                    ) : channel.model_notes ? (
                      channel.model_notes
                    ) : channel.models && channel.models.length > 0 ? (
                      '暂无该型号本地简介，可查看下方官方文档'
                    ) : (
                      '未选定具体型号或尚无该型号本地简介'
                    ),
                  },
                  {
                    key: 'source',
                    label: '资料来源',
                    value: (
                      <div className="cw-stack cw-stack--tight">
                        {(resolvedModel?.source || channel.source_label || channel.fetched_at) &&
                        resolvedModel?.source !== docLabel ? (
                          <span>
                            {resolvedModel?.source ||
                              channel.source_label ||
                              `本机缓存（${formatReferenceDate(channel.fetched_at)}）`}
                          </span>
                        ) : null}
                        {docUrl && docLabel ? (
                          <a
                            href={docUrl}
                            target="_blank"
                            rel="noreferrer noopener"
                            onClick={(e) => {
                              if (openWhitelistedExternalUrl(docUrl)) {
                                e.preventDefault()
                              }
                            }}
                          >
                            {docLabel}
                          </a>
                        ) : null}
                      </div>
                    ),
                  },
                ]
              : [
                  {
                    key: 'catalogUnknown',
                    label: '模型与来源',
                    value: (
                      <div className="cw-stack cw-stack--tight">
                        <span>未知（未取得本地缓存或供应商目录，留空默认使用渠道默认）</span>
                        {docUrl && docLabel ? (
                          <a
                            href={docUrl}
                            target="_blank"
                            rel="noreferrer noopener"
                            onClick={(e) => {
                              if (openWhitelistedExternalUrl(docUrl)) {
                                e.preventDefault()
                              }
                            }}
                          >
                            {docLabel}
                          </a>
                        ) : null}
                      </div>
                    ),
                  },
                ]
          }
        />
      </InspectorSection>

      <InspectorSection
        title={`真实渠道额度${quotaView.groupLabel ? ` · 共享额度组：${quotaView.groupLabel}` : ''}`}
      >
        <QuotaBarList
          items={quotaView.items}
          sampledAt={quotaView.sampledAt}
          source={quotaView.source}
          emptyMessage={quotaView.emptyMessage}
          emptyAction={
            onRefreshChannels ? (
              <Button
                size="sm"
                variant="secondary"
                loading={refreshingChannel}
                onClick={() => void onRefreshChannels(channel.id, effectiveModel)}
              >
                主动采样额度
              </Button>
            ) : undefined
          }
        />
      </InspectorSection>
    </>
  )
}

export function TeamAside({
  project,
  channels,
  positions,
  employees,
  selection,
  editMode = null,
  positionTitle = '',
  employeeDraft,
  editError = '',
  editPending = false,
  inspectedModel,
  channelPendingId = '',
  onSelectTarget,
  onPositionTitleChange,
  onEmployeeDraftChange,
  onSaveEdit,
  onCancelEdit,
  onRefreshChannels,
  onToggleChannel,
  refreshingChannel = false,
}: TeamAsideProps) {
  const baseId = useId()
  const posInputId = `${baseId}-pos-title`
  const memberPosId = `${baseId}-emp-pos`
  const memberNameId = `${baseId}-emp-name`
  const memberChannelId = `${baseId}-emp-channel`
  const memberModelId = `${baseId}-emp-model`
  const memberModelListId = `${baseId}-emp-model-list`
  const memberEffortId = `${baseId}-emp-effort`
  const memberInstId = `${baseId}-emp-inst`

  if (editMode?.kind === 'create-position') {
    return (
      <div data-testid="right-aside-team">
        <Inspector
          kind="新建岗位"
          title="填写岗位名称"
          footer={
            <div className="cw-row">
              <Button size="sm" variant="primary" loading={editPending} onClick={onSaveEdit}>
                保存岗位
              </Button>
              <Button size="sm" variant="secondary" disabled={editPending} onClick={onCancelEdit}>
                取消
              </Button>
            </div>
          }
        >
          <InspectorSection title="岗位信息">
            <Field label="岗位名称" htmlFor={posInputId} required error={editError}>
              <TextInput
                id={posInputId}
                value={positionTitle}
                placeholder="例如：安全审计 / 架构审查"
                onChange={(e) => onPositionTitleChange?.(e.target.value)}
              />
            </Field>
          </InspectorSection>
        </Inspector>
      </div>
    )
  }

  if ((editMode?.kind === 'create-member' || editMode?.kind === 'edit-member') && employeeDraft) {
    const draftChannel = channels.find((c) => c.id === employeeDraft.channelId)
    const modelOptions = draftChannel?.models ?? []
    const isEdit = editMode.kind === 'edit-member'
    return (
      <div data-testid="right-aside-team">
        <Inspector
          kind={isEdit ? '编辑成员配置' : '新增岗位成员'}
          title={employeeDraft.name.trim() || (isEdit ? '成员配置' : '填写成员配置')}
          footer={
            <div className="cw-row">
              <Button size="sm" variant="primary" loading={editPending} onClick={onSaveEdit}>
                {isEdit ? '保存成员配置' : '添加成员'}
              </Button>
              <Button size="sm" variant="secondary" disabled={editPending} onClick={onCancelEdit}>
                取消
              </Button>
            </div>
          }
        >
          {editError ? <Banner tone="danger" title="保存失败" description={editError} /> : null}

          <InspectorSection title="身份与订阅配置">
            <div className="cw-stack cw-stack--tight">
              <Field label="所属岗位" htmlFor={memberPosId} required>
                <Select
                  id={memberPosId}
                  value={employeeDraft.positionId}
                  options={positions.map((p) => ({ value: p.id, label: p.name }))}
                  placeholder="请选择岗位"
                  onChange={(e) => onEmployeeDraftChange?.({ positionId: e.target.value })}
                />
              </Field>

              <Field label="员工名称" htmlFor={memberNameId} required>
                <TextInput
                  id={memberNameId}
                  value={employeeDraft.name}
                  placeholder="例如：审计甲 / Codex 审查员"
                  onChange={(e) => onEmployeeDraftChange?.({ name: e.target.value })}
                />
              </Field>

              <Field label="订阅渠道" htmlFor={memberChannelId} required>
                <Select
                  id={memberChannelId}
                  value={employeeDraft.channelId}
                  options={channels.map((c) => ({ value: c.id, label: channelLabel(c) }))}
                  placeholder="请选择渠道"
                  onChange={(e) =>
                    onEmployeeDraftChange?.({ channelId: e.target.value, model: '' })
                  }
                />
              </Field>

              <Field
                label="模型型号"
                htmlFor={memberModelId}
                hint="留空默认沿用所选渠道当前默认模型"
              >
                <TextInput
                  id={memberModelId}
                  list={modelOptions.length > 0 ? memberModelListId : undefined}
                  value={employeeDraft.model}
                  placeholder="例如：gpt-5.4 或 gemini-4-neon-high"
                  onChange={(e) => onEmployeeDraftChange?.({ model: e.target.value })}
                />
                {modelOptions.length > 0 ? (
                  <datalist id={memberModelListId}>
                    {modelOptions.map((m) => (
                      <option key={m} value={m} />
                    ))}
                  </datalist>
                ) : null}
              </Field>

              <Field label="思考强度" htmlFor={memberEffortId}>
                <Select
                  id={memberEffortId}
                  value={employeeDraft.effort}
                  options={EFFORT_OPTIONS}
                  onChange={(e) => onEmployeeDraftChange?.({ effort: e.target.value })}
                />
              </Field>

              <Field label="专属工作说明" htmlFor={memberInstId}>
                <TextArea
                  id={memberInstId}
                  rows={3}
                  value={employeeDraft.instructions}
                  placeholder="说明该成员聚焦范围与交付要求（可选）"
                  onChange={(e) => onEmployeeDraftChange?.({ instructions: e.target.value })}
                />
              </Field>

              <Checkbox
                label="启用该员工（停用后保留草案，不可派发新任务）"
                checked={employeeDraft.enabled}
                onChange={(e) => onEmployeeDraftChange?.({ enabled: e.target.checked })}
              />
            </div>
          </InspectorSection>

          {renderChannelInspectorSections(
            draftChannel,
            employeeDraft.model,
            inspectedModel,
            refreshingChannel,
            onRefreshChannels,
          )}
        </Inspector>
      </div>
    )
  }

  const selectedMember =
    selection?.kind === 'member'
      ? employees.find((e) => e.id === selection.id)
      : undefined
  const selectedPosition =
    selection?.kind === 'position'
      ? positions.find((p) => p.id === selection.id)
      : undefined
  const selectedChannel =
    selection?.kind === 'channel'
      ? channels.find((c) => c.id === selection.id)
      : undefined

  const channel =
    selection?.kind === 'channel'
      ? selectedChannel
      : selection?.kind === 'member' && selectedMember
        ? channels.find((c) => c.id === selectedMember.channel_id)
        : undefined

  const effectiveModel =
    selection?.kind === 'channel'
      ? selection.model ?? ''
      : selection?.kind === 'member'
        ? selection.model ?? selectedMember?.model ?? ''
        : ''

  if (selectedMember) {
    const facts: InspectorFact[] = [
      { label: '所属岗位', value: positionName(positions, selectedMember.position_id) },
      { label: '绑定渠道', value: channelLabel(channel) },
      { label: '配置模型', value: modelLabel(selectedMember.model, channel) },
      { label: '思考强度', value: selectedMember.effort || '渠道默认' },
      { label: '状态', value: selectedMember.enabled ? '可用' : '已停用' },
    ]
    return (
      <div data-testid="right-aside-team">
        <Inspector kind="成员" title={selectedMember.name} facts={facts}>
          {selectedMember.instructions ? (
            <InspectorSection title="专属工作说明">
              <p className="cw-wrap-anywhere">{selectedMember.instructions}</p>
            </InspectorSection>
          ) : null}
          {renderChannelInspectorSections(
            channel,
            effectiveModel,
            inspectedModel,
            refreshingChannel,
            onRefreshChannels,
          )}
        </Inspector>
      </div>
    )
  }

  if (selectedPosition) {
    const members = employees.filter((e) => e.position_id === selectedPosition.id)
    return (
      <div data-testid="right-aside-team">
        <Inspector
          kind="岗位"
          title={selectedPosition.name}
          facts={[{ label: '岗位编制', value: `${members.length} 位成员` }]}
        >
          <InspectorSection title="该岗位成员">
            {members.length === 0 ? (
              <p className="cw-muted">该岗位暂无成员，可通过上方工作区操作栏直接增员。</p>
            ) : (
              <div className="cw-row">
                {members.map((m) => (
                  <Button
                    key={m.id}
                    size="sm"
                    variant="secondary"
                    onClick={() =>
                      onSelectTarget?.({ kind: 'member', id: m.id, model: m.model })
                    }
                  >
                    {m.name}
                  </Button>
                ))}
              </div>
            )}
          </InspectorSection>
        </Inspector>
      </div>
    )
  }

  if (selectedChannel) {
    const usedCount = employees.filter((e) => e.channel_id === selectedChannel.id).length
    return (
      <div data-testid="right-aside-team">
        <Inspector
          kind="订阅渠道"
          title={selectedChannel.name}
          facts={[
            {
              label: '提供方',
              value: selectedChannel.provider === 'codex' ? 'Codex' : 'Antigravity',
            },
            { label: '关联成员', value: `${usedCount} 位成员` },
          ]}
        >
          {renderChannelInspectorSections(
            selectedChannel,
            effectiveModel,
            inspectedModel,
            refreshingChannel,
            onRefreshChannels,
          )}
        </Inspector>
      </div>
    )
  }

  return (
    <div data-testid="right-aside-team">
      <Inspector
        kind="当前项目"
        title={project?.name ?? 'Crew 项目团队'}
        facts={[
          {
            label: '组织规模',
            value: `${positions.length} 个岗位 · ${employees.length} 位成员`,
          },
          {
            label: '可用渠道',
            value:
              channels.length > 0
                ? `${channels.filter((c) => c.enabled).length} / ${channels.length} 已启用`
                : '暂无渠道',
          },
        ]}
      >
        <InspectorSection title="订阅渠道">
          {channels.length === 0 ? (
            <p className="cw-muted">暂无可用订阅渠道。</p>
          ) : (
            <div className="cw-stack cw-stack--tight">
              {channels.map((ch) => (
                <div key={ch.id} className="cw-wb__channel-row">
                  <button
                    type="button"
                    className="cw-wb__channel-trigger"
                    onClick={() => onSelectTarget?.({ kind: 'channel', id: ch.id })}
                  >
                    <span>{ch.name}</span>
                    <span className="cw-muted">
                      {ch.provider === 'codex' ? 'Codex' : 'Antigravity'} ·{' '}
                      {ch.enabled ? '已启用' : '已停用'}
                    </span>
                  </button>
                  {onToggleChannel ? (
                    <Switch
                      id={`${baseId}-ch-${ch.id}`}
                      checked={ch.enabled}
                      disabled={channelPendingId === ch.id}
                      label={ch.enabled ? '已启用' : '已停用'}
                      onChange={(nextEnabled) => void onToggleChannel(ch, nextEnabled)}
                    />
                  ) : null}
                </div>
              ))}
            </div>
          )}
        </InspectorSection>

        {project?.directory ? (
          <Disclosure title="项目工作目录" defaultOpen={false}>
            <p className="cw-mono cw-wrap-anywhere">{project.directory}</p>
          </Disclosure>
        ) : null}
      </Inspector>
    </div>
  )
}

export interface CaseAsideProps {
  onOpenTask?: (id: string) => void
  tasks?: Task[]
  auditCase: AuditCase | null
  employees: Employee[]
  projectId?: string
  client?: MVPOperationClient
  onUpdatedCase?: (detail: AuditCase) => Promise<void> | void
  onNotice?: (tone: 'success' | 'danger' | 'info', title: string, description?: string) => void
}

export function CaseAside({
  onOpenTask, tasks = [],
  auditCase,
  employees,
  projectId,
  client,
  onUpdatedCase,
  onNotice,
}: CaseAsideProps) {
  const [rosterIds, setRosterIds] = useState<string[]>([])
  const [savingRoster, setSavingRoster] = useState(false)

  useEffect(() => {
    setRosterIds(auditCase?.employee_ids ?? [])
  }, [auditCase?.id, auditCase?.employee_ids])

  if (!auditCase) {
    return (
      <div data-testid="right-aside-case">
        <Inspector kind="任务书" title="任务书原文与上下文版本" facts={[]}>
          <p className="cw-muted">
            新建或选择一份任务书后，右栏集中展示参与人、方案定稿与原始 .md 文档；中栏聚焦与项目经理的对话。
          </p>
        </Inspector>
      </div>
    )
  }

  const latestTurn = auditCase.turns.at(-1)
  const historicalQuestions = auditCase.plan
    ? auditCase.turns.flatMap((t) => t.questions ?? [])
    : auditCase.turns.slice(0, -1).flatMap((t) => t.questions ?? [])

  const candidateExecutors = employees.filter((e) => e.id !== auditCase.manager_id)
  const canEditRoster = Boolean(
    auditCase.state === 'discussing' && client && projectId,
  )
  const rosterDirty =
    rosterIds.length !== auditCase.employee_ids.length ||
    rosterIds.some((id) => !auditCase.employee_ids.includes(id))

  const handleToggleRoster = (empId: string, checked: boolean) => {
    setRosterIds((prev) =>
      checked ? Array.from(new Set([...prev, empId])) : prev.filter((id) => id !== empId),
    )
  }

  const handleSaveRoster = async () => {
    if (!client || !projectId || savingRoster) return
    setSavingRoster(true)
    try {
      await client.updateCaseRoster(projectId, auditCase.id, rosterIds)
      const fresh = await client.readCase(projectId, auditCase.id)
      await onUpdatedCase?.(fresh)
      onNotice?.('success', '已更新执行参与人')
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err)
      onNotice?.('danger', '更新参与人失败', msg)
    } finally {
      setSavingRoster(false)
    }
  }

  const facts: InspectorFact[] = [
    { label: '项目经理', value: employeeLabel(employees, auditCase.manager_id) },
    { label: '沟通轮次', value: `${auditCase.turns.length} 轮` },
    {
      label: '方案版本',
      value: auditCase.plan
        ? `第 ${auditCase.plan.version} 版（${
            auditCase.plan.trigger === 'requirements_clear' ? '需求明确定稿' : '结束讨论定稿'
          }）`
        : '尚未定稿',
    },
  ]

  const latestTurnStart = latestTurn?.execution.claim?.evidence?.at
  const formattedTurnStart = latestTurnStart
    ? formatEventTime(latestTurnStart, { precision: 'minute' })
    : null

  return (
    <div data-testid="right-aside-case">
      <Inspector kind="任务书" title={auditCase.title} facts={facts}>
        <InspectorSection
          title={`执行参与人（${auditCase.employee_ids.length} 位）`}
          action={
            canEditRoster && rosterDirty ? (
              <Button
                size="sm"
                variant="secondary"
                loading={savingRoster}
                onClick={() => void handleSaveRoster()}
              >
                保存参与人
              </Button>
            ) : undefined
          }
        >
          {canEditRoster ? (
            candidateExecutors.length === 0 ? (
              <p className="cw-muted">暂无独立执行成员（项目经理以外），可前往「团队」增员。</p>
            ) : (
              <div className="cw-stack cw-stack--tight">
                {candidateExecutors.map((emp) => (
                  <Checkbox
                    key={emp.id}
                    label={`${emp.name}${emp.enabled ? '' : '（已停用）'}`}
                    checked={rosterIds.includes(emp.id)}
                    onChange={(e) => handleToggleRoster(emp.id, e.target.checked)}
                  />
                ))}
              </div>
            )
          ) : auditCase.employee_ids.length > 0 ? (
            <div className="cw-row">
              {auditCase.employee_ids.map((id) => {
                const assignments = auditCase.plan?.assignments.filter((a) =>
                  a.employee_id === id && tasks.some((task) => task.id === a.task_id))
                return assignments?.length && onOpenTask ? assignments.map((a) => (
                  <Button key={a.task_id} size="sm" variant="ghost" onClick={() => onOpenTask(a.task_id)}>
                    {employeeLabel(employees, id)}：查看「{a.title}」
                  </Button>
                )) : <Badge key={id} tone="neutral">{employeeLabel(employees, id)}</Badge>
              })}
            </div>
          ) : (
            <p className="cw-muted">尚未指定执行参与人。</p>
          )}
        </InspectorSection>

        {auditCase.plan ? (
          <InspectorSection title={`方案定稿 · v${auditCase.plan.version}`}>
            <div className="cw-stack cw-stack--tight">
              <p className="cw-wrap-anywhere">{auditCase.plan.objective}</p>
              {auditCase.plan.constraints.length > 0 ? (
                <p className="cw-secondary cw-wrap-anywhere">
                  约束：{auditCase.plan.constraints.join('；')}
                </p>
              ) : null}
              {auditCase.plan.acceptance.length > 0 ? (
                <p className="cw-secondary cw-wrap-anywhere">
                  验收：{auditCase.plan.acceptance.join('；')}
                </p>
              ) : null}
            </div>
          </InspectorSection>
        ) : null}

        {historicalQuestions.length > 0 ? (
          <Disclosure
            title={
              auditCase.plan
                ? `历史澄清记录（已确认 · ${historicalQuestions.length} 条）`
                : `早期轮次澄清记录（${historicalQuestions.length} 条）`
            }
            defaultOpen={false}
          >
            <ul style={{ margin: 0, paddingLeft: 18 }}>
              {historicalQuestions.map((q, idx) => (
                <li key={idx}>{q}</li>
              ))}
            </ul>
          </Disclosure>
        ) : null}

        <Disclosure
          title={`原始任务书：${auditCase.brief.name}`}
          meta={`共 ${auditCase.brief.markdown.length} 字符`}
          defaultOpen={false}
        >
          <CodeBlock
            title={auditCase.brief.name}
            language="markdown"
            code={auditCase.brief.markdown}
            maxHeight={280}
            wrap
          />
        </Disclosure>

        {latestTurn ? (
          <Disclosure title="技术回执标识" defaultOpen={false}>
            <KeyValue
              items={[
                { key: 'caseId', label: '任务书编号', value: auditCase.id, mono: true },
                { key: 'runId', label: '最近经理执行', value: latestTurn.execution.id, mono: true },
                {
                  key: 'sessId',
                  label: '原生会话',
                  value: latestTurn.execution.session_id || '尚无原生会话',
                  mono: Boolean(latestTurn.execution.session_id),
                },
                ...(formattedTurnStart
                  ? [
                      {
                        key: 'turnAt',
                        label: '回执时间',
                        value: `${formattedTurnStart}${
                          formatEventTimeRaw(latestTurnStart)
                            ? ` (${formatEventTimeRaw(latestTurnStart)})`
                            : ''
                        }`,
                        mono: true,
                      },
                    ]
                  : []),
              ]}
            />
          </Disclosure>
        ) : null}
      </Inspector>
    </div>
  )
}

export interface DeliveryAsideProps {
  onOpenCase?: (id: string) => void
  project: Project
  channels: Channel[]
  employees: Employee[]
  task: Task | null
  selectedExecutionId?: string
  origin?: TaskOriginInfo | null
  client: MVPOperationClient
  onInspectArtifact?: (task: Task, execution?: Execution) => void
  onRefreshChannels?: (channelId?: string, model?: string) => Promise<void>
  refreshingChannel?: boolean
  onNotice: (tone: 'success' | 'danger' | 'info', title: string, description?: string) => void
}

export function DeliveryAside({
  onOpenCase,
  project,
  channels,
  employees,
  task,
  selectedExecutionId,
  origin,
  client,
  onRefreshChannels,
  refreshingChannel = false,
  onNotice,
}: DeliveryAsideProps) {
  const [openingDir, setOpeningDir] = useState(false)
  const canOpenDir = client.canOpenDirectory()

  const selectedExec = task
    ? (selectedExecutionId
        ? task.executions.find((e) => e.id === selectedExecutionId)
        : undefined) ?? task.executions.at(-1)
    : undefined
  const selectedExecIndex =
    task && selectedExec ? task.executions.findIndex((e) => e.id === selectedExec.id) : -1
  const isLatestExec = Boolean(task && selectedExecIndex === task.executions.length - 1)
  const activeChannel = selectedExec
    ? channels.find((c) => c.id === selectedExec.channel_id)
    : undefined
  const activeModel = selectedExec?.model || ''
  const activeModelInfo = activeModel ? resolveChannelModelInfo(activeChannel, activeModel) : undefined
  const quotaView = buildQuotaDisplay(activeChannel, activeModel)
  const selectedExecReview = resolveExecutionReview(task ?? undefined, selectedExec)

  const handleCopyPath = async () => {
    try {
      await navigator.clipboard?.writeText(project.directory)
      onNotice('success', '已复制项目路径', project.directory)
    } catch {
      onNotice('info', '请手动复制项目目录', project.directory)
    }
  }

  const handleOpenDir = async () => {
    if (!canOpenDir || openingDir) return
    setOpeningDir(true)
    try {
      await client.openDirectory(project.id)
      onNotice('success', '已打开项目目录', project.directory)
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err)
      onNotice('danger', '打开项目目录失败', msg)
    } finally {
      setOpeningDir(false)
    }
  }

  if (!task) {
    return (
      <div data-testid="right-aside-delivery">
        <Inspector kind="任务交付" title="未选中任务" facts={[]}>
          <p className="cw-muted">
            请在左侧任务列表选择任一任务，右栏将同步显示执行版本详情、验收条件、渠道额度与目录位置。
          </p>
        </Inspector>
      </div>
    )
  }

  const delivery = selectedExec?.delivery
  const claim = selectedExec?.claim
  const claimed = selectedExec && isExecutionClaimed(selectedExec, {
    employeeId: selectedExec.employee_id, taskId: task.id,
  })
  const decision = selectedExecReview?.outcome === 'accepted' ? '签收' : '退回'
  const events = [
    { label: '领取于', at: claimed ? claim?.evidence?.at : undefined },
    { label: delivery?.occurred_at ? '交付于' : '交付记录于', at: delivery?.occurred_at ?? delivery?.recorded_at },
    { label: decision + '记录于', at: selectedExecReview?.recorded_at },
  ]
  const kindLabel =
    selectedExec && selectedExecIndex >= 0
      ? `第 ${selectedExecIndex + 1} 次执行${isLatestExec ? '（最新）' : '（历史只读）'}`
      : '固定目标任务'

  const showVersionStatus = !isLatestExec || Boolean(selectedExecReview)
  const versionStatusNode: WorkStatus | undefined = showVersionStatus
    ? selectedExecReview
      ? {
          label: selectedExecReview.outcome === 'accepted' ? '已签收' : '已退回',
          tone: selectedExecReview.outcome === 'accepted' ? 'success' : 'danger',
        }
      : !isLatestExec
        ? { label: '只读历史', tone: 'neutral' }
        : undefined
    : undefined

  const facts: InspectorFact[] = [
    { label: '执行成员', value: selectedExec ? employeeLabel(employees, selectedExec.employee_id) : '尚未派发' },
    { label: '版本', value: selectedExec ? `v${selectedExecIndex + 1} · ${isLatestExec ? '最新' : '当前查看 · 最新 v' + task.executions.length}` : '尚未执行' },
    ...events.flatMap(({ label, at }) => {
      const formatted = formatEventTimeDetail(at)
      return formatted ? [{ label, value: <time dateTime={at}>{formatted}</time> }] : []
    }),
    { label: '来源', value: origin && onOpenCase ? <Button className="cw-wb__origin-link" title={origin.caseTitle} size="sm" variant="ghost" onClick={() => onOpenCase(origin.caseId)}>来自任务书：{origin.caseTitle}</Button> : '独立固定目标任务' },
  ]

  const parsedObjective = parseTaskObjectiveForDisplay(task.objective)

  return (
    <div data-testid="right-aside-delivery">
      <Inspector
        kind={kindLabel}
        title={task.title}
        status={versionStatusNode}
        facts={facts.slice(0, 6)}
      >
        {selectedExecReview ? (
          <InspectorSection title="该版本验收结论">
            <p className="cw-wrap-anywhere">
              {selectedExecReview.outcome === 'accepted' ? '已签收通过' : '已退回返工'}
              {selectedExecReview.note ? ` · ${selectedExecReview.note}` : ''}
            </p>
          </InspectorSection>
        ) : null}

        <Disclosure title={`验收条件（${task.acceptance.length} 条）`} defaultOpen={false}>
          <ul>{task.acceptance.map((line, index) => <li key={index}>{line}</li>)}</ul>
        </Disclosure>

        {selectedExec && activeModelInfo?.description ? (
          <Disclosure title={`模型说明 · ${activeModelInfo.slug}`}>
            <p className="cw-wrap-anywhere">{activeModelInfo.description}</p>
          </Disclosure>
        ) : null}

        {activeChannel && <Disclosure
          title={`渠道真实额度${quotaView.groupLabel ? ` · 共享额度组：${quotaView.groupLabel}` : ''}`}
        >
          {onRefreshChannels && (
            <Button size="sm" variant="ghost" loading={refreshingChannel}
              onClick={() => void onRefreshChannels(activeChannel.id, activeModel)}>
              刷新额度
            </Button>
          )}
          <QuotaBarList
            items={quotaView.items}
            sampledAt={quotaView.sampledAt}
            source={quotaView.source}
            emptyMessage={quotaView.emptyMessage}
          />
        </Disclosure>}

        <Disclosure title="固定目标原文" defaultOpen={false}>
          <div className="cw-stack cw-stack--tight">
            <p className="cw-wrap-anywhere">{parsedObjective.summaryText}</p>
            {parsedObjective.hasInternalDetails && parsedObjective.rawObjective !== parsedObjective.summaryText ? (
              <pre className="cw-muted cw-wrap-anywhere" style={{ margin: 0, whiteSpace: 'pre-wrap' }}>
                {parsedObjective.rawObjective}
              </pre>
            ) : null}
          </div>
        </Disclosure>

        <Disclosure title="项目工作目录" meta={project.name} defaultOpen={false}>
          <div className="cw-stack cw-stack--tight">
            <p className="cw-mono cw-wrap-anywhere">{project.directory}</p>
            <div className="cw-row">
              {canOpenDir ? (
                <Button size="sm" variant="primary" loading={openingDir} onClick={handleOpenDir}>
                  打开项目文件夹
                </Button>
              ) : null}
              <Button size="sm" variant="secondary" onClick={handleCopyPath}>
                复制目录路径
              </Button>
            </div>
            {!canOpenDir ? (
              <p className="cw-muted">当前桌面桥未开放打开项目文件夹接口，可复制上方真实路径查看代码。</p>
            ) : null}
          </div>
        </Disclosure>

        {selectedExec ? (
          <Disclosure title="技术回执与原始时间" defaultOpen={false}>
            <KeyValue
              items={[
                { key: 'taskId', label: '任务编号', value: task.id, mono: true },
                { key: 'runId', label: '所选执行', value: selectedExec.id, mono: true },
                {
                  key: 'sess',
                  label: '原生会话',
                  value: selectedExec.session_id || '尚无启动回执',
                  mono: Boolean(selectedExec.session_id),
                },
                ...Object.entries({
                  '执行日志': selectedExec.error, '使用模型': activeModel, '推理强度': selectedExec.effort,
                  '产物版本': selectedExec.artifact?.version, '上下文摘要': claim?.context_digest,
                  '领取原始时间': claim?.evidence?.at, '领取登记序号': claim?.event_seq,
                  '交付原始时间': delivery?.occurred_at, '交付登记时间': delivery?.recorded_at,
                  '交付登记序号': delivery?.event_seq, '决定登记时间': selectedExecReview?.recorded_at,
                  '决定登记序号': selectedExecReview?.event_seq,
                }).filter(([, value]) => value != null && value !== '').map(([label, value]) =>
                  ({ key: label, label, value: String(value), mono: true })),
              ]}
            />
          </Disclosure>
        ) : null}
      </Inspector>
    </div>
  )
}

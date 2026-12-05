import type { BadgeTone } from '@/components/Badge'
import type { WorkStatus } from '@/components/StatusBadge'
import { formatEventTime } from '@/app/time'
import type {
  AuditCase,
  CaseAssignment,
  Channel,
  ChannelModelInfo,
  ChannelQuota,
  ChannelQuotaWindow,
  Employee,
  Execution,
  Position,
  ProviderKind,
  Task,
  TaskReview,
} from './types'

export interface StatusDisplay {
  label: string
  tone: BadgeTone
  workStatus?: WorkStatus
}

const TASK_STATUS_MAP: Record<string, StatusDisplay> = {
  queued: { label: '待派发', tone: 'info', workStatus: 'ready' },
  starting: { label: '等待启动回执', tone: 'accent', workStatus: 'dispatching' },
  running: { label: '执行中', tone: 'accent', workStatus: 'running' },
  awaiting_review: { label: '待签收', tone: 'warning', workStatus: 'awaiting_signoff' },
  accepted: { label: '已签收', tone: 'success', workStatus: 'accepted' },
  returned: { label: '已退回', tone: 'danger', workStatus: 'returned' },
  failed: { label: '执行失败', tone: 'danger', workStatus: 'failed' },
}

const EXEC_STATUS_MAP: Record<string, StatusDisplay> = {
  queued: { label: '已排队', tone: 'info' },
  reserved: { label: '已预留，等待启动', tone: 'info' },
  starting: { label: '等待上游回执', tone: 'accent' },
  running: { label: '已启动 · 运行中', tone: 'accent' },
  delivered: { label: '已交付产物', tone: 'success' },
  exited: { label: '已退出', tone: 'neutral' },
  stopped: { label: '已停止', tone: 'neutral' },
  failed: { label: '执行失败', tone: 'danger' },
}

const CASE_STATUS_MAP: Record<string, StatusDisplay> = {
  discussing: { label: '经理沟通中', tone: 'info' },
  manager_running: { label: '等待经理回执', tone: 'accent' },
  ready_to_dispatch: { label: '方案待派发', tone: 'warning' },
  dispatched: { label: '已拆单派发', tone: 'success' },
}

export function describeTaskState(state: string): StatusDisplay {
  return TASK_STATUS_MAP[state] ?? { label: state || '未知状态', tone: 'neutral' }
}

export function describeExecutionState(state: string): StatusDisplay {
  return EXEC_STATUS_MAP[state] ?? { label: state || '未知状态', tone: 'neutral' }
}

export function describeCaseState(state: string): StatusDisplay {
  return CASE_STATUS_MAP[state] ?? { label: state || '未知状态', tone: 'neutral' }
}

/** 仅当后端 claim.state === 'claimed' 且匹配本人、派单及上下文版本时，才判定员工已领取。 */
export function isExecutionClaimed(
  execution: Execution | undefined,
  expected?: { employeeId?: string; taskId?: string; version?: number },
): boolean {
  const claim = execution?.claim
  if (!claim || claim.state !== 'claimed') return false
  if (expected?.employeeId && claim.employee_id !== expected.employeeId) return false
  if (expected?.taskId && claim.task_id !== expected.taskId) return false
  if (expected?.version !== undefined && claim.plan_version !== expected.version) return false
  return true
}

/** 仅当执行状态已超出初始等待阶段或具备原生会话，才判定已实际启动。 */
export function isExecutionStarted(execution: Execution | undefined): boolean {
  if (!execution) return false
  return Boolean(execution.session_id?.trim()) || ['running', 'delivered', 'exited'].includes(execution.state)
}

export function splitLines(raw: string): string[] {
  return raw
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter(Boolean)
}

export function channelLabel(channel: Channel | undefined): string {
  if (!channel) return '未知渠道'
  const provider = channel.provider === 'codex' ? 'Codex' : channel.provider === 'antigravity' ? 'Antigravity' : channel.provider
  return `${channel.name}（${provider}${channel.enabled ? '' : ' · 已停用'}）`
}

export function positionName(positions: Position[], positionId: string): string {
  return positions.find((p) => p.id === positionId)?.name ?? positionId
}

export function employeeLabel(employees: Employee[], employeeId: string): string {
  return employees.find((e) => e.id === employeeId)?.name ?? employeeId
}

export function describeManagerTurnState(state: string): StatusDisplay {
  switch (state) {
    case 'queued':
    case 'reserved':
    case 'starting':
    case 'running':
      return { label: '回复中', tone: 'accent' }
    case 'delivered':
    case 'exited':
    case 'completed':
      return { label: '已回复', tone: 'success' }
    case 'failed':
      return { label: '回复失败', tone: 'danger' }
    case 'stopped':
      return { label: '已停止', tone: 'neutral' }
    default:
      return EXEC_STATUS_MAP[state] ?? { label: state || '未知状态', tone: 'neutral' }
  }
}

export type TaskFilterMode = 'all' | 'awaiting_review'

export function isDateOnly(value?: string): boolean {
  return /^\d{4}-\d{2}-\d{2}$/.test(value ?? '')
}

export function formatReferenceDate(value?: string): string | undefined {
  return isDateOnly(value) ? value : formatEventTime(value) ?? value
}

export function filterTasksByMode(tasks: Task[], mode: TaskFilterMode): Task[] {
  if (mode === 'awaiting_review') return tasks.filter((task) => task.state === mode)
  const priority: Record<string, number> = {
    awaiting_review: 0, failed: 0, returned: 0, starting: 1, running: 1, queued: 2, accepted: 4,
  }
  return [...tasks].sort((a, b) => (priority[a.state] ?? 3) - (priority[b.state] ?? 3))
}

/** 优先读取每条 Execution 自带的 review，旧数据回退至 execution_id 匹配的 task.review。 */
export function resolveExecutionReview(
  task: Task | undefined,
  execution: Execution | undefined,
): TaskReview | undefined {
  if (!execution) return undefined
  if (execution.review?.execution_id === execution.id) return execution.review
  if (task?.review && task.review.execution_id === execution.id) {
    return task.review
  }
  return undefined
}

/** 仅当任务当前处于待签收且所看执行是后端允许验收的最新待审版本时，才显示签收/退回操作。 */
export function canSubmitExecutionReview(
  task: Task | null | undefined,
  execution: Execution | null | undefined,
): boolean {
  if (!task || !execution) return false
  if (task.state !== 'awaiting_review') return false
  if (!execution.artifact) return false
  const reviewable = task.executions.at(-1)
  if (!reviewable || reviewable.id !== execution.id) return false
  return !resolveExecutionReview(task, execution)
}

export function latestReviewableExecution(task: Task): Execution | undefined {
  for (let i = task.executions.length - 1; i >= 0; i -= 1) {
    const exec = task.executions[i]
    if (exec?.artifact) return exec
  }
  return undefined
}

export function canDispatchTask(task: Task): boolean {
  if (['starting', 'running'].includes(task.state)) return false
  const latest = task.executions.at(-1)
  if (latest && ['starting', 'running'].includes(latest.state)) return false
  return true
}

export function canContinueTask(task: Task): boolean {
  return ['accepted', 'returned', 'failed', 'awaiting_review'].includes(task.state) && canDispatchTask(task)
}

export function validateProjectForm(name: string, directory: string): string | null {
  if (!name.trim()) return '请填写项目名称。'
  if (!directory.trim()) return '请选择项目本地目录。'
  return null
}

export function validateEmployeeForm(input: {
  positionId: string
  name: string
  channelId: string
}): string | null {
  if (!input.positionId.trim()) return '请选择岗位。'
  if (!input.name.trim()) return '请填写员工名称。'
  if (!input.channelId.trim()) return '请选择订阅渠道。'
  return null
}

export function validateTaskForm(title: string, objective: string, acceptanceText: string): string | null {
  if (!title.trim()) return '请填写任务标题。'
  if (!objective.trim()) return '请填写固定目标原文。'
  if (splitLines(acceptanceText).length === 0) return '请至少填写一条非空验收条件。'
  return null
}

export function validateCaseCreateForm(input: {
  title: string
  managerId: string
  employeeIds: string[]
  briefName: string
  briefMarkdown: string
}): string | null {
  if (!input.title.trim()) return '请填写任务书或审计主题名称。'
  if (!input.briefName.trim() || !input.briefMarkdown.trim()) return '请先选择有效的本地 .md 任务书。'
  if (!input.managerId.trim()) return '请选择项目经理。'
  const uniqueExecs = Array.from(new Set(input.employeeIds.filter(Boolean)))
  if (uniqueExecs.includes(input.managerId)) return '项目经理不可与执行员工重叠，请分开指定。'
  return null
}

export function assignmentTask(tasks: Task[], assignment: CaseAssignment): Task | undefined {
  return tasks.find((t) => t.id === assignment.task_id)
}

export function shortVersionLabel(version: string | undefined): string {
  const raw = (version || '').trim()
  if (!raw) return '未登记'
  if (raw.length <= 16) return raw
  if (raw.startsWith('sha256:')) {
    return `版本 ${raw.slice(7, 15)}…`
  }
  return `版本 ${raw.slice(0, 8)}…`
}

export interface ParsedTaskObjective {
  summaryText: string
  hasInternalDetails: boolean
  rawObjective: string
}

/** 将内部派单上下文包与随附本地材料快照和业务目标分离，避免签收弹窗首屏混杂长文本与原文。 */
export function parseTaskObjectiveForDisplay(objective: string): ParsedTaskObjective {
  const raw = objective || ''
  const marker = '已核实的本地材料快照'
  const markerIdx = raw.indexOf(marker)
  const core = (markerIdx >= 0 ? raw.slice(0, markerIdx) : raw).trim()

  if (!core.includes('派单上下文版本：') && markerIdx < 0) {
    return {
      summaryText: core,
      hasInternalDetails: false,
      rawObjective: raw,
    }
  }

  const lines = core
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter(Boolean)

  const picked: string[] = []
  for (const line of lines) {
    if (line.startsWith('分工目标：') || line.startsWith('分工范围：')) {
      picked.push(line)
    }
  }

  const cleanSummary =
    picked.length > 0
      ? picked.join(' · ')
      : lines.filter((l) => !l.startsWith('派单上下文版本：') && !l.startsWith('按上方授权范围')).slice(0, 2).join('；')

  return {
    summaryText: cleanSummary || core,
    hasInternalDetails: markerIdx >= 0 || core.includes('派单上下文版本：'),
    rawObjective: raw,
  }
}

export interface TaskOriginInfo {
  caseId: string
  caseTitle: string
  scope?: string
  planVersion?: number
}

export function buildTaskOriginMap(cases: AuditCase[]): Record<string, TaskOriginInfo> {
  const map: Record<string, TaskOriginInfo> = {}
  for (const c of cases) {
    if (!c.plan) continue
    for (const a of c.plan.assignments) {
      map[a.task_id] = {
        caseId: c.id,
        caseTitle: c.title,
        scope: a.scope,
        planVersion: c.plan.version,
      }
    }
  }
  return map
}

/** 从任务的多条执行记录中严格按 employee_id 定位该员工自己的最近一次执行，避免混用继任者记录。 */
export function findExecutionForEmployee(
  task: Task | undefined,
  employeeId: string,
): Execution | undefined {
  if (!task || !employeeId) return undefined
  for (let i = task.executions.length - 1; i >= 0; i -= 1) {
    const exec = task.executions[i]
    if (exec?.employee_id === employeeId) {
      return exec
    }
  }
  return undefined
}

function normalizeModelSlug(slug: string): string {
  return slug
    .trim()
    .toLowerCase()
    .replace(/-(low|medium|high|xhigh)$/, '')
}

const ANTIGRAVITY_DOCUMENTED_MODELS: Record<string, string> = {
  'gemini-4-hydrogen':
    '适合快速的日常编码与维护，例如搭建脚手架、为明确的函数编写单元测试，或更新文档。',
  'gemini-4-neon':
    '适合每一步都需要深入推理的工作，例如复杂系统设计或排查细微的并发问题。',
}

export function resolveChannelModelInfo(
  channel: Channel | undefined,
  selectedModel?: string,
  inspectedModel?: ChannelModelInfo | null,
): ChannelModelInfo | undefined {
  const target = (selectedModel || '').trim()
  if (
    inspectedModel &&
    inspectedModel.status !== 'unknown' &&
    inspectedModel.description &&
    (!target || normalizeModelSlug(inspectedModel.slug) === normalizeModelSlug(target))
  ) {
    return inspectedModel
  }

  const catalog = channel?.model_catalog ?? []
  if (target) {
    const exact = catalog.find(
      (item) => item.slug === target && item.status !== 'unknown' && Boolean(item.description),
    )
    if (exact) return exact
    const baseTarget = normalizeModelSlug(target)
    const normalizedMatch = catalog.find(
      (item) =>
        normalizeModelSlug(item.slug) === baseTarget &&
        item.status !== 'unknown' &&
        Boolean(item.description),
    )
    if (normalizedMatch) return normalizedMatch

    if (channel?.provider === 'antigravity') {
      const desc = ANTIGRAVITY_DOCUMENTED_MODELS[baseTarget]
      if (desc) {
        return {
          status: 'known',
          slug: target,
          description: desc,
          source: 'Google Antigravity 官方模型说明',
          source_url: 'https://antigravity.google/docs/models#when-to-use-orchestrator',
          fetched_at: '2026-12-04',
        }
      }
    }
    return undefined
  }

  return catalog.find((item) => item.status !== 'unknown' && Boolean(item.description))
}

export function resolveModelQuotaGroup(
  provider: ProviderKind | undefined,
  model?: string,
): string | undefined {
  if (provider !== 'antigravity') return undefined
  const m = (model || '').trim().toLowerCase()
  if (!m) return undefined
  if (m.startsWith('gemini-')) return 'Gemini Models'
  if (m.startsWith('gpt-') || m.startsWith('claude-')) return 'Claude and GPT models'
  return undefined
}

export interface FilteredQuotaView {
  hasRealQuota: boolean
  expectedGroup?: string
  groupLabel?: string
  windows: ChannelQuotaWindow[]
  mismatchNotice?: string
}

export function filterQuotaForModel(
  quota: ChannelQuota | undefined,
  provider: ProviderKind | undefined,
  model?: string,
): FilteredQuotaView {
  const expectedGroup = resolveModelQuotaGroup(provider, model)
  if (
    !quota ||
    quota.estimated ||
    quota.status === 'unknown' ||
    (!quota.remaining && !quota.group && !(quota.windows && quota.windows.length > 0) && !quota.status)
  ) {
    return { hasRealQuota: false, expectedGroup, windows: [] }
  }

  const rawWindows = quota.windows ?? []
  const normalizeGroup = (g?: string) => (g || '').trim().toLowerCase()
  const expectedNorm = normalizeGroup(expectedGroup)

  if (rawWindows.length === 0) {
    if (expectedGroup && quota.group && normalizeGroup(quota.group) !== expectedNorm) {
      return {
        hasRealQuota: false,
        expectedGroup,
        windows: [],
        mismatchNotice: `所选型号属于「${expectedGroup}」额度池，当前已采样数据为「${quota.group}」`,
      }
    }
    return {
      hasRealQuota: true,
      expectedGroup,
      groupLabel: quota.group || expectedGroup,
      windows: [],
    }
  }

  const matched = expectedGroup
    ? rawWindows.filter((w) => {
        if (w.group) return normalizeGroup(w.group) === expectedNorm
        if (quota.group) return normalizeGroup(quota.group) === expectedNorm
        return false
      })
    : rawWindows

  if (expectedGroup && matched.length === 0) {
    return {
      hasRealQuota: false,
      expectedGroup,
      windows: [],
      mismatchNotice: `所选型号属于「${expectedGroup}」额度池，暂未读取到该额度池实测窗口`,
    }
  }

  const singleGroup =
    expectedGroup ||
    quota.group ||
    (matched.every((w) => w.group && w.group === matched[0]?.group) ? matched[0]?.group : undefined)

  return {
    hasRealQuota: true,
    expectedGroup,
    groupLabel: singleGroup,
    windows: matched,
  }
}

import type { QuotaWindowItem } from '@/components'

export function isCasePollingNeeded(auditCase: AuditCase | null): boolean {
  if (!auditCase) return false
  if (auditCase.state === 'manager_running') return true
  const lastTurn = auditCase.turns.at(-1)
  return Boolean(lastTurn && ['starting', 'running', 'queued'].includes(lastTurn.execution.state))
}

export type TeamSelection =
  | { kind: 'project' }
  | { kind: 'channel'; id: string; model?: string }
  | { kind: 'position'; id: string }
  | { kind: 'member'; id: string; model?: string }

export interface EmployeeDraft {
  positionId: string
  name: string
  channelId: string
  model: string
  effort: string
  instructions: string
  enabled: boolean
}

export type OrgEditMode =
  | { kind: 'create-position' }
  | { kind: 'create-member'; positionId?: string }
  | { kind: 'edit-member'; memberId: string }
  | null

export interface QuotaDisplayData {
  items: QuotaWindowItem[]
  groupLabel?: string
  sampledAt?: string
  source?: string
  mismatchNotice?: string
  emptyMessage: string
}

export function buildQuotaDisplay(
  channel: Channel | undefined,
  selectedModel?: string,
): QuotaDisplayData {
  if (!channel) {
    return {
      items: [],
      emptyMessage: '当前尚无执行渠道（未知）',
    }
  }
  const filtered = filterQuotaForModel(channel.quota, channel.provider, selectedModel)
  if (filtered.mismatchNotice) {
    return {
      items: [],
      mismatchNotice: filtered.mismatchNotice,
      emptyMessage: `${channel.name}：${filtered.mismatchNotice}`,
    }
  }
  if (!filtered.hasRealQuota || !channel.quota) {
    return {
      items: [],
      emptyMessage: `${channel.name}：未知（尚未取得可归属的本机实测额度样本）`,
    }
  }

  const quota = channel.quota
  const hideGroupPrefix = Boolean(filtered.groupLabel)

  const items: QuotaWindowItem[] =
    filtered.windows.length > 0
      ? filtered.windows.map((w, idx) => {
          const pct =
            typeof w.remaining_fraction === 'number'
              ? Math.max(0, Math.min(100, Math.round(w.remaining_fraction * 100)))
              : undefined
          const rawLabel = w.label || w.window || '额度时窗'
          const cleanLabel =
            hideGroupPrefix && w.group && rawLabel.startsWith(`${w.group} · `)
              ? rawLabel.slice(w.group.length + 3)
              : !hideGroupPrefix && w.group && !rawLabel.startsWith(w.group)
                ? `${w.group} · ${rawLabel}`
                : rawLabel
          const formattedReset = w.reset_time
            ? formatReferenceDate(w.reset_time)
            : undefined
          return {
            id: `${w.group || ''}-${w.window || w.label}-${idx}`,
            label: cleanLabel,
            remainingPercent: pct,
            valueText: pct !== undefined ? `剩余 ${pct}%` : w.remaining || '已知',
            resetText: formattedReset ? `重置：${formattedReset}` : undefined,
            tone: 'auto',
          }
        })
      : quota.remaining || quota.status
        ? [
            {
              id: 'quota-summary',
              label: filtered.groupLabel || channel.name,
              valueText: quota.remaining || quota.status || '未知',
              tone: 'neutral',
            },
          ]
        : []

  const formattedSampled = quota.sampled_at
    ? formatReferenceDate(quota.sampled_at)
    : undefined

  return {
    items,
    groupLabel: filtered.groupLabel,
    sampledAt: formattedSampled,
    source: quota.source,
    emptyMessage: `${channel.name}：未知（尚未取得可归属的本机实测额度样本）`,
  }
}

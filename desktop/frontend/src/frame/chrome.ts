/**
 * 页眉 / 页脚的数据口径（纯函数）。输入是只读项目投影，不发请求、不写数据。
 * 时间统一用 @/app/time：本机时区，常态到分（跨日带日期），同组同分钟才到秒，详情给秒与时区和原始记录。
 */
import { formatEventTime, formatEventTimeDetail, formatEventTimeRaw, sameMinute } from '@/app/time'

export type SnapEmployeeGroup = 'management' | 'execution'

const FRAME_WINDOW_LABELS: Record<string, string> = {
  five_hour: '5 小时',
  '5h': '5 小时',
  seven_day: '7 天',
  '7d': '7 天',
  agy_gemini_five_hour: 'Gemini · 5 小时',
  agy_gemini_weekly: 'Gemini · 7 天',
  agy_gemini_argon_weekly: 'Gemini Argon · 7 天',
  agy_third_party_five_hour: 'Claude/GPT · 5 小时',
  agy_third_party_weekly: 'Claude/GPT · 7 天',
}

const FRAME_SOURCE_LABELS: Record<string, string> = {
  web: '网页',
  'agy-usage': 'agy --print /usage',
  'claude-usage': 'claude /usage 缓存',
  'app-server': '官方 CLI',
  rollout: '会话日志',
  'stream-json': '会话日志',
}

function frameWindowLabel(windowKey?: string | null, label?: string | null): string {
  const normalized = (windowKey ?? '').trim().toLowerCase()
  if (normalized in FRAME_WINDOW_LABELS) return FRAME_WINDOW_LABELS[normalized]
  const trimmed = (label ?? '').trim()
  return trimmed || '额度窗口'
}

/** 与经理的一轮沟通：at 为经理回复落盘的事件时间；失败轮没有时间 */
export interface SnapTurn {
  id: string
  action: string
  text: string
  reply?: string | null
  questions?: string[]
  failed: boolean
  at?: string | null
  recordedAt?: string | null
  seq?: number | null
}

export interface SnapAssignment {
  employeeId: string
  taskId: string
  title: string
  scope: string
  inputFiles?: string[]
  /** 派单随附材料的快照版本（sha256 前 12 位） */
  sources?: { path: string; version: string }[]
  digest?: string
}

export interface SnapPlan {
  version: number
  trigger: string
  objective: string
  constraints: string[]
  acceptance: string[]
  assignments: SnapAssignment[]
}

export interface SnapCase {
  id: string
  title: string
  state: string
  /** 最后一轮经理执行：是否已有回复 / 澄清问题、是否失败、经理交付时间 */
  lastTurn: { replied: boolean; failed: boolean; at?: string | null } | null
  planVersion: number | null
  /** 方案中各分工对应的任务 */
  assignmentTaskIds: string[]
  binding?: { kind: 'team'; team_id: string } | { kind: 'employee'; employee_id: string }
  teamId?: string
  teamName?: string
  managerId?: string
  employeeIds?: string[]
  brief?: { name: string; bytes: number; markdown: string }
  turns?: SnapTurn[]
  plan?: SnapPlan | null
  /** 任务书创建 / 最后变更时间（UTC）；旧数据为 null */
  createdAt?: string | null
  updatedAt?: string | null
}

/** 一次执行（交付版本）。时间只取各自事件：领取、交付、核验；缺失即不显示 */
export interface SnapExecution {
  id: string
  ordinal: number
  employeeId?: string
  employee?: string | null
  channelId?: string | null
  model?: string | null
  state: string
  error?: string | null
  claim?: { state: string; planVersion?: number | null; at?: string | null; seq?: number | null; digest?: string | null } | null
  delivery?: { at?: string | null; recordedAt?: string | null; seq?: number | null } | null
  review?: { outcome: string; note: string; at?: string | null; seq?: number | null } | null
  artifactVersion?: string | null
}

export interface SnapTask {
  id: string
  title: string
  state: string
  binding?: { kind: 'team'; team_id: string; case_id: string } | { kind: 'employee'; employee_id: string }
  caseTitle?: string | null
  latest: {
    id: string
    ordinal: number
    state: string
    employee?: string | null
    channelId?: string | null
    model?: string | null
    deliveredAt?: string | null
  } | null
  caseId?: string | null
  caseVersion?: number | null
  objective?: string
  acceptance?: string[]
  executions?: SnapExecution[]
}

export interface SnapEmployee {
  id: string
  name: string
  positionId: string
  group?: SnapEmployeeGroup
  channelId: string
  model?: string | null
  duty?: string
  enabled: boolean
}

export interface SnapMaterial {
  path: string
  version: string
  bytes: number
  text?: string
}

export interface SnapQuotaWindow {
  group?: string
  label?: string
  window?: string
  remaining?: string
  remaining_fraction?: number
  reset_time?: string
}

export interface SnapChannel {
  id: string
  name: string
  provider?: string
  enabled?: boolean
  /** 员工未设模型时渠道实际使用的默认模型；未知则缺省 */
  defaultModel?: string
  quota?: {
    status?: string
    sampled_at?: string
    estimated?: boolean
    source?: string
    group?: string
    windows?: SnapQuotaWindow[]
  }
}

export interface SnapProject {
  id: string
  name: string
  cases: SnapCase[]
  tasks: SnapTask[]
  channels: SnapChannel[]
  /** 项目目录名（不含本机路径） */
  directory?: string
  positions?: { id: string; name: string; prompt?: string; group?: SnapEmployeeGroup; archived?: boolean; preset?: boolean }[]
  employees?: SnapEmployee[]
  materials?: SnapMaterial[]
}

/** 数据来源：评审版用只读快照；接入宿主后用 live（最近一次成功读取与最近错误） */
export type SyncState =
  | { kind: 'snapshot'; at: string; source: string }
  | { kind: 'live'; lastOkAt?: string; error?: string }

export interface FrameChrome {
  projects: SnapProject[]
  sync: SyncState
}

// ---------------- 页眉：待我处理 ----------------

export type AgendaKind = 'reply' | 'dispatch' | 'failed' | 'review'

/** 先处理会卡住别人的（经理在等回复、方案在等派发），再处理已中断的，最后核验交付 */
export const AGENDA_ORDER: AgendaKind[] = ['reply', 'dispatch', 'failed', 'review']

export const AGENDA_META: Record<AgendaKind, { group: string; verb: string }> = {
  reply: { group: '待回复', verb: '回复' },
  dispatch: { group: '待派发', verb: '派发' },
  failed: { group: '执行失败', verb: '处理' },
  review: { group: '待签收', verb: '签收' },
}

export interface AgendaItem {
  key: string
  kind: AgendaKind
  targetType: 'case' | 'task'
  targetId: string
  title: string
  meta?: string
  at?: string | null
  atLabel?: string
  /** 任务的来源任务书标题；无来源任务书为「固定目标」；案件本身不填 */
  source?: string
  /** 待办中存在同名对象：列表必须可见地显示来源才能区分 */
  duplicate?: boolean
}

export interface AgendaGroup {
  kind: AgendaKind
  items: AgendaItem[]
}

export interface Agenda {
  groups: AgendaGroup[]
  total: number
  next?: AgendaItem
}

const RUNNING_TASK = new Set(['starting', 'running'])

export function buildAgenda(project: SnapProject | undefined): Agenda {
  if (!project) return { groups: [], total: 0 }
  const byKind: Record<AgendaKind, AgendaItem[]> = { reply: [], dispatch: [], failed: [], review: [] }

  // 方案已定稿、等待整体派发的案件：其分工任务由案件派发，不再单列
  const coveredByCase = new Set<string>()
  for (const c of project.cases) {
    if (c.state === 'ready_to_dispatch') c.assignmentTaskIds.forEach((id) => coveredByCase.add(id))
  }

  for (const c of project.cases) {
    if (c.state === 'discussing' && c.lastTurn?.replied && !c.lastTurn.failed) {
      byKind.reply.push({
        key: `case:${c.id}`,
        kind: 'reply',
        targetType: 'case',
        targetId: c.id,
        title: c.title,
        meta: '经理在等你答复',
        at: c.lastTurn.at,
        atLabel: '回复于',
      })
    } else if (c.state === 'ready_to_dispatch') {
      const n = c.assignmentTaskIds.length
      byKind.dispatch.push({
        key: `case:${c.id}`,
        kind: 'dispatch',
        targetType: 'case',
        targetId: c.id,
        title: c.title,
        meta: [c.planVersion ? `方案 v${c.planVersion}` : null, n > 0 ? `${n} 人分工` : null].filter(Boolean).join(' · ') || undefined,
      })
    }
  }

  for (const t of project.tasks) {
    const who = t.latest ? [`v${t.latest.ordinal}`, t.latest.employee].filter(Boolean).join(' · ') : undefined
    if (t.state === 'queued' && !coveredByCase.has(t.id)) {
      byKind.dispatch.push({
        key: `task:${t.id}`,
        kind: 'dispatch',
        targetType: 'task',
        targetId: t.id,
        title: t.title,
        meta: t.caseTitle ? undefined : '固定目标 · 尚未指派',
        source: t.caseTitle || undefined,
      })
    } else if (t.state === 'failed') {
      byKind.failed.push({
        key: `task:${t.id}`,
        kind: 'failed',
        targetType: 'task',
        targetId: t.id,
        title: t.title,
        meta: who,
        source: t.caseTitle || '固定目标',
      })
    } else if (t.state === 'awaiting_review') {
      byKind.review.push({
        key: `task:${t.id}`,
        kind: 'review',
        targetType: 'task',
        targetId: t.id,
        title: t.title,
        meta: who,
        at: t.latest?.deliveredAt,
        atLabel: '交付于',
        source: t.caseTitle || '固定目标',
      })
    }
  }

  // 同名对象（跨分组也算）必须显示来源
  const titleCount = new Map<string, number>()
  for (const kind of AGENDA_ORDER) for (const item of byKind[kind]) titleCount.set(item.title, (titleCount.get(item.title) ?? 0) + 1)
  for (const kind of AGENDA_ORDER) for (const item of byKind[kind]) if ((titleCount.get(item.title) ?? 0) > 1) item.duplicate = true

  const groups = AGENDA_ORDER.filter((k) => byKind[k].length > 0).map((kind) => ({ kind, items: byKind[kind] }))
  const total = groups.reduce((n, g) => n + g.items.length, 0)
  return { groups, total, next: groups[0]?.items[0] }
}

/** 来源的可读写法：任务书写「来自「…」」，无任务书写「固定目标」 */
export function sourceText(item: AgendaItem): string | undefined {
  if (!item.source) return undefined
  return item.source === '固定目标' ? '固定目标' : `来自「${item.source}」`
}

/** 选中反馈：动作 + 对象 + 来源，一行说清实际选中了谁 */
export function selectionText(item: AgendaItem): string {
  const src = sourceText(item)
  return `${AGENDA_META[item.kind].verb}「${item.title}」${src ? ` · ${src}` : ''}`
}

/** 列表内时间：同组里与其他项落在同一分钟才显示到秒 */
export function itemTime(item: AgendaItem, group: AgendaGroup, now: Date): string | null {
  if (!item.at) return null
  const clash = group.items.some((other) => other !== item && sameMinute(other.at, item.at))
  const text = formatEventTime(item.at, { precision: clash ? 'second' : 'minute', now })
  return text && item.atLabel ? `${item.atLabel} ${text}` : text
}

// ---------------- 页脚：参考读数 ----------------

export type ReadingTone = 'neutral' | 'warning' | 'danger'

export interface FooterReading {
  id: 'sync' | 'running' | 'quota'
  short: string
  tone: ReadingTone
  /** 展开后的标题与明细（来源、精确时间、原始记录） */
  title: string
  details: { label: string; value: string }[]
}

function syncReading(sync: SyncState, now: Date): FooterReading | null {
  if (sync.kind === 'snapshot') {
    return {
      id: 'sync',
      short: `只读快照 · ${formatEventTime(sync.at, { now }) ?? '时间未知'}`,
      tone: 'neutral',
      title: '数据来源',
      details: [
        { label: '来源', value: sync.source },
        { label: '采样时刻', value: formatEventTimeDetail(sync.at) ?? '未记录' },
        { label: '原始记录', value: formatEventTimeRaw(sync.at) ?? '未记录' },
        { label: '说明', value: '评审版不连接本机控制库，不会自动更新。' },
      ],
    }
  }
  const okShort = sync.lastOkAt ? formatEventTime(sync.lastOkAt, { now }) : null
  const okDetail = sync.lastOkAt ? formatEventTimeDetail(sync.lastOkAt) : null
  if (sync.error) {
    return {
      id: 'sync',
      short: okShort ? `同步失败 · 上次成功 ${okShort}` : '同步失败 · 尚未成功读取',
      tone: 'danger',
      title: '同步状态',
      details: [
        { label: '错误', value: sync.error },
        { label: '上次成功', value: okDetail ?? '尚未成功读取' },
      ],
    }
  }
  if (!okShort) return null
  return {
    id: 'sync',
    short: `已同步 · ${okShort}`,
    tone: 'neutral',
    title: '同步状态',
    details: [{ label: '最近成功读取', value: okDetail ?? okShort }],
  }
}

function runningReading(project: SnapProject): FooterReading | null {
  const tasks = project.tasks.filter((t) => RUNNING_TASK.has(t.state)).length
  const managers = project.cases.filter((c) => c.state === 'manager_running').length
  const n = tasks + managers
  if (n === 0) return null
  return {
    id: 'running',
    short: `运行中 ${n}`,
    tone: 'neutral',
    title: '正在运行',
    details: [
      ...(tasks > 0 ? [{ label: '员工执行', value: `${tasks} 项` }] : []),
      ...(managers > 0 ? [{ label: '经理回复', value: `${managers} 项` }] : []),
    ],
  }
}

type QuotaStatus = 'measured' | 'failed' | 'stale' | 'estimated' | 'unsampled'

interface ChannelQuotaView {
  channel: SnapChannel
  status: QuotaStatus
  windows: { label: string; pct: number; reset?: string }[]
}

const QUOTA_STATUS_TEXT: Record<Exclude<QuotaStatus, 'measured'>, string> = {
  failed: '读取失败',
  stale: '已过重置时间，需重新采样',
  estimated: '只有估算值，不显示',
  unsampled: '未采样',
}

const QUOTA_SHORT: Record<Exclude<QuotaStatus, 'measured'>, string> = {
  failed: '额度读取失败',
  stale: '额度已过期',
  estimated: '额度仅有估算',
  unsampled: '额度未采样',
}

export function channelQuota(channel: SnapChannel, now: Date): ChannelQuotaView {
  const q = channel.quota
  const status = q?.status?.toLowerCase() ?? ''
  if (!q || status === '' || status === 'unknown') return { channel, status: 'unsampled', windows: [] }
  if (status.includes('fail') || status.includes('error')) return { channel, status: 'failed', windows: [] }
  if (q.estimated) return { channel, status: 'estimated', windows: [] }
  const numeric = (q.windows ?? []).filter(
    (w) => typeof w.remaining_fraction === 'number' && Number.isFinite(w.remaining_fraction),
  )
  if (numeric.length === 0) return { channel, status: 'unsampled', windows: [] }
  const live = numeric.filter((w) => {
    const reset = w.reset_time ? Date.parse(w.reset_time) : NaN
    return Number.isNaN(reset) || reset > now.getTime()
  })
  if (live.length === 0) return { channel, status: 'stale', windows: [] }
  return {
    channel,
    status: 'measured',
    windows: live.map((w) => ({
      label: frameWindowLabel(w.window, w.label),
      pct: Math.max(0, Math.min(100, Math.round((w.remaining_fraction as number) * 100))),
      reset: w.reset_time ? (formatEventTime(w.reset_time, { now }) ?? undefined) : undefined,
    })),
  }
}

/** 单个渠道的额度说明（右栏用）：与页脚同一口径 */
export function channelQuotaText(channel: SnapChannel, now: Date): string {
  const v = channelQuota(channel, now)
  if (v.status !== 'measured') return QUOTA_STATUS_TEXT[v.status]
  return v.windows.map((w) => `${w.label} 剩余 ${w.pct}%${w.reset ? `（重置 ${w.reset}）` : ''}`).join('；')
}

const SHORT_PRIORITY: Exclude<QuotaStatus, 'measured'>[] = ['failed', 'stale', 'estimated', 'unsampled']

function quotaReading(project: SnapProject, now: Date): FooterReading | null {
  if (project.channels.length === 0) return null
  const views = project.channels.map((c) => channelQuota(c, now))
  let tightest: { view: ChannelQuotaView; label: string; pct: number } | null = null
  for (const view of views) {
    for (const w of view.windows) {
      if (!tightest || w.pct < tightest.pct) tightest = { view, label: w.label, pct: w.pct }
    }
  }
  const details = views.map((v) => {
    if (v.status !== 'measured') return { label: v.channel.name, value: QUOTA_STATUS_TEXT[v.status] }
    const parts = v.windows.map((w) => `${w.label} 剩余 ${w.pct}%${w.reset ? `（重置 ${w.reset}）` : ''}`)
    const sampled = v.channel.quota?.sampled_at ? formatEventTimeDetail(v.channel.quota.sampled_at) : null
    const source = v.channel.quota?.source
    return {
      label: v.channel.name,
      value: [parts.join('；'), sampled ? `采样 ${sampled}` : null, source ? `来源 ${FRAME_SOURCE_LABELS[source] ?? source}` : null].filter(Boolean).join(' · '),
    }
  })
  if (tightest) {
    return {
      id: 'quota',
      short: `${tightest.view.channel.name} · ${tightest.label} 剩余 ${tightest.pct}%`,
      tone: tightest.pct <= 20 ? 'danger' : tightest.pct <= 40 ? 'warning' : 'neutral',
      title: '渠道额度',
      details,
    }
  }
  const worst = SHORT_PRIORITY.find((s) => views.some((v) => v.status === s)) ?? 'unsampled'
  return {
    id: 'quota',
    short: QUOTA_SHORT[worst],
    tone: worst === 'failed' || worst === 'stale' ? 'warning' : 'neutral',
    title: '渠道额度',
    details,
  }
}

export function buildFooter(chrome: FrameChrome, project: SnapProject | undefined, now: Date): FooterReading[] {
  const out: FooterReading[] = []
  const sync = syncReading(chrome.sync, now)
  if (sync) out.push(sync)
  if (project) {
    const running = runningReading(project)
    if (running) out.push(running)
    const quota = quotaReading(project, now)
    if (quota) out.push(quota)
  }
  return out
}

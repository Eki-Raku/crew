/**
 * 顶栏待办（jumps）与底部状态栏（statusbar）适配器。依据：advisory-input/三稿细则.md 第一、二节。
 * 纯函数：只读调用方传入的真实投影，不发请求、不造数；计数为 0 / 无数据的项直接省略。
 * 结构类型：可直接传 features/types 的 ProjectSnapshot.cases / tasks / Channel。
 */
import { formatEventTime } from '../time'
import type { HeaderJump, StatusReading } from './types'

export interface ChromeCase {
  id: string
  title: string
  state: string
}

export interface ChromeTask {
  id: string
  title: string
  state: string
}

export interface ChromeQuotaWindow {
  group?: string
  label: string
  window?: string
  remaining_fraction?: number
}

export interface ChromeQuotaSample {
  /** 渠道显示名，如「Antigravity 订阅」 */
  channelName: string
  quota?: {
    status?: string
    estimated?: boolean
    group?: string
    sampled_at?: string
    source?: string
    windows?: ChromeQuotaWindow[]
  }
}

export interface ProjectChromeInput {
  /** project.read 的 cases（id/title/state），保持后端顺序 */
  cases: readonly ChromeCase[]
  /** project.read 的 tasks（id/title/state），保持后端顺序 */
  tasks: readonly ChromeTask[]
  /** 最近一次 readProject 成功时的本机时间（new Date().toISOString()）；从未成功为 undefined */
  lastSyncOkAt?: string
  /** 最近一次 readProject 失败的消息；成功后须清空 */
  syncError?: string
  /** 可选：已确定可归属的渠道额度样本（调用方负责只传选中/当前渠道） */
  quota?: ChromeQuotaSample
  /** 跳到经理页并选中该案件 */
  onOpenCase: (caseId: string, reason: 'reply' | 'dispatch') => void
  /** 跳到交付页并选中该任务（调用方需把任务筛选重置为 all，保证目标可见） */
  onOpenTask: (taskId: string, reason: 'review' | 'failed') => void
}

export interface ProjectChrome {
  jumps: HeaderJump[]
  statusbar: StatusReading[]
  /** 左栏徽标：需用户处理的数量（经理页 = 待回复 + 待派发；交付页 = 待签收 + 失败） */
  navBadges: { case: number; delivery: number }
}

const RUNNING_TASK_STATES = new Set(['starting', 'running'])

function firstWhere<T extends { state: string }>(list: readonly T[], state: string): { first?: T; count: number } {
  let first: T | undefined
  let count = 0
  for (const item of list) {
    if (item.state !== state) continue
    count += 1
    if (!first) first = item
  }
  return { first, count }
}

export function buildProjectJumps(input: ProjectChromeInput): HeaderJump[] {
  const jumps: HeaderJump[] = []
  const reply = firstWhere(input.cases, 'discussing')
  const dispatch = firstWhere(input.cases, 'ready_to_dispatch')
  const review = firstWhere(input.tasks, 'awaiting_review')
  const failed = firstWhere(input.tasks, 'failed')

  if (reply.first) {
    const target = reply.first
    jumps.push({ id: 'reply', label: '待回复', count: reply.count, tone: 'accent', title: `下一个：${target.title}`, onSelect: () => input.onOpenCase(target.id, 'reply') })
  }
  if (dispatch.first) {
    const target = dispatch.first
    jumps.push({ id: 'dispatch', label: '待派发', count: dispatch.count, tone: 'accent', title: `下一个：${target.title}`, onSelect: () => input.onOpenCase(target.id, 'dispatch') })
  }
  if (review.first) {
    const target = review.first
    jumps.push({ id: 'review', label: '待签收', count: review.count, tone: 'warning', title: `下一个：${target.title}`, onSelect: () => input.onOpenTask(target.id, 'review') })
  }
  if (failed.first) {
    const target = failed.first
    jumps.push({ id: 'failed', label: '失败', count: failed.count, tone: 'danger', title: `下一个：${target.title}`, onSelect: () => input.onOpenTask(target.id, 'failed') })
  }
  return jumps
}

/** 项目内运行数量：任务 starting/running + 案件 manager_running。口径固定，不含已交付或待签收。 */
export function countRunning(input: Pick<ProjectChromeInput, 'cases' | 'tasks'>): number {
  let n = 0
  for (const t of input.tasks) if (RUNNING_TASK_STATES.has(t.state)) n += 1
  for (const c of input.cases) if (c.state === 'manager_running') n += 1
  return n
}

function syncReading(input: ProjectChromeInput): StatusReading | null {
  const okAt = input.lastSyncOkAt ? formatEventTime(input.lastSyncOkAt, { precision: 'second' }) : null
  if (input.syncError) {
    return {
      id: 'sync',
      label: '同步',
      value: okAt ? `失败 · 上次成功 ${okAt}` : '失败 · 尚未成功读取',
      tone: 'danger',
      title: input.syncError,
    }
  }
  if (!okAt) return null
  return { id: 'sync', label: '同步', value: '已同步', tone: 'success', title: `最近成功读取 ${okAt}（本机时钟）` }
}

function quotaReading(sample?: ChromeQuotaSample): StatusReading | null {
  const quota = sample?.quota
  if (!sample || !quota || quota.estimated || !quota.status || quota.status === 'unknown') return null
  let tightest: { win: ChromeQuotaWindow; pct: number } | null = null
  for (const win of quota.windows ?? []) {
    const f = win.remaining_fraction
    if (typeof f !== 'number' || !Number.isFinite(f)) continue
    const pct = Math.max(0, Math.min(100, Math.round(f * 100)))
    if (!tightest || pct < tightest.pct) tightest = { win, pct }
  }
  if (!tightest) return null
  const group = tightest.win.group || quota.group
  const rawLabel = tightest.win.label || tightest.win.window || '额度窗口'
  const label = group && !rawLabel.startsWith(group) ? `${group} · ${rawLabel}` : rawLabel
  const sampled = quota.sampled_at ? formatEventTime(quota.sampled_at, { precision: 'minute' }) : null
  const titleParts = [sample.channelName, sampled ? `采样 ${sampled}` : null, quota.source ? `来源 ${quota.source}` : null]
  return {
    id: 'quota',
    label,
    value: `剩余 ${tightest.pct}%`,
    tone: tightest.pct <= 20 ? 'danger' : tightest.pct <= 40 ? 'warning' : undefined,
    title: titleParts.filter(Boolean).join(' · '),
  }
}

export function buildProjectStatusbar(input: ProjectChromeInput): StatusReading[] {
  const items: StatusReading[] = []
  const sync = syncReading(input)
  if (sync) items.push(sync)
  const running = countRunning(input)
  if (running > 0) items.push({ id: 'running', label: '执行中', value: String(running), title: '运行中的任务与经理回复，退出前可参考' })
  const quota = quotaReading(input.quota)
  if (quota) items.push(quota)
  return items
}

export function buildProjectChrome(input: ProjectChromeInput): ProjectChrome {
  let reply = 0
  let dispatch = 0
  for (const c of input.cases) {
    if (c.state === 'discussing') reply += 1
    else if (c.state === 'ready_to_dispatch') dispatch += 1
  }
  let review = 0
  let failed = 0
  for (const t of input.tasks) {
    if (t.state === 'awaiting_review') review += 1
    else if (t.state === 'failed') failed += 1
  }
  return {
    jumps: buildProjectJumps(input),
    statusbar: buildProjectStatusbar(input),
    navBadges: { case: reply + dispatch, delivery: review + failed },
  }
}

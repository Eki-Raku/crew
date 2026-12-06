import { resolveChannelMarkKind } from '../ui/icons'
import type { QuotaReading, QuotaSampleState, QuotaStatusResult } from './types'

export const QUOTA_ERROR_LABELS: Record<string, string> = {
  auth_expired: '登录已过期',
  request_failed: '请求失败',
  parse_failed: '返回格式变化',
  not_signed_in: '没有可用的登录凭据，未采样',
  cli_missing: '未找到命令行',
  rate_limited: '请求过于频繁',
  tos_blocked: '厂商拒绝·已自动关闭',
  disabled: '已关闭',
  keychain_denied: '钥匙串访问被拒绝，可在系统弹窗中重新允许',
  credential_incomplete: '登录信息缺少网页读取所需字段',
}

export const QUOTA_SOURCE_LABELS: Record<string, string> = {
  web: '网页',
  'agy-usage': 'agy --print /usage',
  'claude-usage': 'claude /usage 缓存',
  'app-server': '官方 CLI',
  rollout: '会话日志',
  'stream-json': '会话日志',
}

export function quotaSourceLabel(source?: string | null): string | null {
  if (!source) return null
  return QUOTA_SOURCE_LABELS[source] ?? source
}

export interface ChannelSampleSummary {
  latestSuccessAt: string | null
  latestSuccessSource: string | null
  latestSuccessText: string
  activeErrorCode: string | null
  activeErrorText: string | null
  webUnavailableNote: string | null
}

export function formatWebUnavailableNote(sourceLabel: string): string {
  return `网页读取不可用：未找到可用于网页读取的登录信息，当前通过 ${sourceLabel} 读取`
}

/** 从 channel_sample_state 汇总最近成功（含来源）、有效错误（过滤过期错误）与网页不可用回退提示 */
export function resolveChannelSampleSummary(
  sampleStates: QuotaSampleState[],
  channel?: { id?: string; provider?: string },
): ChannelSampleSummary {
  const isAntigravity = resolveChannelMarkKind(channel?.id, channel?.provider) === 'antigravity'

  const latestSuccessState = sampleStates
    .filter((s) => Boolean(s.last_success_at) && Number.isFinite(Date.parse(s.last_success_at!)))
    .sort((a, b) => Date.parse(b.last_success_at!) - Date.parse(a.last_success_at!))[0]

  const latestSuccessAt = latestSuccessState?.last_success_at ?? null
  const latestSuccessMs = latestSuccessAt ? Date.parse(latestSuccessAt) : null
  const latestSuccessSource = latestSuccessState?.source ?? null
  const sourceLabel = quotaSourceLabel(latestSuccessSource)
  const latestSuccessText = latestSuccessAt
    ? sourceLabel
      ? `${formatQuotaLocalDateTime(latestSuccessAt)} · ${sourceLabel}`
      : formatQuotaLocalDateTime(latestSuccessAt)
    : '未知'

  const webState = isAntigravity ? undefined : sampleStates.find((s) => s.source === 'web')
  const webErrMs = webState?.last_error_at ? Date.parse(webState.last_error_at) : NaN
  const webOkMs = webState?.last_success_at ? Date.parse(webState.last_success_at) : NaN
  const webErrorIsActive =
    Boolean(webState?.last_error_code) &&
    (!Number.isFinite(webOkMs) || (Number.isFinite(webErrMs) && webErrMs > webOkMs))

  const latestNonWebSuccessState = sampleStates
    .filter(
      (s) =>
        s.source !== 'web' &&
        Boolean(s.last_success_at) &&
        Number.isFinite(Date.parse(s.last_success_at!)),
    )
    .sort((a, b) => Date.parse(b.last_success_at!) - Date.parse(a.last_success_at!))[0]

  const hasFallbackSuccess =
    Boolean(latestNonWebSuccessState) &&
    (!Number.isFinite(webErrMs) || Date.parse(latestNonWebSuccessState.last_success_at!) >= webErrMs)

  const isWebFallbackCode =
    webState?.last_error_code === 'not_signed_in' ||
    webState?.last_error_code === 'credential_incomplete'
  const showWebUnavailableNote = !isAntigravity && webErrorIsActive && isWebFallbackCode && hasFallbackSuccess
  const fallbackSourceLabel = latestNonWebSuccessState
    ? (quotaSourceLabel(latestNonWebSuccessState.source) ?? latestNonWebSuccessState.source)
    : null

  const activeErrorState = sampleStates
    .filter((s) => {
      if (!s.last_error_code) return false
      if (isAntigravity && s.source === 'web') return false
      if (showWebUnavailableNote && s.source === 'web') return false
      const errMs = s.last_error_at ? Date.parse(s.last_error_at) : NaN
      const ownOkMs = s.last_success_at ? Date.parse(s.last_success_at) : NaN
      if (Number.isFinite(errMs)) {
        const laterThanOwnSuccess = !Number.isFinite(ownOkMs) || errMs > ownOkMs
        const strictlyNewerThanAllSuccess = latestSuccessMs === null || errMs > latestSuccessMs
        return laterThanOwnSuccess && strictlyNewerThanAllSuccess
      }
      return !Number.isFinite(ownOkMs) && latestSuccessMs === null
    })
    .sort((a, b) => Date.parse(b.last_error_at ?? '') - Date.parse(a.last_error_at ?? ''))[0]

  const activeErrorCode = activeErrorState?.last_error_code ?? null
  const activeErrorText = quotaErrorLabel(activeErrorCode)

  return {
    latestSuccessAt,
    latestSuccessSource,
    latestSuccessText,
    activeErrorCode,
    activeErrorText,
    webUnavailableNote:
      showWebUnavailableNote && fallbackSourceLabel ? formatWebUnavailableNote(fallbackSourceLabel) : null,
  }
}

export function quotaErrorLabel(code?: string | null): string | null {
  if (!code) return null
  return QUOTA_ERROR_LABELS[code] ?? code
}

export function physicalChannelId(projectId: string, channelId: string): string {
  if (channelId.includes(':')) return channelId
  return `${projectId}:${channelId}`
}

const KNOWN_WINDOW_LABELS: Record<string, string> = {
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

const KNOWN_WINDOW_ORDER: Record<string, number> = {
  five_hour: 0,
  '5h': 0,
  seven_day: 1,
  '7d': 1,
  agy_gemini_five_hour: 2,
  agy_gemini_weekly: 3,
  agy_gemini_argon_weekly: 4,
  agy_third_party_five_hour: 5,
  agy_third_party_weekly: 6,
}

export function quotaWindowOrder(windowKey?: string | null): number {
  const normalized = (windowKey ?? '').trim().toLowerCase()
  return normalized in KNOWN_WINDOW_ORDER ? KNOWN_WINDOW_ORDER[normalized] : 99
}

export function quotaWindowLabel(windowKey?: string | null, label?: string | null): string {
  const normalized = (windowKey ?? '').trim().toLowerCase()
  if (normalized in KNOWN_WINDOW_LABELS) return KNOWN_WINDOW_LABELS[normalized]
  const trimmedLabel = (label ?? '').trim()
  if (trimmedLabel) return `其它 · ${trimmedLabel}`
  return '其它'
}

export function selectLowestQuotaReading(readings: QuotaReading[]): QuotaReading | null {
  let lowest: QuotaReading | null = null
  for (const r of readings) {
    if (typeof r.remaining_fraction !== 'number' || !Number.isFinite(r.remaining_fraction)) continue
    if (!lowest || r.remaining_fraction < lowest.remaining_fraction) {
      lowest = r
    }
  }
  return lowest
}

export function quotaStaleMinutes(sampledAt: string | null | undefined, now: Date): number | null {
  if (!sampledAt) return null
  const ms = Date.parse(sampledAt)
  if (!Number.isFinite(ms)) return null
  const diffMs = now.getTime() - ms
  if (diffMs <= 30 * 60 * 1000) return null
  return Math.floor(diffMs / 60_000)
}

export function formatQuotaResetShort(resetTime: string | null | undefined): string | null {
  if (!resetTime) return null
  const ms = Date.parse(resetTime)
  if (!Number.isFinite(ms)) return null
  const d = new Date(ms)
  const month = String(d.getMonth() + 1).padStart(2, '0')
  const day = String(d.getDate()).padStart(2, '0')
  const hour = String(d.getHours()).padStart(2, '0')
  const minute = String(d.getMinutes()).padStart(2, '0')
  return `${month}-${day} ${hour}:${minute}`
}

export function formatQuotaLocalDateTime(iso: string | null | undefined): string {
  if (!iso) return '未知'
  const ms = Date.parse(iso)
  if (!Number.isFinite(ms)) return '未知'
  const d = new Date(ms)
  const month = String(d.getMonth() + 1).padStart(2, '0')
  const day = String(d.getDate()).padStart(2, '0')
  const hour = String(d.getHours()).padStart(2, '0')
  const minute = String(d.getMinutes()).padStart(2, '0')
  return `${month}-${day} ${hour}:${minute}`
}

export interface QuotaHistoryPoint {
  x: number
  y: number
  label: string
  sampled_at: string
  reset_time: string | null
}

export interface QuotaHistorySeries {
  windowKey: string
  windowLabel: string
  color: string
  segments: QuotaHistoryPoint[][]
}

const WINDOW_COLORS = [
  'var(--ui-chart-1)',
  'var(--ui-chart-2)',
  'var(--ui-chart-3)',
  'var(--ui-chart-4)',
  'var(--ui-chart-5)',
  'var(--ui-chart-6)',
]

const TWO_HOURS_MS = 2 * 60 * 60 * 1000

export function buildQuotaHistorySeries(readings: QuotaReading[]): QuotaHistorySeries[] {
  const byWindow = new Map<string, QuotaReading[]>()
  for (const r of readings) {
    if (typeof r.remaining_fraction !== 'number' || !Number.isFinite(r.remaining_fraction)) continue
    const ms = Date.parse(r.sampled_at)
    if (!Number.isFinite(ms)) continue
    const key = r.window || r.label || 'other'
    const list = byWindow.get(key)
    if (list) list.push(r)
    else byWindow.set(key, [r])
  }

  const sortedKeys = Array.from(byWindow.keys()).sort(
    (a, b) => quotaWindowOrder(a) - quotaWindowOrder(b) || a.localeCompare(b),
  )

  return sortedKeys.map((windowKey, idx) => {
    const groupReadings = byWindow.get(windowKey) ?? []
    const sampleLabel = groupReadings.find((r) => r.label?.trim())?.label
    const windowLabel = quotaWindowLabel(windowKey, sampleLabel)
    const sorted = [...groupReadings].sort(
      (a, b) => Date.parse(a.sampled_at) - Date.parse(b.sampled_at),
    )

    const segments: QuotaHistoryPoint[][] = []
    let current: QuotaHistoryPoint[] = []

    for (const r of sorted) {
      const x = Date.parse(r.sampled_at)
      const y = Math.max(0, Math.min(100, Math.round(r.remaining_fraction * 100)))
      const point: QuotaHistoryPoint = {
        x,
        y,
        label: `${windowLabel} ${formatQuotaLocalDateTime(r.sampled_at)}: ${y}%`,
        sampled_at: r.sampled_at,
        reset_time: r.reset_time ?? null,
      }

      if (current.length > 0) {
        const prev = current[current.length - 1]
        const gapExceeded = point.x - prev.x > TWO_HOURS_MS
        const resetChanged = prev.reset_time !== point.reset_time
        const jumpedUp = point.y - prev.y >= 20
        if (gapExceeded || resetChanged || jumpedUp) {
          segments.push(current)
          current = [point]
          continue
        }
      }
      current.push(point)
    }

    if (current.length > 0) segments.push(current)

    return {
      windowKey,
      windowLabel,
      color: WINDOW_COLORS[idx % WINDOW_COLORS.length],
      segments,
    }
  })
}

export function lowestPctFromStatus(status: QuotaStatusResult | null | undefined): number | null {
  if (!status || status.readings.length === 0) return null
  const lowest = selectLowestQuotaReading(status.readings)
  if (!lowest) return null
  return Math.max(0, Math.min(100, Math.round(lowest.remaining_fraction * 100)))
}

import type { QuotaReading, QuotaStatusResult } from './types'

export const QUOTA_ERROR_LABELS: Record<string, string> = {
  auth_expired: '登录已过期',
  request_failed: '请求失败',
  parse_failed: '返回格式变化',
  not_signed_in: '未登录',
  cli_missing: '未找到命令行',
  rate_limited: '请求过于频繁',
  tos_blocked: '厂商拒绝·已自动关闭',
  disabled: '已关闭',
}

export function quotaErrorLabel(code?: string | null): string | null {
  if (!code) return null
  return QUOTA_ERROR_LABELS[code] ?? code
}

export function physicalChannelId(projectId: string, channelId: string): string {
  if (channelId.includes(':')) return channelId
  return `${projectId}:${channelId}`
}

export function quotaWindowLabel(windowKey?: string | null): string {
  const normalized = (windowKey ?? '').trim().toLowerCase()
  if (normalized === 'five_hour' || normalized === '5h') return '5 小时'
  if (normalized === 'seven_day' || normalized === '7d') return '7 天'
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
]

const TWO_HOURS_MS = 2 * 60 * 60 * 1000

export function buildQuotaHistorySeries(readings: QuotaReading[]): QuotaHistorySeries[] {
  const byWindow = new Map<string, QuotaReading[]>()
  for (const r of readings) {
    if (typeof r.remaining_fraction !== 'number' || !Number.isFinite(r.remaining_fraction)) continue
    const ms = Date.parse(r.sampled_at)
    if (!Number.isFinite(ms)) continue
    const key = r.window || 'other'
    const list = byWindow.get(key)
    if (list) list.push(r)
    else byWindow.set(key, [r])
  }

  const windowOrder = (w: string) => (w === 'five_hour' ? 0 : w === 'seven_day' ? 1 : 2)
  const sortedKeys = Array.from(byWindow.keys()).sort(
    (a, b) => windowOrder(a) - windowOrder(b) || a.localeCompare(b),
  )

  return sortedKeys.map((windowKey, idx) => {
    const windowLabel = quotaWindowLabel(windowKey)
    const sorted = [...(byWindow.get(windowKey) ?? [])].sort(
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

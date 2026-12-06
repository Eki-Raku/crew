import { quotaWindowLabel } from './quota'
import type { MachineQuotaTool, QuotaHistoryResult } from './types'

/** 5 小时窗口消耗速率回看小时数 */
export const FIVE_HOUR_LOOKBACK_HOURS = 1
/** 周窗口消耗速率回看小时数 */
export const WEEKLY_LOOKBACK_HOURS = 6
/** 推算消耗速率所需的最少样本数 */
export const MIN_SAMPLE_COUNT = 2
/** 推算消耗速率所需的最短样本时间跨度（毫秒：15 分钟） */
export const MIN_SAMPLE_SPAN_MS = 15 * 60 * 1000
/** 低额度预警阈值（剩余百分比 ≤ 10%） */
export const LOW_QUOTA_THRESHOLD_PCT = 10

export interface QuotaHistorySample {
  sampledAt: string | number | Date
  remainingPct: number
}

export interface WindowAlertInput {
  channelId: string
  windowKey: string
  windowLabel?: string
  /** 当前剩余百分比（0..100），null/undefined/NaN 表示未知；0 是已知值 */
  remainingPct: number | null | undefined
  /** 下次重置时间，null/undefined 表示缺失 */
  resetTime: string | number | Date | null | undefined
  /** 当前时刻 */
  now: string | number | Date
  /** 该窗口历史样本 */
  samples: QuotaHistorySample[]
  /** 可选：覆写回看小时数 */
  lookbackHours?: number
}

export type WindowAlertReason = 'deplete_before_reset' | 'low_quota'

export interface WindowAlertResult {
  channelId: string
  windowKey: string
  windowLabel: string
  remainingPct: number | null
  resetTimeMs: number | null
  isLow: boolean
  projectionStatus: 'projected' | 'unprojected'
  willDepleteBeforeReset: boolean
  etaMs: number | null
  reason: WindowAlertReason | null
  /** 同时满足耗尽预测与低额度时为 true */
  alsoLow: boolean
  /** 预警副文案，如「预计 14:20 耗尽 · 15:00 重置」 */
  detailText: string | null
  lookbackHours: number
}

export interface MachineQuotaAlertsSummary {
  alerts: WindowAlertResult[]
  projectedCount: number
  unprojectedCount: number
  totalKnownWindows: number
  /** 无预警时的依据说明 */
  emptySummary: string
}

function toMs(value: string | number | Date | null | undefined): number | null {
  if (value === null || value === undefined) return null
  if (value instanceof Date) {
    const t = value.getTime()
    return Number.isFinite(t) ? t : null
  }
  if (typeof value === 'number') {
    return Number.isFinite(value) ? value : null
  }
  const t = Date.parse(value)
  return Number.isFinite(t) ? t : null
}

export function lookbackHoursForWindow(windowKey?: string | null): number {
  const normalized = (windowKey ?? '').trim().toLowerCase()
  if (
    normalized.includes('seven_day') ||
    normalized.includes('7d') ||
    normalized.includes('weekly')
  ) {
    return WEEKLY_LOOKBACK_HOURS
  }
  if (normalized.includes('five_hour') || normalized.includes('5h')) {
    return FIVE_HOUR_LOOKBACK_HOURS
  }
  return FIVE_HOUR_LOOKBACK_HOURS
}

export function formatAlertTime(targetMs: number, nowMs: number): string {
  const target = new Date(targetMs)
  const now = new Date(nowMs)
  const hour = String(target.getHours()).padStart(2, '0')
  const minute = String(target.getMinutes()).padStart(2, '0')
  const sameDay =
    target.getFullYear() === now.getFullYear() &&
    target.getMonth() === now.getMonth() &&
    target.getDate() === now.getDate()
  if (sameDay) {
    return `${hour}:${minute}`
  }
  const month = String(target.getMonth() + 1).padStart(2, '0')
  const day = String(target.getDate()).padStart(2, '0')
  return `${month}-${day} ${hour}:${minute}`
}

export function evaluateWindowAlert(input: WindowAlertInput): WindowAlertResult {
  const nowMs = toMs(input.now) ?? Date.now()
  const resetTimeMs = toMs(input.resetTime)
  const lookbackHours = input.lookbackHours ?? lookbackHoursForWindow(input.windowKey)
  const windowLabel = input.windowLabel ?? quotaWindowLabel(input.windowKey)

  const hasKnownRemaining =
    typeof input.remainingPct === 'number' && Number.isFinite(input.remainingPct)

  if (!hasKnownRemaining) {
    return {
      channelId: input.channelId,
      windowKey: input.windowKey,
      windowLabel,
      remainingPct: null,
      resetTimeMs,
      isLow: false,
      projectionStatus: 'unprojected',
      willDepleteBeforeReset: false,
      etaMs: null,
      reason: null,
      alsoLow: false,
      detailText: null,
      lookbackHours,
    }
  }

  const remainingPct = input.remainingPct as number
  const isLow = remainingPct <= LOW_QUOTA_THRESHOLD_PCT

  let projectionStatus: 'projected' | 'unprojected' = 'unprojected'
  let willDepleteBeforeReset = false
  let etaMs: number | null = null

  if (resetTimeMs !== null) {
    const parsedSamples = input.samples
      .map((s) => ({
        tMs: toMs(s.sampledAt),
        pct: s.remainingPct,
      }))
      .filter(
        (s): s is { tMs: number; pct: number } =>
          s.tMs !== null &&
          s.tMs <= nowMs &&
          typeof s.pct === 'number' &&
          Number.isFinite(s.pct),
      )
      .sort((a, b) => a.tMs - b.tMs)

    // 只保留当前窗口周期内的样本：遇到剩余%回升说明发生了重置，丢弃回升点之前的样本
    let cycleStartIdx = 0
    for (let i = 1; i < parsedSamples.length; i++) {
      if (parsedSamples[i].pct > parsedSamples[i - 1].pct) {
        cycleStartIdx = i
      }
    }
    let cycleSamples = parsedSamples.slice(cycleStartIdx)

    // 若当前读数高于最后一个历史样本，说明最新样本之后发生了重置
    if (
      cycleSamples.length > 0 &&
      remainingPct > cycleSamples[cycleSamples.length - 1].pct
    ) {
      cycleSamples = []
    }

    const windowStartMs = nowMs - lookbackHours * 60 * 60 * 1000
    const recentSamples = cycleSamples.filter((s) => s.tMs >= windowStartMs)

    if (recentSamples.length >= MIN_SAMPLE_COUNT) {
      const first = recentSamples[0]
      const last = recentSamples[recentSamples.length - 1]
      const spanMs = last.tMs - first.tMs
      if (spanMs >= MIN_SAMPLE_SPAN_MS) {
        projectionStatus = 'projected'
        const ratePerMs = (first.pct - last.pct) / spanMs
        if (ratePerMs > 0) {
          const computedEtaMs = nowMs + remainingPct / ratePerMs
          etaMs = computedEtaMs
          // 严格早于 T 才预警（等于 T 不算）
          willDepleteBeforeReset = computedEtaMs < resetTimeMs
        }
      }
    }
  }

  const reason: WindowAlertReason | null = willDepleteBeforeReset
    ? 'deplete_before_reset'
    : isLow
      ? 'low_quota'
      : null
  const alsoLow = willDepleteBeforeReset && isLow

  let detailText: string | null = null
  if (reason === 'deplete_before_reset' && etaMs !== null && resetTimeMs !== null) {
    detailText = `预计 ${formatAlertTime(etaMs, nowMs)} 耗尽 · ${formatAlertTime(resetTimeMs, nowMs)} 重置`
  } else if (reason === 'low_quota') {
    detailText =
      resetTimeMs !== null
        ? `剩余 ≤ 10% · ${formatAlertTime(resetTimeMs, nowMs)} 重置`
        : '剩余 ≤ 10%'
  }

  return {
    channelId: input.channelId,
    windowKey: input.windowKey,
    windowLabel,
    remainingPct,
    resetTimeMs,
    isLow,
    projectionStatus,
    willDepleteBeforeReset,
    etaMs,
    reason,
    alsoLow,
    detailText,
    lookbackHours,
  }
}

export function evaluateMachineQuotaAlerts(
  tools: MachineQuotaTool[],
  historyByChannel: Record<string, QuotaHistoryResult | null | undefined>,
  now: string | number | Date,
): MachineQuotaAlertsSummary {
  const results: WindowAlertResult[] = []

  for (const tool of tools) {
    if (!tool.detected) continue
    const historyReadings = historyByChannel[tool.channel_id]?.readings ?? []

    for (const reading of tool.readings) {
      if (
        typeof reading.remaining_fraction !== 'number' ||
        !Number.isFinite(reading.remaining_fraction)
      ) {
        continue
      }
      const remainingPct = reading.remaining_fraction * 100
      const samples: QuotaHistorySample[] = historyReadings
        .filter(
          (h) =>
            h.window === reading.window &&
            typeof h.remaining_fraction === 'number' &&
            Number.isFinite(h.remaining_fraction),
        )
        .map((h) => ({
          sampledAt: h.sampled_at,
          remainingPct: h.remaining_fraction * 100,
        }))

      results.push(
        evaluateWindowAlert({
          channelId: tool.channel_id,
          windowKey: reading.window,
          windowLabel: quotaWindowLabel(reading.window, reading.label),
          remainingPct,
          resetTime: reading.reset_time,
          now,
          samples,
        }),
      )
    }
  }

  const alerts = results
    .filter((r) => r.reason !== null)
    .sort((a, b) => {
      if (a.reason !== b.reason) {
        return a.reason === 'deplete_before_reset' ? -1 : 1
      }
      if (a.reason === 'deplete_before_reset') {
        return (a.etaMs ?? Infinity) - (b.etaMs ?? Infinity)
      }
      return (a.remainingPct ?? Infinity) - (b.remainingPct ?? Infinity)
    })

  const projected = results.filter((r) => r.projectionStatus === 'projected')
  const projectedCount = projected.length
  const unprojectedCount = results.length - projectedCount
  const totalKnownWindows = results.length

  const lookbackSet = new Set(projected.map((p) => p.lookbackHours))
  const lookbackDesc =
    lookbackSet.has(FIVE_HOUR_LOOKBACK_HOURS) && lookbackSet.has(WEEKLY_LOOKBACK_HOURS)
      ? `${FIVE_HOUR_LOOKBACK_HOURS} 小时 / ${WEEKLY_LOOKBACK_HOURS} 小时`
      : lookbackSet.has(WEEKLY_LOOKBACK_HOURS)
        ? `${WEEKLY_LOOKBACK_HOURS} 小时`
        : `${FIVE_HOUR_LOOKBACK_HOURS} 小时`

  let emptySummary = '样本不足，未推算'
  if (projectedCount > 0 && unprojectedCount === 0) {
    emptySummary = `按近 ${lookbackDesc}消耗速度推算，所有窗口都撑得到重置`
  } else if (projectedCount > 0 && unprojectedCount > 0) {
    emptySummary = `按近 ${lookbackDesc}消耗速度推算，已推算 ${projectedCount} 个窗口均撑得到重置；另有 ${unprojectedCount} 个窗口样本不足，未推算`
  }

  return {
    alerts,
    projectedCount,
    unprojectedCount,
    totalKnownWindows,
    emptySummary,
  }
}

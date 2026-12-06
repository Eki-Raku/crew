// Adapted from CC Switch (MIT, (c) 2025 Jason Young): usage.ts, usageTable.ts, format.ts

import type { TokenUsageBucket, TokenUsageHistory } from './types'
import { channelShortName, resolveChannelMarkKind } from '../ui/icons'

export interface UsageChannel {
  id: string
  name: string
  provider?: string
}

/** 归并渠道 ID：同一 provider（或已知品牌）的 `<project>:<app>` 与公开 id 合并为同一规范键 */
export function canonicalUsageChannelKey(id: string, provider?: string): string {
  const kind = resolveChannelMarkKind(id, provider)
  if (kind) return kind
  const p = provider?.trim().toLowerCase()
  if (p) return p
  return id
}

/**
 * 合并「项目配置的渠道」与「历史桶里出现的 channel_id」，按 provider 归并去重。
 * 桶里出现但项目未配置的渠道，合成 `{ id, name: 短名, provider: id }`。
 */
export function mergeUsageChannels(
  channels: UsageChannel[],
  history: TokenUsageHistory | null
): {
  channels: UsageChannel[]
  resolveChannelId: (rawChannelId: string) => string
} {
  const rawIdToKey = new Map<string, string>()
  const merged = new Map<string, UsageChannel>()

  for (const ch of channels) {
    const key = canonicalUsageChannelKey(ch.id, ch.provider)
    rawIdToKey.set(ch.id, key)
    const existing = merged.get(key)
    if (!existing || ch.id === key) {
      merged.set(key, {
        id: key,
        name: ch.name,
        provider: ch.provider ?? key,
      })
    }
  }

  for (const b of history?.buckets ?? []) {
    const key = rawIdToKey.get(b.channel_id) ?? canonicalUsageChannelKey(b.channel_id)
    rawIdToKey.set(b.channel_id, key)
    if (!merged.has(key)) {
      const provider = resolveChannelMarkKind(b.channel_id) ?? key
      merged.set(key, {
        id: key,
        name: channelShortName({ id: b.channel_id, provider }),
        provider,
      })
    }
  }

  const resolveChannelId = (rawChannelId: string): string =>
    rawIdToKey.get(rawChannelId) ?? canonicalUsageChannelKey(rawChannelId)

  return {
    channels: Array.from(merged.values()),
    resolveChannelId,
  }
}

/** 聚合汇总（contracts 统计指标口径） */
export interface UsageSummary {
  /** 请求数 */
  requests: number
  /** 真实消耗 tokens = fresh_input + output + cache_write + cache_read */
  realTokens: number
  /** 新增输入（不含缓存） */
  fresh_input: number
  /** 输出 */
  output: number
  /** 缓存写入 */
  cache_write: number
  /** 缓存命中 */
  cache_read: number
  /** 缓存命中率（0–1）= cache_read / (fresh_input + cache_write + cache_read)；分母为 0 时 null */
  hitRate: number | null
  /** 实际计入汇总的有效桶数量 */
  includedBuckets: number
  /** 有哪些分项字段在统计时遇到 null 值 */
  partial: { [K in 'requests' | 'fresh_input' | 'cache_read' | 'cache_write' | 'output']?: boolean }
}

/** 趋势点（一小时或一天） */
export interface UsageTrendPoint {
  /** 标签（HH:00 或 MM-DD） */
  label: string
  /** 该点的渠道堆叠数据：每个元素 [channel_id, value] */
  stacks: Array<{ channelId: string; value: number }>
}

/** 按渠道汇总行 */
export interface UsageByChannel {
  channelId: string
  requests: number
  realTokens: number
  hitRate: number | null
  includedBuckets: number
  partial: UsageSummary['partial']
}

/** 按模型汇总行 */
export interface UsageByModel {
  model: string
  requests: number
  realTokens: number
  hitRate: number | null
  includedBuckets: number
  partial: UsageSummary['partial']
}

/** 判断桶是否具备完整 token 分项（不报告缓存写入的渠道仅要求三项） */
function isTokenBucketComplete(b: TokenUsageBucket, unreportedSet: Set<string>): boolean {
  if (b.estimated) return false
  if (b.fresh_input === null || b.cache_read === null || b.output === null) return false
  return unreportedSet.has(b.channel_id) || b.cache_write !== null
}

/** 判断桶是否具备完整缓存分项（不报告缓存写入的渠道仅要求新增输入与缓存命中） */
function isCacheBucketComplete(b: TokenUsageBucket, unreportedSet: Set<string>): boolean {
  if (b.estimated) return false
  if (b.fresh_input === null || b.cache_read === null) return false
  return unreportedSet.has(b.channel_id) || b.cache_write !== null
}

/** 计算单个完整桶的真实消耗 tokens */
function bucketRealTokens(b: TokenUsageBucket, unreportedSet: Set<string>): number {
  const write = unreportedSet.has(b.channel_id) ? 0 : (b.cache_write ?? 0)
  return (b.fresh_input ?? 0) + (b.output ?? 0) + write + (b.cache_read ?? 0)
}

/**
 * 聚合桶 → 汇总统计（仅已采样且分项齐全的桶，永不计入估算值）
 * - estimated === true 的桶全部排除
 * - cache_write_unreported_channels：cache_write 不适用，按 fresh_input + cache_read + output 三项计入，命中率分母为 fresh_input + cache_read
 * - 其他渠道：四项（fresh_input、output、cache_write、cache_read）均非空才计入，命中率分母为 fresh_input + cache_write + cache_read
 */
export function summarize(buckets: TokenUsageBucket[], cacheWriteUnreportedChannels: string[] = []): UsageSummary {
  let requests = 0
  let fresh_input = 0
  let cache_read = 0
  let cache_write = 0
  let output = 0
  let includedBuckets = 0
  const partial: UsageSummary['partial'] = {}

  const unreportedSet = new Set(cacheWriteUnreportedChannels)
  const sampled = buckets.filter((b) => !b.estimated)

  let hitRateFresh = 0
  let hitRateWrite = 0
  let hitRateRead = 0

  for (const b of sampled) {
    const isUnreported = unreportedSet.has(b.channel_id)
    const hasCacheFields = isCacheBucketComplete(b, unreportedSet)
    const hasAllTokens = isTokenBucketComplete(b, unreportedSet)

    if (b.requests === null) partial.requests = true
    if (b.fresh_input === null) partial.fresh_input = true
    if (b.cache_read === null) partial.cache_read = true
    if (!isUnreported && b.cache_write === null) partial.cache_write = true
    if (b.output === null) partial.output = true

    if (hasAllTokens) {
      includedBuckets += 1
      fresh_input += b.fresh_input!
      output += b.output!
      cache_write += isUnreported ? 0 : b.cache_write!
      cache_read += b.cache_read!
      if (b.requests !== null) requests += b.requests
    }

    if (hasCacheFields) {
      hitRateFresh += b.fresh_input!
      hitRateWrite += isUnreported ? 0 : b.cache_write!
      hitRateRead += b.cache_read!
    }
  }

  const realTokens = fresh_input + output + cache_write + cache_read
  const hitRateCacheable = hitRateFresh + hitRateWrite + hitRateRead
  const hitRate = hitRateCacheable > 0 ? hitRateRead / hitRateCacheable : null

  return { requests, realTokens, fresh_input, output, cache_write, cache_read, hitRate, includedBuckets, partial }
}

/**
 * 生成趋势数据
 * - today = 24 hourly points（HH:00），7d = 7 daily points（MM-DD）
 * - 每个点按渠道堆叠，空点是 []（除非 coverage complete 且应有桶但无桶，则为 0）
 * - DST-safe：用 Intl 解析 tz 时区的本地午夜 / 小时起点
 */
export function trend(
  history: TokenUsageHistory | null,
  range: 'today' | '7d',
  channelIds: string[] | null
): UsageTrendPoint[] {
  if (!history || history.buckets.length === 0) {
    // 未知：today 返回 24 个空点，7d 返回 7 个空点
    const count = range === 'today' ? 24 : 7
    return Array.from({ length: count }, (_, i) => ({
      label: range === 'today' ? `${i.toString().padStart(2, '0')}:00` : `--/--`,
      stacks: []
    }))
  }

  const tz = history.tz
  const isComplete = history.coverage.status === 'complete'

  // 筛选渠道，并排除估算记录与缺 token 分项的记录
  const filter = channelIds ? new Set(channelIds) : null
  const unreportedSet = new Set(history.coverage.cache_write_unreported_channels)
  const buckets = history.buckets.filter(
    (b) => (!filter || filter.has(b.channel_id)) && isTokenBucketComplete(b, unreportedSet)
  )

  if (range === 'today') {
    // "今天" = history.to 所在日（按 tz 时区）的 24 个本地小时
    const toDate = new Date(history.to)
    const dateFormatter = new Intl.DateTimeFormat('sv-SE', { timeZone: tz, year: 'numeric', month: '2-digit', day: '2-digit' })
    const todayStr = dateFormatter.format(toDate) // yyyy-MM-dd

    const points: UsageTrendPoint[] = []

    for (let localHour = 0; localHour < 24; localHour++) {
      const label = `${localHour.toString().padStart(2, '0')}:00`

      // 找该本地日 + 本地小时的起点对应的 UTC 时刻范围（二分查找）
      function findLocalHourStart(day: string, hour: number): number {
        // 搜索窗口：本地午夜前后 ±18h
        const utcMidnight = Date.parse(day + 'T00:00:00Z') / 1000
        let low = utcMidnight - 18 * 3600 + hour * 3600
        let high = utcMidnight + 18 * 3600 + hour * 3600
        while (low < high) {
          const mid = Math.floor((low + high) / 2)
          const midDate = new Date(mid * 1000)
          const parts = new Intl.DateTimeFormat('en-US', {
            timeZone: tz,
            year: 'numeric',
            month: '2-digit',
            day: '2-digit',
            hour: 'numeric',
            hour12: false
          }).formatToParts(midDate)
          const y = parts.find(p => p.type === 'year')?.value
          const m = parts.find(p => p.type === 'month')?.value
          const d = parts.find(p => p.type === 'day')?.value
          const h = parseInt(parts.find(p => p.type === 'hour')?.value ?? '-1', 10)
          const midStr = `${y}-${m}-${d}`
          if (midStr < day || (midStr === day && h < hour)) low = mid + 1
          else high = mid
        }
        return low * 1000
      }

      const hourStartMs = findLocalHourStart(todayStr, localHour)
      const nextHourMs = findLocalHourStart(todayStr, localHour + 1)

      const hourBuckets = buckets.filter(b => {
        const startMs = Date.parse(b.start)
        return startMs >= hourStartMs && startMs < nextHourMs
      })

      if (hourBuckets.length === 0 && !isComplete) {
        points.push({ label, stacks: [] })
        continue
      }

      // 按渠道聚合该小时的真实消耗
      const channelMap = new Map<string, number>()
      for (const b of hourBuckets) {
        const val = bucketRealTokens(b, unreportedSet)
        channelMap.set(b.channel_id, (channelMap.get(b.channel_id) ?? 0) + val)
      }

      const stacks = Array.from(channelMap.entries())
        .map(([channelId, value]) => ({ channelId, value }))
        .sort((a, b) => b.value - a.value)

      points.push({ label, stacks })
    }
    return points
  } else {
    // 7 daily points：推导最近 7 个本地日的 yyyy-MM-dd
    const toDate = new Date(history.to)
    const dateFormatter = new Intl.DateTimeFormat('sv-SE', { timeZone: tz, year: 'numeric', month: '2-digit', day: '2-digit' })
    const todayStr = dateFormatter.format(toDate)

    // 找本地午夜起点
    function findLocalMidnight(day: string): number {
      const utcMidnight = Date.parse(day + 'T00:00:00Z') / 1000
      let low = utcMidnight - 18 * 3600
      let high = utcMidnight + 18 * 3600
      while (low < high) {
        const mid = Math.floor((low + high) / 2)
        if (dateFormatter.format(mid * 1000) < day) low = mid + 1
        else high = mid
      }
      return low * 1000
    }

    const days: string[] = []
    // 推导 7 个本地日：从今天往前 6 天
    const todayMidnight = findLocalMidnight(todayStr)
    for (let d = 6; d >= 0; d--) {
      // 往前 d 天 = 今天午夜 - d*24h，但需要重算本地日期（DST-safe）
      const candidateMs = todayMidnight - d * 24 * 3600 * 1000
      const candidate = dateFormatter.format(candidateMs)
      days.push(candidate)
    }

    // 按本地日分组桶
    const byDate = new Map<string, TokenUsageBucket[]>()
    for (const b of buckets) {
      const d = new Date(b.start)
      const localDate = dateFormatter.format(d) // yyyy-MM-dd
      const list = byDate.get(localDate) ?? []
      list.push(b)
      byDate.set(localDate, list)
    }

    const points: UsageTrendPoint[] = []
    for (const day of days) {
      const label = day.substring(5) // MM-DD

      const dayBuckets = byDate.get(day) ?? []
      if (dayBuckets.length === 0 && !isComplete) {
        points.push({ label, stacks: [] })
        continue
      }

      const channelMap = new Map<string, number>()
      for (const b of dayBuckets) {
        const val = bucketRealTokens(b, unreportedSet)
        channelMap.set(b.channel_id, (channelMap.get(b.channel_id) ?? 0) + val)
      }

      const stacks = Array.from(channelMap.entries())
        .map(([channelId, value]) => ({ channelId, value }))
        .sort((a, b) => b.value - a.value)

      points.push({ label, stacks })
    }
    return points
  }
}

/** 按渠道汇总（realTokens desc，排除估算记录） */
export function byChannel(buckets: TokenUsageBucket[], cacheWriteUnreportedChannels: string[] = []): UsageByChannel[] {
  const map = new Map<string, TokenUsageBucket[]>()
  for (const b of buckets) {
    if (b.estimated) continue
    const list = map.get(b.channel_id) ?? []
    list.push(b)
    map.set(b.channel_id, list)
  }

  const rows: UsageByChannel[] = []
  for (const [channelId, bs] of map.entries()) {
    const s = summarize(bs, cacheWriteUnreportedChannels)
    rows.push({
      channelId,
      requests: s.requests,
      realTokens: s.realTokens,
      hitRate: s.hitRate,
      includedBuckets: s.includedBuckets,
      partial: s.partial
    })
  }

  return rows.sort(
    (a, b) => (b.includedBuckets > 0 ? 1 : 0) - (a.includedBuckets > 0 ? 1 : 0) || b.realTokens - a.realTokens
  )
}

/** 按模型汇总（realTokens desc，排除估算记录） */
export function byModel(buckets: TokenUsageBucket[], cacheWriteUnreportedChannels: string[] = []): UsageByModel[] {
  const map = new Map<string, TokenUsageBucket[]>()
  for (const b of buckets) {
    if (b.estimated) continue
    const model = b.model ?? '(未知)'
    const list = map.get(model) ?? []
    list.push(b)
    map.set(model, list)
  }

  const rows: UsageByModel[] = []
  for (const [model, bs] of map.entries()) {
    const s = summarize(bs, cacheWriteUnreportedChannels)
    rows.push({
      model,
      requests: s.requests,
      realTokens: s.realTokens,
      hitRate: s.hitRate,
      includedBuckets: s.includedBuckets,
      partial: s.partial
    })
  }

  return rows.sort(
    (a, b) => (b.includedBuckets > 0 ? 1 : 0) - (a.includedBuckets > 0 ? 1 : 0) || b.realTokens - a.realTokens
  )
}

/**
 * 生成用量注释（中文，至多 3 行）
 * - 未计入：N 条估算、M 条缺分项（省略 0 项，均为 0 则省略整行）
 * - K 个会话无法定位到日期，未计入趋势
 * - <渠道名> 不报告缓存写入，按三项计算
 */
export function notes(
  history: TokenUsageHistory | null,
  channels: Array<{ id: string; name: string; provider?: string }> = []
): string[] {
  if (!history || history.buckets.length === 0) return []

  const lines: string[] = []
  const cov = history.coverage
  const unreportedSet = new Set(cov.cache_write_unreported_channels)

  const estimatedCount = history.buckets.filter((b) => b.estimated).length
  const missingTokenCount = history.buckets.filter(
    (b) => !b.estimated && !isTokenBucketComplete(b, unreportedSet)
  ).length

  const excludedParts: string[] = []
  if (estimatedCount > 0) excludedParts.push(`${estimatedCount} 条估算`)
  if (missingTokenCount > 0) excludedParts.push(`${missingTokenCount} 条缺分项`)
  if (excludedParts.length > 0) {
    lines.push(`未计入：${excludedParts.join('、')}`)
  }

  if (cov.undated_sessions > 0) {
    lines.push(`${cov.undated_sessions} 个会话无法定位到日期，未计入趋势`)
  }

  if (cov.cache_write_unreported_channels.length > 0) {
    const channelById = new Map(channels.map((c) => [c.id, c]))
    const uniqueNames = Array.from(new Set(cov.cache_write_unreported_channels)).map((id) =>
      channelShortName(channelById.get(id) ?? { id })
    )
    lines.push(`${uniqueNames.join('、')} 不报告缓存写入，按三项计算`)
  }

  return lines
}

const COMPACT_TOKEN_UNITS: Array<[number, string]> = [
  [1e9, 'B'],
  [1e6, 'M'],
  [1e3, 'K']
]

/** 紧凑数字格式（>=1e9 用 B，>=1e6 用 M，>=1e3 用 K，其余原样；最多 3 位有效数字，0 显示 0，未知显示 —） */
export function formatTokensCompact(value: number | null | undefined, _locale?: string): string {
  if (value === null || value === undefined || !Number.isFinite(value)) {
    return '—'
  }
  if (value === 0) {
    return '0'
  }
  const sign = value < 0 ? '-' : ''
  const abs = Math.abs(value)

  for (let i = 0; i < COMPACT_TOKEN_UNITS.length; i++) {
    const [size, suffix] = COMPACT_TOKEN_UNITS[i]
    if (abs >= size) {
      const scaled = Number((abs / size).toPrecision(3))
      if (scaled >= 1000 && i > 0) {
        const [nextSize, nextSuffix] = COMPACT_TOKEN_UNITS[i - 1]
        const nextScaled = Number((abs / nextSize).toPrecision(3))
        return `${sign}${nextScaled}${nextSuffix}`
      }
      return `${sign}${scaled}${suffix}`
    }
  }

  const rounded = Number(abs.toPrecision(3))
  if (rounded >= 1000) {
    return `${sign}1K`
  }
  return `${sign}${rounded}`
}

/** 命中率百分比：98.6%；四舍五入到 100.0 的写成 100% */
export function formatHitRatePercent(rate: number | null): string {
  if (rate === null) return '未知'
  const percent = Math.max(0, Math.min(100, rate * 100))
  return `${percent.toFixed(percent >= 99.95 ? 0 : 1)}%`
}

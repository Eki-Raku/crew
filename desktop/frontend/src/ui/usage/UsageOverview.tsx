// Adapted from CC Switch (MIT, (c) 2025 Jason Young): UsageHero.tsx, UsageTrendChart.tsx

import { useState, useMemo, useRef, useEffect } from 'react'
import type { TokenUsageHistory } from '../../features/types'
import {
  summarize,
  trend,
  byChannel,
  byModel,
  notes,
  mergeUsageChannels,
  formatTokensCompact,
  formatHitRatePercent,
} from '../../features/usage'
import { MetricStrip } from './MetricStrip'
import { BarChart } from '../charts/BarChart'
import { ChartLegend } from '../charts/ChartLegend'
import { DataTable } from '../DataTable'
import { SegmentedControl } from '../SegmentedControl'
import { Tabs } from '../Tabs'
import { ChannelIcon, channelShortName, resolveChannelMarkKind } from '../icons'
import { useMeasuredWidth } from '../charts/useMeasuredWidth'

type UsageMetric = 'realTokens' | 'requests' | 'hitRate'

const CHANNEL_ORDER: Record<string, number> = {
  codex: 0,
  claude: 1,
  antigravity: 2,
}

const CHANNEL_COLORS: Record<string, string> = {
  codex: 'var(--ui-chart-1)',
  claude: 'var(--ui-chart-2)',
  antigravity: 'var(--ui-chart-3)',
}

const FALLBACK_CHART_COLORS = [
  'var(--ui-chart-4)',
  'var(--ui-chart-5)',
  'var(--ui-chart-6)',
]

export function sortChannelsForChart<T extends { id: string; provider?: string }>(channels: T[]): T[] {
  return [...channels].sort((a, b) => {
    const ka = resolveChannelMarkKind(a.id, a.provider) ?? a.id
    const kb = resolveChannelMarkKind(b.id, b.provider) ?? b.id
    const oa = ka in CHANNEL_ORDER ? CHANNEL_ORDER[ka] : 3
    const ob = kb in CHANNEL_ORDER ? CHANNEL_ORDER[kb] : 3
    if (oa !== ob) return oa - ob
    return a.id.localeCompare(b.id)
  })
}

export function channelChartColor(channel: { id: string; provider?: string }, fallbackIndex = 0): string {
  const kind = resolveChannelMarkKind(channel.id, channel.provider)
  if (kind && kind in CHANNEL_COLORS) return CHANNEL_COLORS[kind]
  return FALLBACK_CHART_COLORS[fallbackIndex % FALLBACK_CHART_COLORS.length]
}

export interface UsageOverviewProps {
  /** 用量历史数据（null = 未知） */
  history: TokenUsageHistory | null
  /** 渠道列表（用于筛选与显示名） */
  channels: Array<{ id: string; name: string; provider?: string }>
  /** 变体：card（首页卡片）或 page（完整页面） */
  variant: 'card' | 'page'
  /** 点击「查看明细」回调（仅 card 变体） */
  onOpenDetails?: () => void
}

export function UsageOverview({ history, channels, variant, onOpenDetails }: UsageOverviewProps) {
  const [range, setRange] = useState<'today' | '7d'>('7d')
  const [deselectedChannels, setDeselectedChannels] = useState<Set<string>>(() => new Set())
  const [metric, setMetric] = useState<UsageMetric>('realTokens')

  const locale = 'zh-CN'

  // 合并项目渠道与历史桶中出现的 channel_id，按 provider 归并
  const { channels: mergedChannels, resolveChannelId } = useMemo(
    () => mergeUsageChannels(channels, history),
    [channels, history]
  )

  const normalizedHistory = useMemo<TokenUsageHistory | null>(() => {
    if (!history) return null
    return {
      ...history,
      buckets: history.buckets.map((b) => {
        const canonicalId = resolveChannelId(b.channel_id)
        return canonicalId === b.channel_id ? b : { ...b, channel_id: canonicalId }
      }),
      coverage: {
        ...history.coverage,
        cache_write_unreported_channels: Array.from(
          new Set(history.coverage.cache_write_unreported_channels.map(resolveChannelId))
        ),
      },
    }
  }, [history, resolveChannelId])

  // 可见渠道（按固定顺序：codex, claude, antigravity, 其余按 id）
  const orderedChannels = useMemo(() => sortChannelsForChart(mergedChannels), [mergedChannels])

  const selectedChannels = useMemo(
    () => new Set(orderedChannels.map((c) => c.id).filter((id) => !deselectedChannels.has(id))),
    [orderedChannels, deselectedChannels]
  )

  const channelColorMap = useMemo(() => {
    const map = new Map<string, string>()
    let fallbackIdx = 0
    for (const ch of orderedChannels) {
      const kind = resolveChannelMarkKind(ch.id, ch.provider)
      if (kind && kind in CHANNEL_COLORS) {
        map.set(ch.id, CHANNEL_COLORS[kind])
      } else {
        if (fallbackIdx < FALLBACK_CHART_COLORS.length) {
          map.set(ch.id, FALLBACK_CHART_COLORS[fallbackIdx])
        } else {
          const hue = (fallbackIdx * 137.5) % 360
          map.set(ch.id, `hsl(${Math.round(hue)} 65% 52%)`)
        }
        fallbackIdx += 1
      }
    }
    return map
  }, [orderedChannels])

  // 筛选桶
  const buckets = useMemo(() => {
    if (!normalizedHistory) return []
    return normalizedHistory.buckets.filter((b) => selectedChannels.has(b.channel_id))
  }, [normalizedHistory, selectedChannels])

  const unreportedChannels = normalizedHistory?.coverage.cache_write_unreported_channels ?? []

  // 聚合汇总
  const summary = useMemo(() => summarize(buckets, unreportedChannels), [buckets, unreportedChannels])

  // 趋势数据
  const trendData = useMemo(
    () => trend(normalizedHistory, range, Array.from(selectedChannels)),
    [normalizedHistory, range, selectedChannels]
  )

  // 按渠道/模型汇总
  const channelRows = useMemo(() => byChannel(buckets, unreportedChannels), [buckets, unreportedChannels])
  const modelRows = useMemo(() => byModel(buckets, unreportedChannels), [buckets, unreportedChannels])

  // 注释
  const noteLines = useMemo(() => notes(normalizedHistory, mergedChannels), [normalizedHistory, mergedChannels])
  const noteSuffix = noteLines.length > 0 ? `（${noteLines.join('；')}）` : ''
  const realTokensHelp = useMemo(
    () => ({ title: '真实消耗 tokens', body: `新增输入 + 输出 + 缓存写入 + 缓存命中${noteSuffix}` }),
    [noteSuffix]
  )
  const hitRateHelp = useMemo(
    () => ({ title: '缓存命中率', body: `缓存命中 ÷ (新增输入 + 缓存写入 + 缓存命中)${noteSuffix}` }),
    [noteSuffix]
  )

  const [channelsRef, channelsWidth] = useMeasuredWidth<HTMLDivElement>(0)
  const measuredFullWidthRef = useRef(0)
  useEffect(() => {
    measuredFullWidthRef.current = 0
  }, [orderedChannels])

  const estimatedChannelsFullWidth = useMemo(() => {
    if (orderedChannels.length === 0) return 0
    let total = (orderedChannels.length - 1) * 6
    for (const ch of orderedChannels) {
      const label = channelShortName(ch)
      let textWidth = 0
      for (const c of label) {
        textWidth += c.charCodeAt(0) > 0xff ? 12 : 7.5
      }
      total += Math.ceil(14 + 4 + textWidth + 22)
    }
    return total
  }, [orderedChannels])

  if (
    variant === 'card' &&
    channelsRef.current &&
    channelsRef.current.scrollWidth > 0 &&
    channelsRef.current.scrollWidth <= estimatedChannelsFullWidth * 1.5
  ) {
    measuredFullWidthRef.current = Math.max(measuredFullWidthRef.current, channelsRef.current.scrollWidth)
  }

  const iconOnlyChips =
    variant === 'card' &&
    channelsWidth > 0 &&
    Math.max(estimatedChannelsFullWidth, measuredFullWidthRef.current) > channelsWidth

  // 格式化
  const tokens = (value: number) => formatTokensCompact(value, locale)
  const exact = (value: number) => new Intl.NumberFormat(locale).format(value)
  const isUnknown = !normalizedHistory || buckets.length === 0
  const hasNoIncluded = summary.includedBuckets === 0
  const placeholder = isUnknown ? '未知' : hasNoIncluded ? '—' : undefined

  // 渠道筛选芯片
  const handleChannelToggle = (id: string) => {
    setDeselectedChannels((prev) => {
      const next = new Set(prev)
      if (next.has(id)) {
        next.delete(id)
        return next
      }
      const remainingCount = orderedChannels.filter((c) => c.id !== id && !next.has(c.id)).length
      if (remainingCount === 0) return prev
      next.add(id)
      return next
    })
  }

  const visibleChannels = useMemo(
    () => orderedChannels.filter((ch) => selectedChannels.has(ch.id)),
    [orderedChannels, selectedChannels]
  )

  // 趋势图数据（按渠道堆叠）
  const chartData = useMemo(() => {
    return trendData.map((p) => {
      if (metric === 'requests' || p.stacks.length === 0 || visibleChannels.length === 0) {
        return { label: p.label, value: [] as number[] }
      }
      const stackMap = new Map(p.stacks.map((s) => [s.channelId, s.value]))
      const values = visibleChannels.map((ch) => stackMap.get(ch.id) ?? 0)
      const colors = visibleChannels.map((ch, idx) => channelColorMap.get(ch.id) ?? channelChartColor(ch, idx))
      const total = values.reduce((sum, v) => sum + v, 0)
      const parts = visibleChannels.map((ch, idx) => `${channelShortName(ch)}: ${tokens(values[idx])}`)
      const tooltip = `${p.label} · ${parts.join(' · ')} · 总计: ${tokens(total)}`
      return { label: p.label, value: values, color: colors, tooltip }
    })
  }, [trendData, metric, visibleChannels, channelColorMap, locale])

  if (isUnknown) {
    return (
      <div className="ui-usage-overview ui-usage-overview--unknown">
        <div className="ui-usage-overview__header">
          <h3 className="ui-usage-overview__title">token 消耗</h3>
        </div>
        <div className="ui-usage-overview__unknown">
          <div className="ui-usage-overview__unknown-label">未知</div>
          <div className="ui-usage-overview__note">暂无本机用量采样</div>
        </div>
      </div>
    )
  }

  return (
    <div className={`ui-usage-overview ui-usage-overview--${variant}`.trim()}>
      {/* Header 控件 */}
      <div className="ui-usage-overview__header">
        {variant === 'page' && <h3 className="ui-usage-overview__title">token 消耗</h3>}
        <SegmentedControl
          options={[
            { value: 'today', label: '当天' },
            { value: '7d', label: '7 天' }
          ]}
          value={range}
          onChange={(v) => setRange(v as 'today' | '7d')}
        />
        <div ref={channelsRef} className="ui-usage-overview__channels">
          {orderedChannels.map((ch) => {
            const shortLabel = channelShortName(ch)
            return (
              <button
                key={ch.id}
                type="button"
                title={ch.name}
                aria-label={ch.name}
                data-icon-only={iconOnlyChips ? 'true' : undefined}
                className={`ui-usage-overview__channel-chip ${iconOnlyChips ? 'ui-usage-overview__channel-chip--icon-only' : ''} ${selectedChannels.has(ch.id) ? 'ui-usage-overview__channel-chip--selected' : ''}`.trim()}
                onClick={() => handleChannelToggle(ch.id)}
              >
                <ChannelIcon id={ch.id} provider={ch.provider} size={14} />
                {!iconOnlyChips && <span>{shortLabel}</span>}
              </button>
            )
          })}
        </div>
      </div>

      {/* 指标条 */}
      <MetricStrip
        realTokens={{
          value: placeholder ?? tokens(summary.realTokens),
          exact: placeholder ? undefined : exact(summary.realTokens),
          help: realTokensHelp,
        }}
        requests={{ value: placeholder ?? tokens(summary.requests), exact: placeholder ? undefined : exact(summary.requests) }}
        hitRate={{
          value: hasNoIncluded ? '—' : formatHitRatePercent(summary.hitRate),
          help: hitRateHelp,
        }}
        freshInput={{ value: placeholder ?? tokens(summary.fresh_input), exact: placeholder ? undefined : exact(summary.fresh_input) }}
        output={{ value: placeholder ?? tokens(summary.output), exact: placeholder ? undefined : exact(summary.output) }}
        cacheWrite={{
          value: placeholder ?? tokens(summary.cache_write),
          exact: placeholder ? undefined : exact(summary.cache_write)
        }}
        cacheRead={{ value: placeholder ?? tokens(summary.cache_read), exact: placeholder ? undefined : exact(summary.cache_read) }}
        selected={metric}
        onSelect={setMetric}
      />

      {/* 趋势图 */}
      <BarChart
        data={chartData}
        variant="stacked"
        height={132}
        emptyLabel="暂无数据"
        formatValue={tokens}
        seriesLabels={visibleChannels.map((ch) => channelShortName(ch))}
        className="ui-usage-overview__chart"
      />
      {(visibleChannels.length > 0 || (variant === 'card' && onOpenDetails)) && (
        <div className="ui-usage-overview__legend-row">
          {visibleChannels.length > 0 && (
            <ChartLegend
              className="ui-usage-overview__legend"
              items={visibleChannels.map((ch, idx) => ({
                label: channelShortName(ch),
                title: ch.name,
                color: channelColorMap.get(ch.id) ?? channelChartColor(ch, idx),
                icon: <ChannelIcon id={ch.id} provider={ch.provider} size={14} />,
              }))}
            />
          )}
          {variant === 'card' && onOpenDetails && (
            <button type="button" className="ui-usage-overview__details-link" onClick={onOpenDetails}>
              查看明细
            </button>
          )}
        </div>
      )}

      {/* 注释（仅 page 变体保留完整说明；card 变体已并入 ? tooltip） */}
      {variant === 'page' && noteLines.length > 0 && (
        <div className="ui-usage-overview__notes">
          {noteLines.map((line, i) => (
            <span key={i} className="ui-usage-overview__note">
              {line}
            </span>
          ))}
        </div>
      )}

      {/* page 变体：渠道 / 模型 Tabs + 表格 */}
      {variant === 'page' && (
        <div className="ui-usage-overview__tables">
          <Tabs
            tabs={[
              {
                value: 'channel',
                label: '渠道',
                content: (
                  <DataTable
                    columns={[
                      {
                        header: '名称',
                        render: (r: any) => (
                          <span className="ui-usage-overview__channel-cell" title={r.fullName} aria-label={r.fullName}>
                            <ChannelIcon id={r.id} provider={r.provider} size={14} />
                            <span>{r.name}</span>
                          </span>
                        ),
                        align: 'left'
                      },
                      { header: '请求数', render: (r: any) => r.requests, align: 'right' },
                      { header: 'Tokens', render: (r: any) => r.tokens, align: 'right' },
                      { header: '命中率', render: (r: any) => r.hitRate, align: 'right' }
                    ]}
                    items={channelRows.map((r) => {
                      const ch = mergedChannels.find((c) => c.id === r.channelId)
                      const empty = r.includedBuckets === 0
                      const fullName = ch?.name ?? r.channelId
                      const shortName = channelShortName({ id: r.channelId, provider: ch?.provider, name: fullName })
                      return {
                        id: r.channelId,
                        provider: ch?.provider,
                        fullName,
                        name: shortName,
                        requests: empty ? '—' : tokens(r.requests),
                        tokens: empty ? '—' : tokens(r.realTokens),
                        hitRate: empty || r.hitRate === null ? '—' : formatHitRatePercent(r.hitRate)
                      }
                    })}
                    getRowId={(r: any) => r.id}
                    aria-label="按渠道统计"
                  />
                )
              },
              {
                value: 'model',
                label: '模型',
                content: (
                  <DataTable
                    columns={[
                      { header: '名称', render: (r: any) => r.name, align: 'left' },
                      { header: '请求数', render: (r: any) => r.requests, align: 'right' },
                      { header: 'Tokens', render: (r: any) => r.tokens, align: 'right' },
                      { header: '命中率', render: (r: any) => r.hitRate, align: 'right' }
                    ]}
                    items={modelRows.map((r) => {
                      const empty = r.includedBuckets === 0
                      return {
                        id: r.model,
                        name: r.model,
                        requests: empty ? '—' : tokens(r.requests),
                        tokens: empty ? '—' : tokens(r.realTokens),
                        hitRate: empty || r.hitRate === null ? '—' : formatHitRatePercent(r.hitRate)
                      }
                    })}
                    getRowId={(r: any) => r.id}
                    aria-label="按模型统计"
                  />
                )
              }
            ]}
            defaultValue="channel"
          />
        </div>
      )}
    </div>
  )
}

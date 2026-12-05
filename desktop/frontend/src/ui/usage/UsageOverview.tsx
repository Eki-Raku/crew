// Adapted from CC Switch (MIT, (c) 2025 Jason Young): UsageHero.tsx, UsageTrendChart.tsx

import { useState, useMemo } from 'react'
import type { TokenUsageHistory } from '../../features/types'
import { summarize, trend, byChannel, byModel, notes, formatTokensCompact, formatHitRatePercent } from '../../features/usage'
import { MetricStrip } from './MetricStrip'
import { BarChart } from '../charts/BarChart'
import { DataTable } from '../DataTable'
import { SegmentedControl } from '../SegmentedControl'
import { Tabs } from '../Tabs'
import { ChannelIcon } from '../icons'

type UsageMetric = 'realTokens' | 'requests' | 'hitRate'

function shortChannelLabel(name: string): string | null {
  const stripped = name.endsWith(' 订阅') ? name.slice(0, -' 订阅'.length).trim() : name.trim()
  if (!stripped || stripped.length > 10) return null
  return stripped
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
  const [selectedChannels, setSelectedChannels] = useState<Set<string>>(
    new Set(channels.map((c) => c.id))
  )
  const [metric, setMetric] = useState<UsageMetric>('realTokens')

  const locale = 'zh-CN'

  // 筛选桶
  const buckets = useMemo(() => {
    if (!history) return []
    return history.buckets.filter((b) => selectedChannels.has(b.channel_id))
  }, [history, selectedChannels])

  const unreportedChannels = history?.coverage.cache_write_unreported_channels ?? []

  // 聚合汇总
  const summary = useMemo(() => summarize(buckets, unreportedChannels), [buckets, unreportedChannels])

  // 趋势数据
  const trendData = useMemo(
    () => trend(history, range, Array.from(selectedChannels)),
    [history, range, selectedChannels]
  )

  // 按渠道/模型汇总
  const channelRows = useMemo(() => byChannel(buckets, unreportedChannels), [buckets, unreportedChannels])
  const modelRows = useMemo(() => byModel(buckets, unreportedChannels), [buckets, unreportedChannels])

  // 注释
  const noteLines = useMemo(() => notes(history, channels), [history, channels])

  // 格式化
  const tokens = (value: number) => formatTokensCompact(value, locale)
  const exact = (value: number) => new Intl.NumberFormat(locale).format(value)
  const isUnknown = !history || buckets.length === 0
  const hasNoIncluded = summary.includedBuckets === 0
  const placeholder = isUnknown ? '未知' : hasNoIncluded ? '—' : undefined

  // 渠道筛选芯片
  const handleChannelToggle = (id: string) => {
    const next = new Set(selectedChannels)
    if (next.has(id)) next.delete(id)
    else next.add(id)
    if (next.size > 0) setSelectedChannels(next)
  }

  // 趋势图数据（按选中指标）
  const chartData = useMemo(() => {
    return trendData.map((p) => {
      const totalValue = p.stacks.reduce((sum, s) => sum + s.value, 0)
      let value: number

      if (metric === 'realTokens') {
        value = totalValue
      } else if (metric === 'requests') {
        // 请求数需要从桶聚合（趋势暂不直接提供）
        value = 0 // 简化实现：趋势图暂不显示请求数
      } else {
        // hitRate 选中时仍画 tokens，不画命中率线（保持简单）
        value = totalValue
      }

      return { label: p.label, value }
    })
  }, [trendData, metric])

  if (isUnknown) {
    return (
      <div className="ui-usage-overview ui-usage-overview--unknown">
        <div className="ui-usage-overview__header">
          <h3 className="ui-usage-overview__title">token 消耗</h3>
        </div>
        <div className="ui-usage-overview__unknown">
          <div className="ui-usage-overview__unknown-label">未知</div>
          <div className="ui-usage-overview__note">暂无 Crew 员工用量采样</div>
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
        <div className="ui-usage-overview__channels">
          {channels.map((ch) => {
            const shortLabel = shortChannelLabel(ch.name)
            return (
              <button
                key={ch.id}
                type="button"
                title={ch.name}
                aria-label={ch.name}
                className={`ui-usage-overview__channel-chip ${selectedChannels.has(ch.id) ? 'ui-usage-overview__channel-chip--selected' : ''}`.trim()}
                onClick={() => handleChannelToggle(ch.id)}
              >
                <ChannelIcon id={ch.id} provider={ch.provider} size={14} />
                {shortLabel && <span>{shortLabel}</span>}
              </button>
            )
          })}
        </div>
      </div>

      {/* 指标条 */}
      <MetricStrip
        realTokens={{ value: placeholder ?? tokens(summary.realTokens), exact: placeholder ? undefined : exact(summary.realTokens) }}
        requests={{ value: placeholder ?? exact(summary.requests), exact: placeholder ? undefined : exact(summary.requests) }}
        hitRate={{
          value: hasNoIncluded ? '—' : formatHitRatePercent(summary.hitRate)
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
        variant="single"
        height={132}
        emptyLabel="暂无数据"
        formatValue={tokens}
        className="ui-usage-overview__chart"
      />

      {/* 注释 */}
      {noteLines.length > 0 && (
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
                          <span className="ui-usage-overview__channel-cell">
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
                      const ch = channels.find((c) => c.id === r.channelId)
                      const empty = r.includedBuckets === 0
                      return {
                        id: r.channelId,
                        provider: ch?.provider,
                        name: ch?.name ?? r.channelId,
                        requests: empty ? '—' : exact(r.requests),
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
                        requests: empty ? '—' : exact(r.requests),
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

      {/* card 变体：查看明细链接 */}
      {variant === 'card' && onOpenDetails && (
        <button type="button" className="ui-usage-overview__details-link" onClick={onOpenDetails}>
          查看明细
        </button>
      )}
    </div>
  )
}

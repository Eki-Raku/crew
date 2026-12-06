import { useState } from 'react'
import { ChannelIcon, channelShortName, ChartLegend, LineChart, Panel } from '@/ui'
import { UsageOverview } from '@/ui/usage/UsageOverview'
import { buildQuotaHistorySeries } from '@/features/quota'
import type { MachineQuotaTool, QuotaHistoryResult, TokenUsageHistory } from '@/features/types'

interface UsagePageProps {
  history: TokenUsageHistory | null
  channels: Array<{ id: string; name: string; provider?: string }>
  machineQuotaTools?: MachineQuotaTool[]
  quotaHistoryByChannel?: Record<string, QuotaHistoryResult | null>
  selectedQuotaChannelId?: string
  onSelectQuotaChannel?: (channelId: string) => void
  preview?: boolean
}

export function UsagePage({
  history,
  channels,
  machineQuotaTools,
  quotaHistoryByChannel,
  selectedQuotaChannelId,
  onSelectQuotaChannel,
  preview,
}: UsagePageProps) {
  const quotaChannels = machineQuotaTools && machineQuotaTools.length > 0
    ? machineQuotaTools.map((t) => ({
        id: t.channel_id,
        name: channelShortName({ id: t.channel_id, provider: t.channel_id }),
        provider: t.channel_id,
      }))
    : channels
  const [internalChannelId, setInternalChannelId] = useState<string>(quotaChannels[0]?.id ?? '')
  const activeChannelId = selectedQuotaChannelId ?? (quotaChannels.some((c) => c.id === internalChannelId) ? internalChannelId : quotaChannels[0]?.id ?? '')
  const handleSelectChannel = (id: string) => {
    setInternalChannelId(id)
    onSelectQuotaChannel?.(id)
  }

  const quotaResult = activeChannelId ? quotaHistoryByChannel?.[activeChannelId] : undefined
  const isUnavailable = quotaResult === null
  const series = quotaResult ? buildQuotaHistorySeries(quotaResult.readings) : []

  return (
    <div className="cw-shell__page-content">
      <div className="cw-shell__usage-page">
        <div className="cw-shell__usage-page-header">
          <div>
            <h1 className="cw-shell__home-h1">用量</h1>
            <div className="cw-shell__home-timestamp">本机全部用量</div>
          </div>
          {preview && <small className="cw-shell__preview-badge">预览数据</small>}
        </div>
        <UsageOverview variant="page" history={history} channels={channels} />

        <Panel
          title="额度"
          className="cw-shell__usage-quota-panel"
          headerAction={
            quotaChannels.length > 0 ? (
              <div className="ui-usage-overview__channels" role="group" aria-label="额度历史渠道选择">
                {quotaChannels.map((ch) => (
                  <button
                    key={ch.id}
                    type="button"
                    title={ch.name}
                    aria-label={ch.name}
                    aria-pressed={ch.id === activeChannelId}
                    className={`ui-usage-overview__channel-chip ${ch.id === activeChannelId ? 'ui-usage-overview__channel-chip--selected' : ''}`.trim()}
                    onClick={() => handleSelectChannel(ch.id)}
                  >
                    <ChannelIcon id={ch.id} provider={ch.provider} size={14} />
                    <span>{channelShortName(ch)}</span>
                  </button>
                ))}
              </div>
            ) : null
          }
        >
          {isUnavailable ? (
            <div className="cw-shell__home-empty-panel">额度历史暂不可用</div>
          ) : (
            <>
              {series.length > 0 && (
                <ChartLegend
                  className="cw-shell__usage-quota-legend"
                  items={series.map((s) => ({ label: s.windowLabel, color: s.color }))}
                />
              )}
              <LineChart
                series={series.map((s) => ({
                  label: s.windowLabel,
                  color: s.color,
                  segments: s.segments,
                }))}
                yDomain={[0, 100]}
                showYAxis
                height={180}
                emptyLabel="暂无额度历史采样"
              />
            </>
          )}
        </Panel>
      </div>
    </div>
  )
}

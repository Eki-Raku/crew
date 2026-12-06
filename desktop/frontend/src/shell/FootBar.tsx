/** 新外壳 — 脚栏组件（0.6.0 丰富读数）*/
import { ChannelIcon, channelShortName, formatCompactCount, ProgressBar, Readout } from '@/ui'
import type { FooterReading, SnapChannel } from '@/frame/chrome'
import type { MachineQuotaTool, QuotaStatusResult } from '@/features/types'
import { lowestPctFromStatus, physicalChannelId, quotaWindowLabel, selectLowestQuotaReading } from '@/features/quota'

import { quotaRow } from './dashboardData'

interface FootBarProps {
  channels?: SnapChannel[]
  projectId?: string
  quotaByChannel?: Record<string, QuotaStatusResult | null>
  machineQuotaTools?: MachineQuotaTool[]
  now?: Date
  readings: FooterReading[]
  /** 额外数据用于显示更多读数 */
  extraData?: {
    runningCount?: number
    pendingCount?: number
    source?: string
  }
}

function renderMachineQuotaReadouts(tools: MachineQuotaTool[]) {
  return tools.filter((tool) => tool.detected).map((tool) => {
    const lowest = selectLowestQuotaReading(tool.readings)
    const pct = lowest ? Math.max(0, Math.min(100, Math.round(lowest.remaining_fraction * 100))) : null
    const shortName = channelShortName({ id: tool.channel_id, provider: tool.channel_id })
    const text = pct !== null ? `${shortName} ${pct}%` : `${shortName} 未采样`
    const detailText = lowest ? `${quotaWindowLabel(lowest.window, lowest.label)} 剩余 ${pct}%` : '未采样'
    return (
      <Readout
        key={tool.channel_id}
        text={text}
        title={shortName}
        ariaLabel={shortName}
        icon={
          <>
            <ChannelIcon id={tool.channel_id} provider={tool.channel_id} size={14} />
            {pct !== null && (
              <ProgressBar
                className="cw-shell__mini-quota"
                value={pct / 100}
                threshold={{ warning: 0.4, danger: 0.2 }}
              />
            )}
          </>
        }
        details={<div>{detailText}</div>}
      />
    )
  })
}

export function FootBar({ readings, extraData, channels, projectId, quotaByChannel, machineQuotaTools, now = new Date() }: FootBarProps) {
  const hasQuotaReading = readings.some((r) => r.id === 'quota')
  return (
    <div className="cw-shell__foot">
      {readings.map((r) => {
        if (r.id === 'quota' && machineQuotaTools && machineQuotaTools.length > 0) {
          return renderMachineQuotaReadouts(machineQuotaTools)
        }
        if (r.id === 'quota' && channels) return channels.map(channel => {
          const liveStatus = quotaByChannel?.[channel.id] ?? (projectId ? quotaByChannel?.[physicalChannelId(projectId, channel.id)] : undefined)
          const livePct = liveStatus !== undefined ? lowestPctFromStatus(liveStatus) : null
          const liveLowest = liveStatus ? selectLowestQuotaReading(liveStatus.readings) : null
          const { window, description } = quotaRow(channel, now)
          const pct = liveStatus !== undefined ? livePct : (window?.pct ?? null)
          const shortName = channelShortName(channel)
          const text = pct !== null ? `${shortName} ${pct}%` : `${shortName} ${liveStatus !== undefined ? '未采样' : description}`
          const detailText = liveStatus !== undefined
            ? (liveLowest ? `${quotaWindowLabel(liveLowest.window, liveLowest.label)} 剩余 ${pct}%` : '未采样')
            : (r.details.find(detail => detail.label === channel.name)?.value ?? description)
          return <Readout key={channel.id} text={text} title={channel.name} ariaLabel={channel.name}
            icon={
              <>
                <ChannelIcon id={channel.id} provider={channel.provider} size={14} />
                {pct !== null && <ProgressBar className="cw-shell__mini-quota" value={pct / 100}
                  threshold={{ warning: 0.4, danger: 0.2 }} />}
              </>
            }
            details={<div>{detailText}</div>} />
        })
        const details = r.details && r.details.length > 0 && (
          <div className="cw-shell__foot-details">
            <div className="cw-shell__foot-details-title">{r.title}</div>
            {r.details.map((d, i) => (
              <div key={i} className="cw-shell__foot-details-row">
                <span className="cw-shell__foot-details-label">{d.label}:</span> {d.value}
              </div>
            ))}
          </div>
        )
        return (
          <Readout
            key={r.id}
            text={r.short}
            tone={r.tone}
            details={details}
          />
        )
      })}
      {!hasQuotaReading && machineQuotaTools && machineQuotaTools.length > 0 && renderMachineQuotaReadouts(machineQuotaTools)}
      {extraData?.runningCount !== undefined && (
        <Readout
          text={`运行中 ${formatCompactCount(extraData.runningCount)}`}
          tone="neutral"
        />
      )}
      {extraData?.pendingCount !== undefined && extraData.pendingCount > 0 && (
        <Readout
          text={`待办 ${formatCompactCount(extraData.pendingCount)}`}
          tone="warning"
        />
      )}
      {extraData?.source && (
        <Readout
          text={`数据来源: ${extraData.source}`}
          tone="neutral"
        />
      )}
    </div>
  )
}

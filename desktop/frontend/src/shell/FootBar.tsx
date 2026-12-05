/** 新外壳 — 脚栏组件（0.6.0 丰富读数）*/
import { ChannelIcon, ProgressBar, Readout } from '@/ui'
import type { FooterReading, SnapChannel } from '@/frame/chrome'

import { quotaRow } from './dashboardData'

interface FootBarProps {
  channels?: SnapChannel[]
  now?: Date
  readings: FooterReading[]
  /** 额外数据用于显示更多读数 */
  extraData?: {
    runningCount?: number
    pendingCount?: number
    source?: string
  }
}

export function FootBar({ readings, extraData, channels, now = new Date() }: FootBarProps) {
  return (
    <div className="cw-shell__foot">
      {readings.map((r) => {
        if (r.id === 'quota' && channels) return channels.map(channel => {
          const { window, description } = quotaRow(channel, now)
          return <Readout key={channel.id} text={channel.name + ' · ' + (window ? window.pct + '%' : description)}
            icon={
              <>
                <ChannelIcon id={channel.id} provider={channel.provider} size={14} />
                {window && <ProgressBar className="cw-shell__mini-quota" value={window.pct / 100}
                  threshold={{ warning: 0.4, danger: 0.2 }} />}
              </>
            }
            details={<div>{r.details.find(detail => detail.label === channel.name)?.value ?? description}</div>} />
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
      {extraData?.runningCount !== undefined && (
        <Readout
          text={`运行中 ${extraData.runningCount}`}
          tone="neutral"
        />
      )}
      {extraData?.pendingCount !== undefined && extraData.pendingCount > 0 && (
        <Readout
          text={`待办 ${extraData.pendingCount}`}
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

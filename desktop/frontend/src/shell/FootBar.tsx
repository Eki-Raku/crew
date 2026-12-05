/** 新外壳 — 脚栏组件（0.6.0 丰富读数）*/
import { Readout } from '@/ui'
import type { FooterReading } from '@/frame/chrome'

interface FootBarProps {
  readings: FooterReading[]
  /** 额外数据用于显示更多读数 */
  extraData?: {
    runningCount?: number
    pendingCount?: number
    source?: string
  }
}

export function FootBar({ readings, extraData }: FootBarProps) {
  return (
    <div className="cw-shell__foot">
      {readings.map((r) => {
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
          text={`待你处理 ${extraData.pendingCount}`}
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

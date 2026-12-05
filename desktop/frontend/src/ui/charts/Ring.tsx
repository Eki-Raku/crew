/** 环形图（甜甜圈）— 单值环或多段构成环；null → 空环 + 「未知」 */
import type { ReactNode } from 'react'

export interface RingSegment {
  value: number
  label: string
  color: string
}

export interface RingProps {
  /** 单值（0–1）或多段构成数组；null 显示空环 */
  value: number | null | RingSegment[]
  /** 中心大数字 */
  centerLabel?: ReactNode
  /** 中心副标签 */
  centerSubLabel?: string
  /** 环宽度（默认 8） */
  strokeWidth?: number
  /** 尺寸（默认 120） */
  size?: number
  /** null 时的空状态文案 */
  emptyLabel?: string
  /** 单值模式的颜色 */
  color?: string
  className?: string
}

export function Ring({
  value,
  centerLabel,
  centerSubLabel,
  strokeWidth = 8,
  size = 120,
  emptyLabel = '未知',
  color = 'var(--cw-accent)',
  className,
}: RingProps) {
  const isUnknown = value === null
  const radius = (size - strokeWidth) / 2
  const circumference = 2 * Math.PI * radius
  const center = size / 2

  let segments: RingSegment[] = []
  if (!isUnknown) {
    if (typeof value === 'number') {
      segments = [{ value, label: '', color }]
    } else {
      segments = value
    }
  }

  let offset = 0
  const arcs = segments.map((seg, i) => {
    const dashOffset = circumference * (1 - seg.value)
    const arc = (
      <circle
        key={i}
        cx={center}
        cy={center}
        r={radius}
        fill="none"
        stroke={seg.color}
        strokeWidth={strokeWidth}
        strokeDasharray={circumference}
        strokeDashoffset={dashOffset}
        transform={`rotate(${offset * 360 - 90} ${center} ${center})`}
        strokeLinecap="round"
      />
    )
    offset += seg.value
    return arc
  })

  const displayLabel = isUnknown ? emptyLabel : centerLabel

  return (
    <div className={`ui-ring ${className ?? ''}`.trim()} role="img" aria-label={typeof displayLabel === 'string' ? displayLabel : centerSubLabel}>
      <svg width={size} height={size} viewBox={`0 0 ${size} ${size}`}>
        {/* 底轨 */}
        <circle
          cx={center}
          cy={center}
          r={radius}
          fill="none"
          stroke="var(--cw-fill-selected)"
          strokeWidth={strokeWidth}
        />
        {!isUnknown && arcs}
      </svg>
      <div className="ui-ring__center">
        <div className="ui-ring__center-label">{displayLabel}</div>
        {centerSubLabel && <div className="ui-ring__center-sub">{centerSubLabel}</div>}
      </div>
    </div>
  )
}

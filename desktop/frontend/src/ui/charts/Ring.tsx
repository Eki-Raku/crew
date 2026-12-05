/** 环形图（甜甜圈）— 单值环或多段构成环；null → 空环 + 「未知」；自动防溢出 */
import { useId, type ReactNode } from 'react'
import { fitCenterLabel, RING_GAP, RING_LINE, RING_SUB_FONT } from './fitCenterLabel'

export interface RingSegment {
  value: number
  label: string
  color: string
}

export type RingLabelPosition = 'center' | 'side'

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
  /** 标签位置：自动 | center | side */
  labelPosition?: 'auto' | RingLabelPosition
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
  labelPosition = 'auto',
  className,
}: RingProps) {
  const isUnknown = value === null
  const clipId = `ring-clip-${useId().replace(/:/g, '')}`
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
  const displayLabelString = typeof displayLabel === 'string' ? displayLabel : (typeof displayLabel === 'number' ? String(displayLabel) : '')

  // 自动适配标签
  let actualPosition: RingLabelPosition = 'center'
  let adaptedFontSize = 28
  let adaptedText = displayLabelString
  let adaptedShowSublabel = !!centerSubLabel

  if (labelPosition === 'auto' && displayLabelString) {
    const adapted = fitCenterLabel({
      size,
      strokeWidth,
      value: displayLabelString,
      sublabel: centerSubLabel,
    })
    actualPosition = adapted.mode
    adaptedFontSize = adapted.fontSize
    adaptedText = adapted.text
    adaptedShowSublabel = adapted.showSublabel
  } else if (labelPosition !== 'auto') {
    actualPosition = labelPosition
  }

  // center 模式：标签在环内（原布局）
  if (actualPosition === 'center') {
    const innerDiameter = size - 2 * strokeWidth - 4
    // 文字块整体垂直居中
    const blockH = adaptedFontSize * RING_LINE + (adaptedShowSublabel && centerSubLabel ? RING_GAP + RING_SUB_FONT * RING_LINE : 0)
    const valueY = center - blockH / 2 + (adaptedFontSize * RING_LINE) / 2
    const subY = valueY + (adaptedFontSize * RING_LINE) / 2 + RING_GAP + (RING_SUB_FONT * RING_LINE) / 2

    return (
      <div className={`ui-ring ui-ring--label-center ${className ?? ''}`.trim()} role="img" aria-label={typeof displayLabel === 'string' ? displayLabel : centerSubLabel}>
        <svg width={size} height={size} viewBox={`0 0 ${size} ${size}`}>
          <defs>
            <clipPath id={clipId}>
              <circle cx={center} cy={center} r={innerDiameter / 2} />
            </clipPath>
          </defs>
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
          {/* 中心文字 */}
          <g clipPath={`url(#${clipId})`}>
            <text
              x={center}
              y={valueY}
              textAnchor="middle"
              dominantBaseline="central"
              fontSize={adaptedFontSize}
              fontWeight="600"
              fill="var(--cw-text)"
              style={{ fontVariantNumeric: 'tabular-nums' }}
            >
              {adaptedText}
              {!adaptedShowSublabel && centerSubLabel && <title>{centerSubLabel}</title>}
            </text>
            {adaptedShowSublabel && centerSubLabel && (
              <text
                x={center}
                y={subY}
                textAnchor="middle"
                dominantBaseline="central"
                fontSize={RING_SUB_FONT}
                fill="var(--cw-text-2)"
              >
                {centerSubLabel}
              </text>
            )}
          </g>
        </svg>
      </div>
    )
  }

  // side 模式：标签在环右侧
  return (
    <div className={`ui-ring ui-ring--label-side ${className ?? ''}`.trim()} role="img" aria-label={typeof displayLabel === 'string' ? displayLabel : centerSubLabel}>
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
      <div className="ui-ring__side-label">
        <div className="ui-ring__side-value">{displayLabel}</div>
        {centerSubLabel && <div className="ui-ring__side-sub">{centerSubLabel}</div>}
      </div>
    </div>
  )
}

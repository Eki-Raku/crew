/** 进度条 / 额度条（§6A）— 值 0–1 或 null；null 时画虚线空轨 + 文字「未采样」「未知」；长标签自动省略 */

import type { ReactNode } from 'react'

export interface ProgressBarProps {
  /** 进度值 0–1，null 时显示未知状态 */
  value: number | null
  /** 标签（左侧） */
  label?: string
  /** 标签完整提示（tooltip/aria，默认同 label） */
  labelTitle?: string
  /** 标签前置图标 */
  labelIcon?: ReactNode
  /** 阈值，低于此值用 warning/danger 状态色 */
  threshold?: { warning?: number; danger?: number }
  /** null 时的空状态文案，默认「未知」 */
  emptyLabel?: string
  /** 是否显示数值（右侧） */
  showValue?: boolean
  /** 是否显示百分比（右侧），优先级高于 showValue */
  showPercentage?: boolean
  /** 高度（默认 4px） */
  height?: number
  className?: string
}

export function ProgressBar({
  value,
  label,
  labelTitle,
  labelIcon,
  threshold,
  emptyLabel = '未知',
  showValue,
  showPercentage,
  height = 4,
  className,
}: ProgressBarProps) {
  const isUnknown = value === null

  // 阈值着色
  let fillColor = 'var(--cw-text-2)'
  if (!isUnknown && threshold) {
    if (threshold.danger !== undefined && value <= threshold.danger) {
      fillColor = 'var(--cw-status-failed)'
    } else if (threshold.warning !== undefined && value <= threshold.warning) {
      fillColor = 'var(--cw-status-waiting)'
    }
  }

  const pct = isUnknown ? 0 : Math.round(value * 100)
  const displayValue = showPercentage ? `${pct}%` : (showValue && !isUnknown) ? value.toFixed(2) : null

  return (
    <div className={`ui-progress-bar ${className ?? ''}`.trim()} role="img" aria-label={label ? `${label}: ${isUnknown ? emptyLabel : `${pct}%`}` : isUnknown ? emptyLabel : `${pct}%`}>
      {label && (
        <div className="ui-progress-bar__label" title={labelTitle ?? label} aria-label={labelTitle ?? label}>
          {labelIcon && <span className="ui-progress-bar__label-icon">{labelIcon}</span>}
          <span className="ui-progress-bar__label-text">{label}</span>
        </div>
      )}
      <div className="ui-progress-bar__track-wrapper">
        <div className="ui-progress-bar__track" style={{ height }}>
          {isUnknown ? (
            <svg className="ui-progress-bar__empty-pattern" width="100%" height={height} aria-hidden="true">
              <defs>
                <pattern id="dash-pattern" patternUnits="userSpaceOnUse" width="8" height={height}>
                  <line x1="0" y1={height / 2} x2="4" y2={height / 2} stroke="var(--cw-border-strong)" strokeWidth="1" />
                </pattern>
              </defs>
              <rect width="100%" height={height} fill="url(#dash-pattern)" />
            </svg>
          ) : (
            <div className="ui-progress-bar__fill" style={{ width: `${pct}%`, backgroundColor: fillColor }} />
          )}
        </div>
        {isUnknown ? (
          <div className="ui-progress-bar__empty-label">{emptyLabel}</div>
        ) : displayValue ? (
          <div className="ui-progress-bar__value">{displayValue}</div>
        ) : null}
      </div>
    </div>
  )
}

export const QuotaBar = ProgressBar

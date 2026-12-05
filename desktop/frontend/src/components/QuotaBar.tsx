import type { ReactNode } from 'react'

export interface QuotaWindowItem {
  id: string
  /** 窗口与模型组含义，如 "Gemini Models · Weekly Limit" */
  label: string
  /** 0-100 的真实剩余百分比；undefined 表示未知，不绘制伪进度条；0 表示真实的 0% 剩余 */
  remainingPercent?: number
  /** 右侧主数值文本；省略且有 remainingPercent 时自动生成 "剩余 X%"，避免横条与数值不一致 */
  valueText?: string
  /** 重置时间或窗口说明 */
  resetText?: string
  /** 单条数据来源（若列表混有不同来源时可逐条标注） */
  source?: string
  /** 数据是否已过期或超出重置时间 */
  stale?: boolean
  tone?: 'auto' | 'success' | 'warning' | 'danger' | 'neutral'
}

export interface QuotaBarListProps {
  items: QuotaWindowItem[]
  sampledAt?: string
  source?: string
  emptyMessage?: string
  emptyAction?: ReactNode
  className?: string
}

function resolveTone(item: QuotaWindowItem): 'success' | 'warning' | 'danger' | 'neutral' {
  if (item.tone && item.tone !== 'auto') return item.tone
  if (typeof item.remainingPercent !== 'number') return 'neutral'
  if (item.remainingPercent <= 20) return 'danger'
  if (item.remainingPercent <= 40) return 'warning'
  return 'success'
}

function levelTag(percent: number): string {
  if (percent <= 20) return '紧张'
  if (percent <= 40) return '偏低'
  return '充裕'
}

/**
 * 真实渠道额度横条：带明确文字数值、窗口含义与重置时间；
 * 无可归属真实占比时不绘制伪进度条，提供清晰未知提示与可操作入口。
 */
export function QuotaBarList({
  items,
  sampledAt,
  source,
  emptyMessage = '尚未取得可归属的本机实测额度样本。',
  emptyAction,
  className,
}: QuotaBarListProps) {
  if (items.length === 0) {
    return (
      <div className={['cw-quota-empty', className ?? ''].filter(Boolean).join(' ')}>
        <div className="cw-quota-empty__text">{emptyMessage}</div>
        {emptyAction ? <div className="cw-quota-empty__action">{emptyAction}</div> : null}
      </div>
    )
  }

  return (
    <div className={['cw-quota-list', className ?? ''].filter(Boolean).join(' ')}>
      {items.map((item) => {
        const tone = resolveTone(item)
        const hasPercent = typeof item.remainingPercent === 'number' && Number.isFinite(item.remainingPercent)
        const clamped = hasPercent ? Math.max(0, Math.min(100, Math.round(item.remainingPercent as number))) : 0
        const displayValue = item.valueText ?? (hasPercent ? `剩余 ${clamped}%` : '未知')
        return (
          <div key={item.id} className="cw-quota-item">
            <div className="cw-quota-item__head">
              <span className="cw-quota-item__label">{item.label}</span>
              <span className={['cw-quota-item__value', `cw-quota-item__value--${tone}`].join(' ')}>
                {displayValue}
                {hasPercent ? <span className="cw-quota-item__tag">（{levelTag(clamped)}）</span> : null}
                {item.stale ? <span className="cw-quota-item__stale">已过期</span> : null}
              </span>
            </div>
            {hasPercent ? (
              <div
                className="cw-quota-item__track"
                role="meter"
                aria-label={item.label}
                aria-valuemin={0}
                aria-valuemax={100}
                aria-valuenow={clamped}
                aria-valuetext={displayValue}
              >
                <div
                  className={['cw-quota-item__fill', `cw-quota-item__fill--${tone}`].join(' ')}
                  style={{ width: `${clamped}%` }}
                />
              </div>
            ) : null}
            {item.resetText || item.source ? (
              <div className="cw-quota-item__meta">
                {item.resetText ? <span>{item.resetText}</span> : null}
                {item.source ? <span>来源：{item.source}</span> : null}
              </div>
            ) : null}
          </div>
        )
      })}
      {sampledAt || source ? (
        <div className="cw-quota-footer">
          {sampledAt ? <span>采样：{sampledAt}</span> : null}
          {source ? <span>来源：{source}</span> : null}
        </div>
      ) : null}
    </div>
  )
}

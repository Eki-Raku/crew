import type { ReactNode } from 'react'

export interface ProgressProps {
  /** 0-100；不传则为不确定进度 */
  value?: number
  label?: ReactNode
  /** 右侧补充文字，例如「3/5」 */
  meta?: ReactNode
  tone?: 'accent' | 'success' | 'warning' | 'danger'
  size?: 'sm' | 'md'
  className?: string
}

export function Progress({ value, label, meta, tone = 'accent', size = 'md', className }: ProgressProps) {
  const indeterminate = value === undefined
  const clamped = indeterminate ? 0 : Math.min(100, Math.max(0, value))
  const classes = [
    'cw-progress',
    tone !== 'accent' ? `cw-progress--${tone}` : '',
    size === 'sm' ? 'cw-progress--sm' : '',
    indeterminate ? 'cw-progress--indeterminate' : '',
    className ?? '',
  ]
    .filter(Boolean)
    .join(' ')

  return (
    <div className={classes}>
      {label || meta ? (
        <div className="cw-progress__meta">
          <span>{label}</span>
          <span>{indeterminate ? meta ?? '进行中' : meta ?? `${Math.round(clamped)}%`}</span>
        </div>
      ) : null}
      <div
        className="cw-progress__track"
        role="progressbar"
        aria-label={typeof label === 'string' ? label : '进度'}
        aria-valuemin={indeterminate ? undefined : 0}
        aria-valuemax={indeterminate ? undefined : 100}
        aria-valuenow={indeterminate ? undefined : Math.round(clamped)}
      >
        <div className="cw-progress__bar" style={indeterminate ? undefined : { width: `${clamped}%` }} />
      </div>
    </div>
  )
}

export type StageStatus = 'done' | 'current' | 'pending' | 'error'

export interface StageTrackItem {
  key: string
  label: string
  meta?: string
  status: StageStatus
}

export interface StageTrackProps {
  items: StageTrackItem[]
  ariaLabel?: string
  className?: string
}

const SYMBOL: Record<StageStatus, string> = {
  done: '✓',
  current: '●',
  pending: '',
  error: '!',
}

/** 紧凑单行阶段轨迹：极低垂直占高，不折行挤压对话工作区。 */
export function StageTrack({ items, ariaLabel, className }: StageTrackProps) {
  return (
    <ol className={['cw-stage-track', className ?? ''].filter(Boolean).join(' ')} aria-label={ariaLabel ?? '当前阶段轨迹'}>
      {items.map((item, idx) => (
        <li
          key={item.key}
          className={['cw-stage-track__item', `cw-stage-track__item--${item.status}`].join(' ')}
          aria-current={item.status === 'current' ? 'step' : undefined}
        >
          <span className="cw-stage-track__dot" aria-hidden="true">
            {SYMBOL[item.status] || idx + 1}
          </span>
          <span className="cw-stage-track__text">
            <span className="cw-stage-track__label">{item.label}</span>
            {item.meta ? <span className="cw-stage-track__meta">{item.meta}</span> : null}
          </span>
          {idx < items.length - 1 ? <span className="cw-stage-track__line" aria-hidden="true" /> : null}
        </li>
      ))}
    </ol>
  )
}

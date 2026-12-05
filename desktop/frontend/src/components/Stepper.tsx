import type { ReactNode } from 'react'

export type StepStatus = 'pending' | 'current' | 'done' | 'error' | 'blocked'

export interface StepItem {
  key: string
  label: ReactNode
  description?: ReactNode
  status?: StepStatus
  disabled?: boolean
}

export interface StepperProps {
  items: StepItem[]
  /** 传入则步骤可点击，用于回看已完成阶段 */
  onSelect?: (key: string) => void
  ariaLabel?: string
  className?: string
}

const MARK: Record<StepStatus, string> = {
  pending: '',
  current: '',
  done: '✓',
  error: '!',
  blocked: '',
}

export function Stepper({ items, onSelect, ariaLabel, className }: StepperProps) {
  return (
    <ol className={['cw-stepper', className ?? ''].filter(Boolean).join(' ')} aria-label={ariaLabel ?? '流程步骤'}>
      {items.map((item, index) => {
        const status = item.status ?? 'pending'
        const clickable = Boolean(onSelect) && !item.disabled
        const content = (
          <>
            <span className="cw-stepper__index" aria-hidden="true">
              {MARK[status] || index + 1}
            </span>
            <span className="cw-stepper__body">
              <span className="cw-stepper__label">{item.label}</span>
              {item.description ? <span className="cw-stepper__description">{item.description}</span> : null}
            </span>
          </>
        )
        const classes = [
          'cw-stepper__step',
          status !== 'pending' ? `cw-stepper__step--${status}` : '',
          clickable ? 'cw-stepper__step--button' : '',
        ]
          .filter(Boolean)
          .join(' ')

        return (
          <li key={item.key} style={{ display: 'contents' }}>
            {clickable ? (
              <button
                type="button"
                className={classes}
                aria-current={status === 'current' ? 'step' : undefined}
                disabled={item.disabled}
                onClick={() => onSelect?.(item.key)}
              >
                {content}
              </button>
            ) : (
              <div className={classes} aria-current={status === 'current' ? 'step' : undefined}>
                {content}
              </div>
            )}
          </li>
        )
      })}
    </ol>
  )
}

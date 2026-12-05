import type { ReactNode } from 'react'

export type ChecklistStatus = 'unknown' | 'pass' | 'fail' | 'pending'

export interface ChecklistItem {
  key: string
  label: ReactNode
  description?: ReactNode
  status?: ChecklistStatus
  meta?: ReactNode
}

export interface ChecklistProps {
  items: ChecklistItem[]
  /** 传入则条目可点击切换，用于签收前逐条核对 */
  onToggle?: (key: string, next: ChecklistStatus) => void
  ariaLabel?: string
  className?: string
}

const MARK: Record<ChecklistStatus, string> = {
  unknown: '',
  pass: '✓',
  fail: '✕',
  pending: '…',
}

const NEXT: Record<ChecklistStatus, ChecklistStatus> = {
  unknown: 'pass',
  pass: 'fail',
  fail: 'pending',
  pending: 'unknown',
}

const TEXT: Record<ChecklistStatus, string> = {
  unknown: '未核对',
  pass: '已满足',
  fail: '未满足',
  pending: '待确认',
}

export function Checklist({ items, onToggle, ariaLabel, className }: ChecklistProps) {
  return (
    <ul className={['cw-checklist', className ?? ''].filter(Boolean).join(' ')} aria-label={ariaLabel ?? '验收条件'}>
      {items.map((item) => {
        const status = item.status ?? 'unknown'
        const mark = (
          <span className="cw-checklist__mark" aria-hidden="true">
            {MARK[status]}
          </span>
        )
        const body = (
          <span className="cw-checklist__body">
            <span className="cw-checklist__label">{item.label}</span>
            {item.description ? <span className="cw-checklist__description">{item.description}</span> : null}
          </span>
        )
        return (
          <li
            key={item.key}
            className={['cw-checklist__item', status !== 'unknown' ? `cw-checklist__item--${status}` : '']
              .filter(Boolean)
              .join(' ')}
          >
            {onToggle ? (
              <button
                type="button"
                className="cw-checklist__button"
                onClick={() => onToggle(item.key, NEXT[status])}
                aria-label={`${typeof item.label === 'string' ? item.label : '条目'}：${TEXT[status]}，点击切换`}
              >
                {mark}
                {body}
              </button>
            ) : (
              <>
                {mark}
                {body}
              </>
            )}
            {item.meta ? <span className="cw-checklist__meta">{item.meta}</span> : null}
          </li>
        )
      })}
    </ul>
  )
}

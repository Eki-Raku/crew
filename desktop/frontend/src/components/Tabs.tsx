import { useRef } from 'react'
import type { KeyboardEvent, ReactNode } from 'react'

export interface TabItem {
  key: string
  label: ReactNode
  icon?: ReactNode
  /** 右侧计数或徽标 */
  badge?: ReactNode
  disabled?: boolean
}

export interface TabsProps {
  items: TabItem[]
  value: string
  onChange: (key: string) => void
  /** underline：页内主导航；segmented：局部切换 */
  variant?: 'underline' | 'segmented'
  ariaLabel?: string
  className?: string
}

export function Tabs({ items, value, onChange, variant = 'underline', ariaLabel, className }: TabsProps) {
  const refs = useRef<Record<string, HTMLButtonElement | null>>({})
  const enabled = items.filter((item) => !item.disabled)

  const focusAt = (index: number) => {
    const target = enabled[(index + enabled.length) % enabled.length]
    if (!target) return
    refs.current[target.key]?.focus()
    onChange(target.key)
  }

  const onKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    if (enabled.length === 0) return
    const current = enabled.findIndex((item) => item.key === value)
    const base = current === -1 ? 0 : current
    if (event.key === 'ArrowRight' || event.key === 'ArrowDown') {
      event.preventDefault()
      focusAt(base + 1)
    } else if (event.key === 'ArrowLeft' || event.key === 'ArrowUp') {
      event.preventDefault()
      focusAt(base - 1)
    } else if (event.key === 'Home') {
      event.preventDefault()
      focusAt(0)
    } else if (event.key === 'End') {
      event.preventDefault()
      focusAt(enabled.length - 1)
    }
  }

  return (
    <div
      className={['cw-tabs', variant === 'segmented' ? 'cw-tabs--segmented' : '', className ?? ''].filter(Boolean).join(' ')}
      role="tablist"
      aria-label={ariaLabel}
      onKeyDown={onKeyDown}
    >
      {items.map((item) => {
        const selected = item.key === value
        return (
          <button
            key={item.key}
            ref={(node) => {
              refs.current[item.key] = node
            }}
            type="button"
            role="tab"
            className="cw-tabs__tab"
            aria-selected={selected}
            aria-disabled={item.disabled || undefined}
            tabIndex={selected ? 0 : -1}
            disabled={item.disabled}
            onClick={() => {
              if (!item.disabled) onChange(item.key)
            }}
          >
            {item.icon ? (
              <span className="cw-tabs__icon" aria-hidden="true">
                {item.icon}
              </span>
            ) : null}
            <span>{item.label}</span>
            {item.badge ? <span>{item.badge}</span> : null}
          </button>
        )
      })}
    </div>
  )
}

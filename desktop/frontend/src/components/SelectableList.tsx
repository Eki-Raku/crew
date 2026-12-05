import { useRef } from 'react'
import type { KeyboardEvent, ReactNode } from 'react'

export interface SelectableListItem {
  id: string
  title: ReactNode
  subtitle?: ReactNode
  badge?: ReactNode
  meta?: ReactNode
  trailing?: ReactNode
  disabled?: boolean
}

export interface SelectableListProps {
  items: SelectableListItem[]
  selectedId?: string
  onSelect: (id: string) => void
  ariaLabel?: string
  empty?: ReactNode
  /** 可选：紧凑单行高密度模式，适合 7 条以上任务在首屏与轨迹同屏展示 */
  compact?: boolean
  /** 可选：限制列表最大高度并启用内部滚动（如 220 或 "220px"），避免长列表挤走下方主轨迹 */
  maxHeight?: number | string
  className?: string
}

/**
 * 桌面级高密度可交互列表（role="listbox"）：
 * 支持键盘上下方向键、Home/End、Enter/Space 切换焦点与选中，
 * 当前选中项具备左侧 3px 指示条与 ▸ 符号（非仅靠颜色区分）。
 */
export function SelectableList({
  items,
  selectedId,
  onSelect,
  ariaLabel = '可选择列表',
  empty,
  compact = false,
  maxHeight,
  className,
}: SelectableListProps) {
  const rowRefs = useRef<Array<HTMLButtonElement | null>>([])

  if (items.length === 0) {
    return empty ? <>{empty}</> : null
  }

  const moveFocus = (fromIndex: number, delta: number) => {
    const count = items.length
    for (let step = 1; step <= count; step += 1) {
      const next = (fromIndex + delta * step + count) % count
      if (!items[next].disabled) {
        rowRefs.current[next]?.focus()
        onSelect(items[next].id)
        return
      }
    }
  }

  const handleKeyDown = (event: KeyboardEvent<HTMLButtonElement>, index: number) => {
    if (event.key === 'ArrowDown') {
      event.preventDefault()
      moveFocus(index, 1)
    } else if (event.key === 'ArrowUp') {
      event.preventDefault()
      moveFocus(index, -1)
    } else if (event.key === 'Home') {
      event.preventDefault()
      const first = items.findIndex((i) => !i.disabled)
      if (first >= 0) {
        rowRefs.current[first]?.focus()
        onSelect(items[first].id)
      }
    } else if (event.key === 'End') {
      event.preventDefault()
      for (let i = items.length - 1; i >= 0; i -= 1) {
        if (!items[i].disabled) {
          rowRefs.current[i]?.focus()
          onSelect(items[i].id)
          return
        }
      }
    }
  }

  const resolvedMaxHeight = typeof maxHeight === 'number' ? `${maxHeight}px` : maxHeight

  return (
    <div
      className={[
        'cw-list',
        compact ? 'cw-list--compact' : '',
        resolvedMaxHeight ? 'cw-list--scrollable' : '',
        className ?? '',
      ]
        .filter(Boolean)
        .join(' ')}
      style={resolvedMaxHeight ? { maxHeight: resolvedMaxHeight } : undefined}
      role="listbox"
      aria-label={ariaLabel}
    >
      {items.map((item, index) => {
        const selected = item.id === selectedId
        return (
          <button
            key={item.id}
            ref={(el) => {
              rowRefs.current[index] = el
            }}
            type="button"
            role="option"
            aria-selected={selected}
            disabled={item.disabled}
            className={['cw-list__row', selected ? 'cw-list__row--selected' : ''].filter(Boolean).join(' ')}
            onClick={() => onSelect(item.id)}
            onKeyDown={(e) => handleKeyDown(e, index)}
          >
            <span className="cw-list__main">
              <span className="cw-list__title-row">
                <span className="cw-list__mark" aria-hidden="true">
                  {selected ? '▸' : '·'}
                </span>
                <span className="cw-list__title">{item.title}</span>
                {item.badge}
              </span>
              {item.subtitle ? <span className="cw-list__subtitle">{item.subtitle}</span> : null}
              {item.meta ? <span className="cw-list__meta">{item.meta}</span> : null}
            </span>
            {item.trailing ? <span className="cw-list__trailing">{item.trailing}</span> : null}
          </button>
        )
      })}
    </div>
  )
}

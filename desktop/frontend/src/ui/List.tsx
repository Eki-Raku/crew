/** List & Row 组件（§6.10，roving tabindex） */
import { type ReactNode, useRef, useImperativeHandle, forwardRef, type KeyboardEvent } from 'react'
import './ui.css'

export interface RowProps {
  id: string
  title: ReactNode
  secondary?: ReactNode
  trailing?: ReactNode
  actions?: ReactNode
  selected?: boolean
  disabled?: boolean
  onClick?: () => void
  twoLine?: boolean
}

export function Row({
  id,
  title,
  secondary,
  trailing,
  actions,
  selected = false,
  disabled = false,
  onClick,
  twoLine = false,
}: RowProps) {
  const className = ['ui-row', twoLine ? 'ui-row--two-line' : '']
    .filter(Boolean)
    .join(' ')

  const rowContent = twoLine ? (
    <button
      type="button"
      role="option"
      className={className}
      data-row-id={id}
      aria-selected={selected}
      aria-disabled={disabled}
      onClick={disabled ? undefined : onClick}
      tabIndex={-1}
    >
      <div className="ui-row__content">
        <div className="ui-row__title">{title}</div>
        {secondary && <div className="ui-row__secondary">{secondary}</div>}
      </div>
      {trailing && <div className="ui-row__trailing">{trailing}</div>}
    </button>
  ) : (
    <button
      type="button"
      role="option"
      className={className}
      data-row-id={id}
      aria-selected={selected}
      aria-disabled={disabled}
      onClick={disabled ? undefined : onClick}
      tabIndex={-1}
    >
      <div className="ui-row__content">
        {title}
        {secondary && (
          <>
            {(typeof secondary === 'string' || typeof secondary === 'number') && (
              <span className="ui-row__separator">·</span>
            )}
            {secondary}
          </>
        )}
      </div>
      {trailing && <div className="ui-row__trailing">{trailing}</div>}
    </button>
  )

  if (actions) {
    return (
      <div className="ui-row-wrap">
        {rowContent}
        {actions}
      </div>
    )
  }

  return rowContent
}

export interface ListHandle {
  focusRow: (id: string) => void
}

export interface ListProps {
  children: ReactNode
  onSelectionChange?: (id: string) => void
  'aria-label'?: string
  groupTitle?: string
  groupCount?: number
}

export const List = forwardRef<ListHandle, ListProps>(
  ({ children, onSelectionChange, 'aria-label': ariaLabel, groupTitle, groupCount }, ref) => {
    const listRef = useRef<HTMLDivElement>(null)

    useImperativeHandle(ref, () => ({
      focusRow: (id: string) => {
        const item = listRef.current?.querySelector(`[role="option"][data-row-id="${id}"]`) as HTMLElement
        item?.focus()
      },
    }))

    const handleKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
      if (!listRef.current) return

      const items = Array.from(listRef.current.querySelectorAll('[role="option"]')) as HTMLElement[]
      const enabledItems = items.filter((item) => item.getAttribute('aria-disabled') !== 'true')

      if (enabledItems.length === 0) return

      const currentIndex = enabledItems.findIndex((item) => item === document.activeElement)
      let targetIndex = currentIndex

      if (event.key === 'ArrowDown') {
        event.preventDefault()
        targetIndex = currentIndex === -1 ? 0 : (currentIndex + 1) % enabledItems.length
      } else if (event.key === 'ArrowUp') {
        event.preventDefault()
        targetIndex = currentIndex === -1 ? 0 : (currentIndex - 1 + enabledItems.length) % enabledItems.length
      } else if (event.key === 'Home') {
        event.preventDefault()
        targetIndex = 0
      } else if (event.key === 'End') {
        event.preventDefault()
        targetIndex = enabledItems.length - 1
      } else if (event.key === 'Enter' || event.key === ' ') {
        event.preventDefault()
        // If no item is focused, focus the first one
        targetIndex = currentIndex === -1 ? 0 : currentIndex
      } else {
        return
      }

      const targetItem = enabledItems[targetIndex]
      if (targetItem) {
        targetItem.focus()
        const id = targetItem.getAttribute('data-row-id')
        if (id && onSelectionChange) {
          onSelectionChange(id)
        }
      }
    }

    return (
      <div
        ref={listRef}
        role="listbox"
        aria-label={ariaLabel}
        className="ui-list"
        onKeyDown={handleKeyDown}
        tabIndex={0}
      >
        {groupTitle && (
          <div className="ui-list__group-title">
            <span>{groupTitle}</span>
            {groupCount !== undefined && <span>{groupCount}</span>}
          </div>
        )}
        {children}
      </div>
    )
  }
)

List.displayName = 'List'

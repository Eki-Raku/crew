/** Select 单选下拉组件（基于 @radix-ui/react-popover，§18.8） */
import { useEffect, useRef, useState, type KeyboardEvent, type ReactNode, type Ref } from 'react'
import * as RadixPopover from '@radix-ui/react-popover'
import { IconCheck, IconChevronDown } from './icons'
import './ui.css'

export interface SelectOption {
  value: string
  label: string
  icon?: ReactNode
  meta?: string
  title?: string
  disabled?: boolean
}

export interface SelectProps {
  id?: string
  value: string
  options: SelectOption[]
  onChange: (value: string) => void
  placeholder?: string
  disabled?: boolean
  error?: boolean
  emptyLabel?: string
  emptyAction?: ReactNode
  'aria-label'?: string
  'aria-describedby'?: string
  'aria-required'?: boolean
  'aria-invalid'?: boolean
  ref?: Ref<HTMLButtonElement>
}

export function Select({
  id,
  value,
  options,
  onChange,
  placeholder = '请选择',
  disabled = false,
  error = false,
  emptyLabel = '暂无可选项',
  emptyAction,
  'aria-label': ariaLabel,
  'aria-describedby': ariaDescribedby,
  'aria-required': ariaRequired,
  'aria-invalid': ariaInvalid,
  ref,
}: SelectProps) {
  const [open, setOpen] = useState(false)
  const [activeIndex, setActiveIndex] = useState(-1)
  const triggerRef = useRef<HTMLButtonElement | null>(null)
  const listRef = useRef<HTMLDivElement | null>(null)

  const assignTriggerRef = (node: HTMLButtonElement | null) => {
    triggerRef.current = node
    if (typeof ref === 'function') {
      ref(node)
    } else if (ref && typeof ref === 'object') {
      (ref as { current: HTMLButtonElement | null }).current = node
    }
  }

  const selected = options.find((opt) => opt.value === value)

  const findNextEnabled = (start: number, delta: 1 | -1): number => {
    if (options.length === 0) return -1
    let idx = start
    for (let step = 0; step < options.length; step++) {
      idx = (idx + delta + options.length) % options.length
      if (!options[idx].disabled) return idx
    }
    return -1
  }

  const firstEnabled = () => options.findIndex((opt) => !opt.disabled)
  const lastEnabled = () => {
    for (let i = options.length - 1; i >= 0; i--) {
      if (!options[i].disabled) return i
    }
    return -1
  }

  useEffect(() => {
    if (!open) return
    const currentIdx = options.findIndex((opt) => opt.value === value && !opt.disabled)
    setActiveIndex(currentIdx >= 0 ? currentIdx : firstEnabled())
  }, [open, value, options])

  const selectIndex = (index: number) => {
    const opt = options[index]
    if (!opt || opt.disabled) return
    onChange(opt.value)
    setOpen(false)
    triggerRef.current?.focus()
  }

  const handleKeyDown = (e: KeyboardEvent<HTMLElement>) => {
    if (disabled) return
    if (e.key === 'Escape' && open) {
      e.preventDefault()
      e.stopPropagation()
      setOpen(false)
      triggerRef.current?.focus()
      return
    }
    if (!open) {
      if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
        e.preventDefault()
        setOpen(true)
      }
      return
    }

    switch (e.key) {
      case 'ArrowDown': {
        e.preventDefault()
        setActiveIndex((prev) => findNextEnabled(prev < 0 ? -1 : prev, 1))
        break
      }
      case 'ArrowUp': {
        e.preventDefault()
        setActiveIndex((prev) => findNextEnabled(prev < 0 ? 0 : prev, -1))
        break
      }
      case 'Home': {
        e.preventDefault()
        setActiveIndex(firstEnabled())
        break
      }
      case 'End': {
        e.preventDefault()
        setActiveIndex(lastEnabled())
        break
      }
      case 'Enter':
      case ' ': {
        if (activeIndex >= 0) {
          e.preventDefault()
          selectIndex(activeIndex)
        }
        break
      }
    }
  }

  return (
    <RadixPopover.Root open={open} onOpenChange={(next) => !disabled && setOpen(next)}>
      <RadixPopover.Trigger asChild>
        <button
          ref={assignTriggerRef}
          id={id}
          type="button"
          className={`ui-select__trigger${error ? ' ui-select__trigger--error' : ''}`}
          disabled={disabled}
          title={selected?.title}
          aria-label={ariaLabel}
          aria-haspopup="listbox"
          aria-expanded={open}
          aria-invalid={ariaInvalid ?? (error || undefined)}
          aria-required={ariaRequired}
          aria-describedby={ariaDescribedby}
          onKeyDown={handleKeyDown}
        >
          <span className="ui-select__value">
            {selected ? (
              <>
                {selected.icon && <span className="ui-select__icon">{selected.icon}</span>}
                <span className="ui-select__label">{selected.label}</span>
                {selected.meta && <span className="ui-select__meta">{selected.meta}</span>}
              </>
            ) : (
              <span className="ui-select__placeholder">{placeholder}</span>
            )}
          </span>
          <IconChevronDown size={14} className="ui-select__chevron" />
        </button>
      </RadixPopover.Trigger>
      <RadixPopover.Portal>
        <RadixPopover.Content
          className="ui-select__content"
          sideOffset={4}
          align="start"
          onOpenAutoFocus={(e) => {
            e.preventDefault()
            listRef.current?.focus()
          }}
          onEscapeKeyDown={(e) => {
            e.stopPropagation()
            setOpen(false)
            triggerRef.current?.focus()
          }}
        >
          <div
            ref={listRef}
            role="listbox"
            tabIndex={-1}
            className="ui-select__list"
            aria-label={ariaLabel}
            onKeyDown={handleKeyDown}
          >
            {options.length === 0 ? (
              <div className="ui-select__empty">
                <span>{emptyLabel}</span>
                {emptyAction}
              </div>
            ) : (
              options.map((opt, idx) => {
                const isSelected = opt.value === value
                const isActive = idx === activeIndex
                const itemClasses = [
                  'ui-select__option',
                  isSelected ? 'ui-select__option--selected' : '',
                  isActive ? 'ui-select__option--active' : '',
                  opt.disabled ? 'ui-select__option--disabled' : '',
                ]
                  .filter(Boolean)
                  .join(' ')

                return (
                  <div
                    key={opt.value}
                    role="option"
                    aria-selected={isSelected}
                    aria-disabled={opt.disabled || undefined}
                    title={opt.title}
                    className={itemClasses}
                    onMouseEnter={() => !opt.disabled && setActiveIndex(idx)}
                    onClick={() => !opt.disabled && selectIndex(idx)}
                  >
                    <span className="ui-select__option-check" aria-hidden="true">
                      {isSelected ? <IconCheck size={14} /> : null}
                    </span>
                    {opt.icon && <span className="ui-select__icon">{opt.icon}</span>}
                    <span className="ui-select__option-label">{opt.label}</span>
                    {opt.meta && <span className="ui-select__meta">{opt.meta}</span>}
                  </div>
                )
              })
            )}
          </div>
        </RadixPopover.Content>
      </RadixPopover.Portal>
    </RadixPopover.Root>
  )
}

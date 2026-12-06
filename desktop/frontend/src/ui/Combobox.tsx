/** Combobox 组合输入框（候选列表 + 自由手填，§18.8） */
import { useMemo, useRef, useState, type KeyboardEvent, type ReactNode, type Ref } from 'react'
import * as RadixPopover from '@radix-ui/react-popover'
import { IconCheck, IconChevronDown } from './icons'
import './ui.css'

export interface ComboboxOption {
  value: string
  label?: string
  description?: string
}

export interface ComboboxProps {
  id?: string
  value: string
  onChange: (value: string) => void
  onBlur?: () => void
  options: ComboboxOption[]
  loading?: boolean
  loadingText?: string
  emptyHint?: string
  placeholder?: string
  disabled?: boolean
  error?: boolean
  hideValueSlug?: boolean
  strictFilter?: boolean
  selectedValue?: string
  emptyContent?: ReactNode
  footer?: ReactNode
  onSelectOption?: (option: ComboboxOption) => void
  'aria-describedby'?: string
  'aria-invalid'?: boolean
  'aria-required'?: boolean
  'aria-label'?: string
  ref?: Ref<HTMLInputElement>
}

export function Combobox({
  id,
  value,
  onChange,
  onBlur,
  options,
  loading = false,
  loadingText = '正在读取候选…',
  emptyHint,
  placeholder,
  disabled = false,
  error = false,
  hideValueSlug = false,
  strictFilter = false,
  selectedValue,
  emptyContent,
  footer,
  onSelectOption,
  'aria-describedby': ariaDescribedby,
  'aria-invalid': ariaInvalid,
  'aria-required': ariaRequired,
  'aria-label': ariaLabel,
  ref,
}: ComboboxProps) {
  const [open, setOpen] = useState(false)
  const [activeIndex, setActiveIndex] = useState(-1)
  const inputRef = useRef<HTMLInputElement | null>(null)

  const assignInputRef = (node: HTMLInputElement | null) => {
    inputRef.current = node
    if (typeof ref === 'function') {
      ref(node)
    } else if (ref && typeof ref === 'object') {
      (ref as { current: HTMLInputElement | null }).current = node
    }
  }

  const hasCandidates = options.length > 0 || loading || Boolean(emptyContent) || Boolean(footer)

  const filtered = useMemo(() => {
    const needle = value.trim().toLowerCase()
    if (!needle) return options
    const matched = options.filter((opt) => {
      const label = (opt.label ?? opt.value).toLowerCase()
      return opt.value.toLowerCase().includes(needle) || label.includes(needle)
    })
    if (strictFilter) return matched
    return matched.length > 0 ? matched : options
  }, [options, value, strictFilter])

  const selectOption = (opt: ComboboxOption) => {
    if (onSelectOption) {
      onSelectOption(opt)
    } else {
      onChange(opt.value)
    }
    setOpen(false)
    setActiveIndex(-1)
    inputRef.current?.focus()
  }

  const handleKeyDown = (e: KeyboardEvent<HTMLInputElement>) => {
    if (disabled) return
    if (e.key === 'Escape' && open) {
      e.preventDefault()
      e.stopPropagation()
      setOpen(false)
      setActiveIndex(-1)
      return
    }
    if (e.key === 'ArrowDown') {
      if (!hasCandidates) return
      e.preventDefault()
      if (!open) {
        setOpen(true)
        setActiveIndex(0)
      } else if (filtered.length > 0) {
        setActiveIndex((prev) => (prev + 1) % filtered.length)
      }
      return
    }
    if (e.key === 'ArrowUp' && open && filtered.length > 0) {
      e.preventDefault()
      setActiveIndex((prev) => (prev <= 0 ? filtered.length - 1 : prev - 1))
      return
    }
    if (e.key === 'Enter' && open && activeIndex >= 0 && filtered[activeIndex]) {
      e.preventDefault()
      selectOption(filtered[activeIndex])
    }
  }

  const inputClasses = [
    'ui-text-input',
    'ui-combobox__input',
    hasCandidates ? 'ui-combobox__input--with-toggle' : '',
    error ? 'ui-text-input--error' : '',
  ]
    .filter(Boolean)
    .join(' ')

  return (
    <div className="ui-combobox">
      <RadixPopover.Root open={open && hasCandidates} onOpenChange={setOpen}>
        <RadixPopover.Anchor asChild>
          <div className="ui-combobox__control">
            <input
              ref={assignInputRef}
              id={id}
              type="text"
              role="combobox"
              aria-autocomplete="list"
              aria-expanded={open && hasCandidates}
              aria-label={ariaLabel}
              aria-describedby={ariaDescribedby}
              aria-invalid={ariaInvalid ?? (error || undefined)}
              aria-required={ariaRequired}
              className={inputClasses}
              value={value}
              placeholder={placeholder}
              disabled={disabled}
              onChange={(e) => {
                onChange(e.target.value)
                if (hasCandidates && !open) setOpen(true)
              }}
              onFocus={() => {
                if (hasCandidates) setOpen(true)
              }}
              onBlur={() => {
                onBlur?.()
              }}
              onKeyDown={handleKeyDown}
            />
            {hasCandidates && (
              <button
                type="button"
                tabIndex={-1}
                disabled={disabled}
                aria-label="展开候选列表"
                className="ui-combobox__toggle"
                onMouseDown={(e) => e.preventDefault()}
                onClick={() => {
                  setOpen((prev) => !prev)
                  inputRef.current?.focus()
                }}
              >
                <IconChevronDown size={14} />
              </button>
            )}
          </div>
        </RadixPopover.Anchor>

        <RadixPopover.Portal>
          <RadixPopover.Content
            className="ui-combobox__content"
            sideOffset={4}
            align="start"
            onOpenAutoFocus={(e) => e.preventDefault()}
            onEscapeKeyDown={(e) => {
              e.stopPropagation()
              setOpen(false)
            }}
          >
            {loading ? (
              <div className="ui-combobox__status">{loadingText}</div>
            ) : filtered.length === 0 ? (
              emptyContent ?? <div className="ui-combobox__status">{emptyHint || '暂无候选'}</div>
            ) : (
              <div role="listbox" className="ui-combobox__list">
                {filtered.map((opt, idx) => {
                  const isSelected = opt.value === (selectedValue ?? value)
                  const isActive = idx === activeIndex
                  return (
                    <div
                      key={opt.value}
                      role="option"
                      aria-selected={isSelected}
                      className={[
                        'ui-combobox__option',
                        isSelected ? 'ui-combobox__option--selected' : '',
                        isActive ? 'ui-combobox__option--active' : '',
                      ]
                        .filter(Boolean)
                        .join(' ')}
                      onMouseDown={(e) => e.preventDefault()}
                      onMouseEnter={() => setActiveIndex(idx)}
                      onClick={() => selectOption(opt)}
                    >
                      <span className="ui-select__option-check" aria-hidden="true">
                        {isSelected ? <IconCheck size={14} /> : null}
                      </span>
                      <div className="ui-combobox__option-text">
                        <div className="ui-combobox__option-head">
                          <span className="ui-combobox__option-label">{opt.label ?? opt.value}</span>
                          {!hideValueSlug && <code className="ui-combobox__option-slug">{opt.value}</code>}
                        </div>
                        {opt.description && (
                          <div className="ui-combobox__option-desc" title={opt.description}>
                            {opt.description}
                          </div>
                        )}
                      </div>
                    </div>
                  )
                })}
              </div>
            )}
            {footer}
          </RadixPopover.Content>
        </RadixPopover.Portal>
      </RadixPopover.Root>

      {!loading && options.length === 0 && emptyHint && (
        <div className="ui-combobox__empty-hint">{emptyHint}</div>
      )}
    </div>
  )
}

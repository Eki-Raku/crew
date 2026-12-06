/** 分段控件 — 2–4 项，高 26（§6.5） */
import { useRef, type KeyboardEvent } from 'react'

export interface SegmentedControlOption {
  value: string
  label: string
}

export interface SegmentedControlProps {
  id?: string
  value: string
  options: SegmentedControlOption[]
  onChange: (value: string) => void
  disabled?: boolean
  className?: string
  'aria-label'?: string
  'aria-labelledby'?: string
  'aria-required'?: boolean
  'aria-describedby'?: string
}

export function SegmentedControl({
  id,
  value,
  options,
  onChange,
  disabled = false,
  className,
  'aria-label': ariaLabel,
  'aria-labelledby': ariaLabelledby,
  'aria-required': ariaRequired,
  'aria-describedby': ariaDescribedby,
}: SegmentedControlProps) {
  const buttonRefs = useRef<Array<HTMLButtonElement | null>>([])
  const hasSelected = options.some((opt) => opt.value === value)

  const handleKeyDown = (e: KeyboardEvent<HTMLButtonElement>, index: number) => {
    if (disabled || options.length === 0) return
    let nextIndex = -1
    if (e.key === 'ArrowRight' || e.key === 'ArrowDown') {
      nextIndex = (index + 1) % options.length
    } else if (e.key === 'ArrowLeft' || e.key === 'ArrowUp') {
      nextIndex = (index - 1 + options.length) % options.length
    }
    if (nextIndex >= 0) {
      e.preventDefault()
      onChange(options[nextIndex].value)
      buttonRefs.current[nextIndex]?.focus()
    }
  }

  return (
    <div
      id={id}
      className={`ui-segmented-control ${className ?? ''}`.trim()}
      role="radiogroup"
      aria-label={ariaLabel}
      aria-labelledby={ariaLabelledby}
      aria-required={ariaRequired}
      aria-describedby={ariaDescribedby}
    >
      {options.map((opt, index) => {
        const isSelected = opt.value === value
        return (
          <button
            key={opt.value}
            ref={(el) => {
              buttonRefs.current[index] = el
            }}
            type="button"
            disabled={disabled}
            className={`ui-segmented-control__option ${isSelected ? 'ui-segmented-control__option--selected' : ''}`.trim()}
            role="radio"
            aria-checked={isSelected}
            onClick={() => onChange(opt.value)}
            onKeyDown={(e) => handleKeyDown(e, index)}
            tabIndex={isSelected || (!hasSelected && index === 0) ? 0 : -1}
          >
            {opt.label}
          </button>
        )
      })}
    </div>
  )
}

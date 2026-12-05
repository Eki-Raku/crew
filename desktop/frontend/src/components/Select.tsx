import { forwardRef } from 'react'
import type { SelectHTMLAttributes } from 'react'

export interface SelectOption {
  value: string
  label: string
  disabled?: boolean
}

export interface SelectProps extends Omit<SelectHTMLAttributes<HTMLSelectElement>, 'size'> {
  options: SelectOption[]
  /** 空值占位，出现在列表首位 */
  placeholder?: string
  invalid?: boolean
  size?: 'sm' | 'md'
}

export const Select = forwardRef<HTMLSelectElement, SelectProps>(function Select(
  { options, placeholder, invalid = false, size = 'md', className, ...rest },
  ref,
) {
  const classes = [
    'cw-select',
    size === 'sm' ? 'cw-select--sm' : '',
    invalid ? 'cw-select--invalid' : '',
    className ?? '',
  ]
    .filter(Boolean)
    .join(' ')

  return (
    <select {...rest} ref={ref} className={classes} aria-invalid={invalid || undefined}>
      {placeholder ? (
        <option value="" disabled>
          {placeholder}
        </option>
      ) : null}
      {options.map((option) => (
        <option key={option.value} value={option.value} disabled={option.disabled}>
          {option.label}
        </option>
      ))}
    </select>
  )
})

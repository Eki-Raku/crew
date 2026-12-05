import { forwardRef } from 'react'
import type { InputHTMLAttributes } from 'react'

export interface TextInputProps extends Omit<InputHTMLAttributes<HTMLInputElement>, 'size'> {
  invalid?: boolean
  size?: 'sm' | 'md'
}

export const TextInput = forwardRef<HTMLInputElement, TextInputProps>(function TextInput(
  { invalid = false, size = 'md', className, type = 'text', ...rest },
  ref,
) {
  const classes = [
    'cw-input',
    size === 'sm' ? 'cw-input--sm' : '',
    invalid ? 'cw-input--invalid' : '',
    className ?? '',
  ]
    .filter(Boolean)
    .join(' ')

  return <input {...rest} ref={ref} type={type} className={classes} aria-invalid={invalid || undefined} />
})

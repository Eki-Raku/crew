/** TextInput 组件（§6.3） */
import { type InputHTMLAttributes } from 'react'
import { IconAlertCircle } from './icons'
import './ui.css'

export interface TextInputProps extends Omit<InputHTMLAttributes<HTMLInputElement>, 'size'> {
  error?: string
  'aria-describedby'?: string
}

export function TextInput({
  error,
  'aria-describedby': ariaDescribedby,
  className,
  ...props
}: TextInputProps) {
  const errorId = error && ariaDescribedby ? ariaDescribedby : undefined
  const inputClassName = [
    'ui-text-input',
    error ? 'ui-text-input--error' : '',
    className,
  ]
    .filter(Boolean)
    .join(' ')

  return (
    <div>
      <input
        type="text"
        className={inputClassName}
        aria-invalid={!!error}
        aria-describedby={errorId}
        {...props}
      />
      {error && (
        <div className="ui-text-input__error" id={errorId} role="alert">
          <IconAlertCircle size={14} />
          <span>{error}</span>
        </div>
      )}
    </div>
  )
}

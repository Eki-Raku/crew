import { forwardRef } from 'react'
import type { InputHTMLAttributes, ReactNode } from 'react'

export interface CheckboxProps extends Omit<InputHTMLAttributes<HTMLInputElement>, 'type'> {
  label: ReactNode
  description?: ReactNode
}

export const Checkbox = forwardRef<HTMLInputElement, CheckboxProps>(function Checkbox(
  { label, description, className, ...rest },
  ref,
) {
  return (
    <label className={['cw-check', className ?? ''].filter(Boolean).join(' ')}>
      <input {...rest} ref={ref} type="checkbox" className="cw-check__input" />
      <span className="cw-check__body">
        <span className="cw-check__label">{label}</span>
        {description ? <span className="cw-check__description">{description}</span> : null}
      </span>
    </label>
  )
})

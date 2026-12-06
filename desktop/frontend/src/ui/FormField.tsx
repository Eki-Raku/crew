/** FormField 标准字段容器（§18.8） */
import { cloneElement, isValidElement, useId, type ReactElement, type ReactNode } from 'react'
import { IconAlertCircle } from './icons'
import './ui.css'

export interface FormFieldProps {
  label: string
  htmlFor?: string
  required?: boolean
  labelAction?: ReactNode
  hint?: ReactNode
  error?: string
  children: ReactNode
}

export function FormField({
  label,
  htmlFor,
  required,
  labelAction,
  hint,
  error,
  children,
}: FormFieldProps) {
  const autoId = useId()
  const controlId = htmlFor ?? `field-${autoId}`
  const errorId = `error-${autoId}`
  const hintId = `hint-${autoId}`

  const describedByIds = [
    error ? errorId : null,
    hint ? hintId : null,
  ].filter(Boolean) as string[]

  let enhancedChildren = children
  if (isValidElement(children)) {
    const child = children as ReactElement<Record<string, unknown>>
    const existingDescribedBy =
      typeof child.props['aria-describedby'] === 'string' ? child.props['aria-describedby'] : ''
    const mergedDescribedBy = [existingDescribedBy, ...describedByIds]
      .filter(Boolean)
      .join(' ') || undefined

    enhancedChildren = cloneElement(child, {
      id: child.props.id ?? controlId,
      'aria-invalid': child.props['aria-invalid'] ?? (error ? true : undefined),
      'aria-required': child.props['aria-required'] ?? (required ? true : undefined),
      'aria-describedby': mergedDescribedBy,
    })
  }

  return (
    <div className="ui-form-field">
      <div className="ui-form-field__label-row">
        <label className="ui-form-field__label" htmlFor={controlId}>
          <span>{label}</span>
          {required && (
            <span className="ui-form-field__required" aria-hidden="true">
              *
            </span>
          )}
        </label>
        {labelAction && <div className="ui-form-field__label-action">{labelAction}</div>}
      </div>
      <div className="ui-form-field__control">{enhancedChildren}</div>
      {error && (
        <div className="ui-form-field__error" id={errorId} role="alert">
          <IconAlertCircle size={14} />
          <span>{error}</span>
        </div>
      )}
      {hint && (
        <div className="ui-form-field__hint" id={hintId}>
          {hint}
        </div>
      )}
    </div>
  )
}

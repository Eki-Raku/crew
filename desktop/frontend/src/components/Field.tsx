import { useId } from 'react'
import type { ReactNode } from 'react'

export interface FieldProps {
  label: ReactNode
  /** 传入则与控件 id 关联；不传则用 group 语义关联 */
  htmlFor?: string
  hint?: ReactNode
  error?: ReactNode
  required?: boolean
  /** 标签行右侧的次要操作 */
  actions?: ReactNode
  children: ReactNode
  className?: string
}

export function Field({ label, htmlFor, hint, error, required = false, actions, children, className }: FieldProps) {
  const base = useId()
  const labelId = `${base}-label`
  const descId = `${base}-desc`
  const hasDesc = Boolean(hint || error)

  return (
    <div className={['cw-field', className ?? ''].filter(Boolean).join(' ')}>
      <div className="cw-field__label-row">
        <label className="cw-field__label" htmlFor={htmlFor} id={htmlFor ? undefined : labelId}>
          {label}
          {required ? (
            <span className="cw-field__required" aria-hidden="true">
              *
            </span>
          ) : null}
        </label>
        {actions ? <span className="cw-field__actions">{actions}</span> : null}
      </div>
      <div
        className="cw-field__control"
        role={htmlFor ? undefined : 'group'}
        aria-labelledby={htmlFor ? undefined : labelId}
        aria-describedby={hasDesc ? descId : undefined}
      >
        {children}
      </div>
      {error ? (
        <div className="cw-field__error" id={descId} role="alert">
          {error}
        </div>
      ) : hint ? (
        <div className="cw-field__hint" id={descId}>
          {hint}
        </div>
      ) : null}
    </div>
  )
}

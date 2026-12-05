import type { ReactNode } from 'react'

export interface SwitchProps {
  checked: boolean
  onChange: (checked: boolean) => void
  label?: ReactNode
  disabled?: boolean
  id?: string
  className?: string
}

export function Switch({ checked, onChange, label, disabled = false, id, className }: SwitchProps) {
  return (
    <span className={['cw-switch', className ?? ''].filter(Boolean).join(' ')}>
      <button
        type="button"
        id={id}
        role="switch"
        aria-checked={checked}
        className="cw-switch__track"
        disabled={disabled}
        onClick={() => onChange(!checked)}
      >
        <span className="cw-switch__thumb" />
      </button>
      {label ? (
        <label className="cw-switch__label" htmlFor={id} onClick={() => !disabled && onChange(!checked)}>
          {label}
        </label>
      ) : null}
    </span>
  )
}

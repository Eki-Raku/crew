import { useId, type ReactNode } from 'react'
import './ui.css'

export interface SwitchProps {
  checked: boolean
  onChange: (checked: boolean) => void
  label?: ReactNode
  disabled?: boolean
  id?: string
  className?: string
  'aria-label'?: string
}

/** 可访问的开关组件（button role="switch"，32×18 轨道） */
export function Switch({
  checked,
  onChange,
  label,
  disabled = false,
  id,
  className,
  'aria-label': ariaLabel,
}: SwitchProps) {
  const autoId = useId()
  const switchId = id ?? autoId
  const classes = ['ui-switch', disabled ? 'ui-switch--disabled' : '', className ?? '']
    .filter(Boolean)
    .join(' ')

  return (
    <span className={classes}>
      <button
        type="button"
        id={switchId}
        role="switch"
        aria-checked={checked}
        aria-label={ariaLabel}
        disabled={disabled}
        className="ui-switch__track"
        onClick={() => onChange(!checked)}
      >
        <span className="ui-switch__thumb" aria-hidden="true" />
      </button>
      {label ? (
        <label className="ui-switch__label" htmlFor={switchId}>
          {label}
        </label>
      ) : null}
    </span>
  )
}

/** Button 组件（§6.1） */
import { type ReactNode } from 'react'
import { IconLoader } from './icons'
import './ui.css'

export interface ButtonProps {
  variant?: 'primary' | 'secondary' | 'ghost' | 'danger'
  size?: 'md' | 'sm'
  disabled?: boolean
  loading?: boolean
  icon?: ReactNode
  children: ReactNode
  onClick?: () => void
  type?: 'button' | 'submit' | 'reset'
  form?: string
  title?: string
  'aria-label'?: string
  ref?: React.Ref<HTMLButtonElement>
}

export function Button({
  variant = 'secondary',
  size = 'md',
  disabled = false,
  loading = false,
  icon,
  children,
  onClick,
  type = 'button',
  form,
  title,
  'aria-label': ariaLabel,
  ref,
}: ButtonProps) {
  const className = [
    'ui-button',
    `ui-button--${variant}`,
    size === 'sm' ? 'ui-button--sm' : '',
    loading ? 'ui-button--loading' : '',
  ]
    .filter(Boolean)
    .join(' ')

  return (
    <button
      ref={ref}
      type={type}
      form={form}
      title={title}
      className={className}
      disabled={disabled || loading}
      onClick={onClick}
      aria-label={ariaLabel}
      aria-busy={loading}
    >
      {loading ? (
        <IconLoader size={14} className="ui-button__loader" />
      ) : icon ? (
        icon
      ) : null}
      {children}
    </button>
  )
}

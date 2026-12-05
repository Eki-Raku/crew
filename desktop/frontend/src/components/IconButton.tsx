import { forwardRef } from 'react'
import type { ButtonHTMLAttributes, ReactNode } from 'react'

export interface IconButtonProps extends Omit<ButtonHTMLAttributes<HTMLButtonElement>, 'children'> {
  /** 必填：作为无障碍名称与悬停提示 */
  label: string
  icon: ReactNode
  size?: 'sm' | 'md'
  tone?: 'default' | 'danger'
}

export const IconButton = forwardRef<HTMLButtonElement, IconButtonProps>(function IconButton(
  { label, icon, size = 'md', tone = 'default', className, type = 'button', ...rest },
  ref,
) {
  const classes = [
    'cw-icon-btn',
    size === 'sm' ? 'cw-icon-btn--sm' : '',
    tone === 'danger' ? 'cw-icon-btn--danger' : '',
    className ?? '',
  ]
    .filter(Boolean)
    .join(' ')

  return (
    <button {...rest} ref={ref} type={type} className={classes} aria-label={label} title={label}>
      <span aria-hidden="true">{icon}</span>
    </button>
  )
})

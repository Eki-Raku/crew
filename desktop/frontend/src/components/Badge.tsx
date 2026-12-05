import type { ReactNode } from 'react'

export type BadgeTone = 'neutral' | 'accent' | 'success' | 'warning' | 'danger' | 'info'

export interface BadgeProps {
  tone?: BadgeTone
  size?: 'sm' | 'md'
  /** 前置状态点 */
  dot?: boolean
  outline?: boolean
  children: ReactNode
  className?: string
}

export function Badge({ tone = 'neutral', size = 'sm', dot = false, outline = false, children, className }: BadgeProps) {
  const classes = [
    'cw-badge',
    tone !== 'neutral' ? `cw-badge--${tone}` : '',
    size === 'md' ? 'cw-badge--md' : '',
    outline ? 'cw-badge--outline' : '',
    className ?? '',
  ]
    .filter(Boolean)
    .join(' ')

  return (
    <span className={classes}>
      {dot ? <span className="cw-badge__dot" aria-hidden="true" /> : null}
      {children}
    </span>
  )
}

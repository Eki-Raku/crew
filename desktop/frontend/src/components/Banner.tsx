import type { ReactNode } from 'react'
import { IconButton } from './IconButton'

export type BannerTone = 'neutral' | 'info' | 'success' | 'warning' | 'danger'

export interface BannerProps {
  tone?: BannerTone
  title?: ReactNode
  description?: ReactNode
  icon?: ReactNode
  actions?: ReactNode
  onDismiss?: () => void
  /** 屏幕阅读器播报级别：danger/warning 用 alert */
  live?: 'polite' | 'assertive' | 'off'
  className?: string
}

export function Banner({
  tone = 'neutral',
  title,
  description,
  icon,
  actions,
  onDismiss,
  live,
  className,
}: BannerProps) {
  const role = live === 'off' ? undefined : live === 'assertive' || tone === 'danger' ? 'alert' : 'status'
  return (
    <div
      className={['cw-banner', tone !== 'neutral' ? `cw-banner--${tone}` : '', className ?? ''].filter(Boolean).join(' ')}
      role={role}
    >
      {icon ? (
        <span className="cw-banner__icon" aria-hidden="true">
          {icon}
        </span>
      ) : null}
      <div className="cw-banner__body">
        {title ? <div className="cw-banner__title">{title}</div> : null}
        {description ? <div className="cw-banner__description">{description}</div> : null}
      </div>
      {actions ? <div className="cw-banner__actions">{actions}</div> : null}
      {onDismiss ? <IconButton label="关闭提示" icon="✕" size="sm" onClick={onDismiss} /> : null}
    </div>
  )
}

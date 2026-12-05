import type { ReactNode } from 'react'

export interface EmptyStateProps {
  title: ReactNode
  description?: ReactNode
  icon?: ReactNode
  action?: ReactNode
  /** 兼容别名，等同 action */
  actions?: ReactNode
  className?: string
}

export function EmptyState({ title, description, icon, action, actions, className }: EmptyStateProps) {
  const footerAction = action ?? actions
  return (
    <div className={['cw-empty', className ?? ''].filter(Boolean).join(' ')}>
      {icon ? (
        <span className="cw-empty__icon" aria-hidden="true">
          {icon}
        </span>
      ) : null}
      <div className="cw-empty__title">{title}</div>
      {description ? <div className="cw-empty__description">{description}</div> : null}
      {footerAction ? <div className="cw-empty__action">{footerAction}</div> : null}
    </div>
  )
}

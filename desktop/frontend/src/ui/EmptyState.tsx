/** EmptyState 组件（§6.14） */
import { type ReactNode } from 'react'
import { Button } from './Button'
import './ui.css'

export interface EmptyStateProps {
  title?: string
  message: string
  icon?: ReactNode
  actionLabel?: string
  onAction?: () => void
}

export function EmptyState({ title, message, icon, actionLabel, onAction }: EmptyStateProps) {
  return (
    <div className="ui-empty-state">
      {icon && <div className="ui-empty-state__icon">{icon}</div>}
      {title && <div style={{ fontSize: '15px', fontWeight: 600, marginBottom: '4px' }}>{title}</div>}
      <div>{message}</div>
      {actionLabel && onAction && (
        <Button variant="ghost" onClick={onAction}>
          {actionLabel}
        </Button>
      )}
    </div>
  )
}

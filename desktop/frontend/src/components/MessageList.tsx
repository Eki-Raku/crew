import type { ReactNode } from 'react'

export interface MessageListProps {
  children: ReactNode
  ariaLabel?: string
  className?: string
}

export function MessageList({ children, ariaLabel, className }: MessageListProps) {
  return (
    <ol className={['cw-messages', className ?? ''].filter(Boolean).join(' ')} aria-label={ariaLabel ?? '沟通记录'}>
      {children}
    </ol>
  )
}

export interface MessageItemProps {
  author: ReactNode
  /** 角色说明，例如「项目经理」「用户」 */
  role?: ReactNode
  time?: ReactNode
  /** end：靠右（用户侧）；system：居中系统说明 */
  align?: 'start' | 'end' | 'system'
  tone?: 'default' | 'warning' | 'danger'
  footer?: ReactNode
  children: ReactNode
}

export function MessageItem({ author, role, time, align = 'start', tone = 'default', footer, children }: MessageItemProps) {
  const classes = [
    'cw-message',
    align === 'end' ? 'cw-message--end' : '',
    align === 'system' ? 'cw-message--system' : '',
    tone !== 'default' ? `cw-message--${tone}` : '',
  ]
    .filter(Boolean)
    .join(' ')

  return (
    <li className={classes}>
      <div className="cw-message__header">
        <span className="cw-message__author">{author}</span>
        {role ? <span className="cw-message__role">{role}</span> : null}
        {time ? <span className="cw-message__time">{time}</span> : null}
      </div>
      <div className="cw-message__body">{children}</div>
      {footer ? <div className="cw-message__footer">{footer}</div> : null}
    </li>
  )
}

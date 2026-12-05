import type { ReactNode } from 'react'

export interface CardProps {
  title?: ReactNode
  subtitle?: ReactNode
  /** 标题右侧操作区 */
  actions?: ReactNode
  footer?: ReactNode
  /** 轻量内边距，用于列表类内容 */
  bodyPadding?: 'default' | 'tight' | 'none'
  raised?: boolean
  flush?: boolean
  children?: ReactNode
  className?: string
}

export function Card({
  title,
  subtitle,
  actions,
  footer,
  bodyPadding = 'default',
  raised = false,
  flush = false,
  children,
  className,
}: CardProps) {
  const classes = [
    'cw-card',
    raised ? 'cw-card--raised' : '',
    flush ? 'cw-card--flush' : '',
    className ?? '',
  ]
    .filter(Boolean)
    .join(' ')

  return (
    <section className={classes}>
      {title || subtitle || actions ? (
        <header className="cw-card__header">
          <div className="cw-card__heading">
            {title ? <div className="cw-card__title">{title}</div> : null}
            {subtitle ? <div className="cw-card__subtitle">{subtitle}</div> : null}
          </div>
          {actions ? <div className="cw-card__actions">{actions}</div> : null}
        </header>
      ) : null}
      {children !== undefined && children !== null ? (
        <div
          className={[
            'cw-card__body',
            bodyPadding === 'tight' ? 'cw-card__body--tight' : '',
            bodyPadding === 'none' ? 'cw-card__body--none' : '',
          ]
            .filter(Boolean)
            .join(' ')}
        >
          {children}
        </div>
      ) : null}
      {footer ? <footer className="cw-card__footer">{footer}</footer> : null}
    </section>
  )
}

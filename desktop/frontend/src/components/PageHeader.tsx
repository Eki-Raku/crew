import type { ReactNode } from 'react'

export interface PageHeaderProps {
  title: ReactNode
  subtitle?: ReactNode
  breadcrumbs?: ReactNode[]
  /** 标题下的徽标行，例如状态与版本 */
  meta?: ReactNode
  actions?: ReactNode
  sticky?: boolean
  className?: string
}

export function PageHeader({
  title,
  subtitle,
  breadcrumbs,
  meta,
  actions,
  sticky = false,
  className,
}: PageHeaderProps) {
  return (
    <header
      className={['cw-page-header', sticky ? 'cw-page-header--sticky' : '', className ?? ''].filter(Boolean).join(' ')}
    >
      <div className="cw-page-header__main">
        {breadcrumbs && breadcrumbs.length > 0 ? (
          <nav className="cw-page-header__crumbs" aria-label="路径">
            {breadcrumbs.map((crumb, index) => (
              <span key={index}>
                {index > 0 ? <span className="cw-page-header__crumb-sep"> / </span> : null}
                {crumb}
              </span>
            ))}
          </nav>
        ) : null}
        <h1 className="cw-page-header__title">{title}</h1>
        {subtitle ? <div className="cw-page-header__subtitle">{subtitle}</div> : null}
        {meta ? <div className="cw-page-header__meta">{meta}</div> : null}
      </div>
      {actions ? <div className="cw-page-header__actions">{actions}</div> : null}
    </header>
  )
}

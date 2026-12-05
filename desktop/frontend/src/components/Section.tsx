import type { ReactNode } from 'react'

export interface SectionProps {
  title: ReactNode
  actions?: ReactNode
  children: ReactNode
  className?: string
}

export function Section({ title, actions, children, className }: SectionProps) {
  return (
    <section className={['cw-section', className ?? ''].filter(Boolean).join(' ')}>
      <header className="cw-section__header">
        <h2 className="cw-section__title">{title}</h2>
        {actions ? <div className="cw-section__actions">{actions}</div> : null}
      </header>
      {children}
    </section>
  )
}

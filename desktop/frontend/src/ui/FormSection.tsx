/** FormSection 抽屉内字段分组容器（§18.8） */
import { type ReactNode } from 'react'
import './ui.css'

export interface FormSectionProps {
  title: string
  description?: ReactNode
  action?: ReactNode
  children: ReactNode
}

export function FormSection({ title, description, action, children }: FormSectionProps) {
  return (
    <section className="ui-form-section">
      <div className="ui-form-section__header">
        <div className="ui-form-section__title">{title}</div>
        {action && <div className="ui-form-section__action">{action}</div>}
      </div>
      {description && <div className="ui-form-section__description">{description}</div>}
      <div className="ui-form-section__fields">{children}</div>
    </section>
  )
}

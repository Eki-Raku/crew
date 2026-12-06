/** InspectorSection 组件（§6.20） */
import { type ReactNode } from 'react'
import * as Collapsible from '@radix-ui/react-collapsible'
import { IconChevronDown } from './icons'
import './ui.css'

export interface InspectorSectionProps {
  title: string
  defaultOpen?: boolean
  action?: ReactNode
  children: ReactNode
}

export function InspectorSection({ title, defaultOpen = false, action, children }: InspectorSectionProps) {
  return (
    <Collapsible.Root defaultOpen={defaultOpen} className="ui-inspector-section">
      <div className="ui-inspector-section__header">
        <Collapsible.Trigger asChild>
          <button type="button" className="ui-inspector-section__trigger">
            <span>{title}</span>
            <IconChevronDown size={14} className="ui-inspector-section__icon" />
          </button>
        </Collapsible.Trigger>
        {action && <div className="ui-inspector-section__action">{action}</div>}
      </div>
      <Collapsible.Content className="ui-inspector-section__content">
        {children}
      </Collapsible.Content>
    </Collapsible.Root>
  )
}

/** InspectorSection 组件（§6.20） */
import { type ReactNode } from 'react'
import * as Collapsible from '@radix-ui/react-collapsible'
import { IconChevronDown } from './icons'
import './ui.css'

export interface InspectorSectionProps {
  title: string
  defaultOpen?: boolean
  children: ReactNode
}

export function InspectorSection({ title, defaultOpen = false, children }: InspectorSectionProps) {
  return (
    <Collapsible.Root defaultOpen={defaultOpen} className="ui-inspector-section">
      <Collapsible.Trigger asChild>
        <button type="button" className="ui-inspector-section__trigger">
          <span>{title}</span>
          <IconChevronDown size={14} className="ui-inspector-section__icon" />
        </button>
      </Collapsible.Trigger>
      <Collapsible.Content className="ui-inspector-section__content">
        {children}
      </Collapsible.Content>
    </Collapsible.Root>
  )
}
